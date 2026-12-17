#!/usr/bin/env python3
"""Fetch daily arXiv papers across configured research tracks (currently TTA & TTT),
classify research topics, update data/papers.json and papers-data.js,
and optionally push an interactive card notification to Lark / Feishu.

Zero third-party dependencies (Python 3 standard library only).
"""

from __future__ import annotations

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = ROOT_DIR / "config.json"
DATA_JSON_PATH = ROOT_DIR / "data" / "papers.json"
PAPERS_JS_PATH = ROOT_DIR / "papers-data.js"

ARXIV_API_ENDPOINT = "https://export.arxiv.org/api/query"
ATOM_NS = "{http://www.w3.org/2005/Atom}"
ARXIV_NS = "{http://arxiv.org/schemas/atom}"
USER_AGENT = "Daily-Papers/1.0 (+https://github.com/0917Ray/Daily-Paper)"

STOPWORDS = {
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "by",
    "for",
    "from",
    "in",
    "into",
    "is",
    "of",
    "on",
    "or",
    "the",
    "to",
    "towards",
    "under",
    "via",
    "with",
    "without",
}

URL_REGEX = re.compile(r"https?://[^\s<>()\[\]\"{}|\\^`]+")
NEGATED_MENTION_REGEX = re.compile(
    r"\b(?:without|no|free\s+of|avoid(?:s|ing)?|eliminat(?:e|es|ing))\s+"
    r"(?:any\s+|requiring\s+|extra\s+|additional\s+|explicit\s+)?"
    r"test[-\s]+time\s+(?:[\w-]+\s+){0,2}(?:adaptation|training|tuning)\b",
    re.IGNORECASE,
)


def clean_whitespace(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"\s+", " ", text).strip()


def split_arxiv_id(raw_id_url: str) -> tuple[str, str]:
    """Extract (base_id, version) from an arXiv Atom <id> URL."""
    tail = raw_id_url.strip().rsplit("/abs/", 1)[-1]
    match = re.match(r"^(.+?)(v\d+)$", tail)
    if match:
        return match.group(1), match.group(2)
    return tail, "v1"


def extract_urls(text: str) -> tuple[str, str]:
    """Extract (code_url, project_url) from paper comment + abstract."""
    code_url = ""
    project_url = ""
    for raw in URL_REGEX.findall(text or ""):
        url = raw.rstrip(".,;:!?)']")
        lower = url.lower()
        if any(skip in lower for skip in ("arxiv.org", "doi.org", "creativecommons.org")):
            continue
        is_code_host = (
            ("github.com/" in lower and ".github.io" not in lower)
            or "gitlab.com/" in lower
            or "huggingface.co/" in lower
            or "bitbucket.org/" in lower
        )
        if is_code_host:
            if not code_url:
                code_url = url
        elif not project_url:
            project_url = url
    return code_url, project_url


def build_teaser(abstract: str, track_regexes: list[re.Pattern[str]], max_chars: int = 220) -> str:
    """Pick a concise 1-sentence preview from the abstract."""
    cleaned = clean_whitespace(abstract)
    if not cleaned:
        return ""
    sentences = re.split(
        r"(?<!\be\.g)(?<!\bi\.e)(?<!\bet al)(?<!\bFig)(?<!\bEq)(?<!\bvs)(?<!\bDr)(?<=[.!?])\s+(?=[A-Z0-9])",
        cleaned,
    )
    chosen = sentences[0] if sentences else cleaned
    for sent in sentences:
        if NEGATED_MENTION_REGEX.search(sent):
            continue
        if any(rx.search(sent) for rx in track_regexes) and len(sent) >= 35:
            chosen = sent
            break
    if len(chosen) > max_chars:
        cut = chosen[: max_chars - 3].rsplit(" ", 1)[0]
        return f"{cut}..."
    return chosen


def build_bibtex(
    arxiv_id: str,
    title: str,
    authors: list[str],
    published: str,
    primary_category: str,
) -> str:
    year = published[:4] if len(published) >= 4 else "2026"
    first_author_last = "author"
    if authors:
        tokens = re.findall(r"[A-Za-z]+", authors[0])
        if tokens:
            first_author_last = tokens[-1].lower()
    title_word = "paper"
    for word in re.findall(r"[A-Za-z0-9]+", title):
        if word.lower() not in STOPWORDS and len(word) >= 3:
            title_word = word.lower()
            break
    cite_key = f"{first_author_last}{year}{title_word}"
    author_field = " and ".join(authors) if authors else "Unknown"
    safe_title = title.replace("{", "").replace("}", "")
    return (
        f"@misc{{{cite_key},\n"
        f"  title={{{safe_title}}},\n"
        f"  author={{{author_field}}},\n"
        f"  year={{{year}}},\n"
        f"  eprint={{{arxiv_id}}},\n"
        f"  archivePrefix={{arXiv}},\n"
        f"  primaryClass={{{primary_category}}},\n"
        f"  url={{https://arxiv.org/abs/{arxiv_id}}}\n"
        f"}}"
    )


def compile_topic_rules(arxiv_cfg: dict[str, Any]) -> tuple[list[tuple[str, re.Pattern[str]]], str]:
    rules: list[tuple[str, re.Pattern[str]]] = []
    for item in arxiv_cfg.get("topics", []):
        rules.append((item["id"], re.compile(item["regex"], re.IGNORECASE)))
    fallback_id = arxiv_cfg.get("fallback_topic", {}).get("id", "Domain & Task Shift")
    return rules, fallback_id


def classify_topics(
    title: str,
    abstract: str,
    topic_rules: list[tuple[str, re.Pattern[str]]],
    fallback_id: str,
) -> list[str]:
    text = f"{title} {abstract}"
    matched = [tid for tid, rx in topic_rules if rx.search(text)]
    if not matched and fallback_id:
        matched.append(fallback_id)
    return matched


ZH_ML_TERM_FIXES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"测试时间自适应|测试时间适应|测试时适应"), "测试时自适应"),
    (re.compile(r"测试时间训练"), "测试时训练"),
    (
        re.compile(
            r"测试时间(提示|微调|调整|细化|精炼|归一化|批归一化|校准|缩放|扩展|计算|推理|缓存|增强|优化|更新|蒸馏|泛化|鲁棒|个性化|对齐)"
        ),
        r"测试时\1",
    ),
    (re.compile(r"零镜头"), "零样本"),
    (re.compile(r"[少小]镜头"), "少样本"),
    (re.compile(r"源自由"), "无源"),
    (re.compile(r"LLM\s*代理"), "LLM 智能体"),
    (re.compile(r"首次标记时间"), "首 token 延迟"),
    (re.compile(r"(\d+[KkMm]?\s*)个标记"), r"\1个 token"),
]


def refine_zh_ml_terms(text: str) -> str:
    out = clean_whitespace(text)
    if not out:
        return ""
    for rx, repl in ZH_ML_TERM_FIXES:
        out = rx.sub(repl, out)
    return out


def translate_en_to_zh_llm(teaser: str, abstract: str) -> tuple[str, str] | None:
    """Optional OpenAI-compatible LLM translation when OPENAI_API_KEY is set."""
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        return None
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini").strip()
    prompt = (
        "请将以下机器学习与人工智能论文的核心句与摘要"
        "准确、流畅地翻译为中文学术表达（保留专业方法与模型缩写，如 TTA、TTT、LLM、VLM、CLIP、ViT 等）。\n"
        "请严格以 JSON 格式返回：{\"teaser_zh\": \"...\", \"abstract_zh\": \"...\"}\n\n"
        f"核心句：{teaser}\n\n摘要：{abstract}"
    )
    body = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        content = data["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        t_zh = refine_zh_ml_terms(parsed.get("teaser_zh", ""))
        a_zh = refine_zh_ml_terms(parsed.get("abstract_zh", ""))
        if t_zh and a_zh:
            return t_zh, a_zh
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] LLM translation failed, falling back to built-in translator: {exc}", file=sys.stderr)
    return None


def translate_en_to_zh_gtx(text: str, retries: int = 3) -> str:
    if not text.strip():
        return ""
    params = urllib.parse.urlencode(
        {
            "client": "gtx",
            "sl": "en",
            "tl": "zh-CN",
            "dt": "t",
            "q": text,
        }
    )
    url = f"https://translate.googleapis.com/translate_a/single?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=18) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            segs = payload[0] if isinstance(payload, list) and payload else []
            raw_zh = "".join(seg[0] for seg in segs if isinstance(seg, list) and seg and seg[0])
            return raw_zh.strip()
        except Exception as exc:  # noqa: BLE001
            if attempt < retries:
                time.sleep(1.2 * attempt)
            else:
                print(f"[warn] Translation request failed: {exc}", file=sys.stderr)
    return ""


def translate_paper_summary_pair(teaser: str, abstract: str) -> tuple[str, str]:
    llm_res = translate_en_to_zh_llm(teaser, abstract)
    if llm_res:
        return llm_res

    combined = f"{teaser}\n\n{abstract}" if teaser else abstract
    translated = translate_en_to_zh_gtx(combined)
    if not translated:
        return "", ""

    if teaser and "\n\n" in translated:
        first_part, rest_part = translated.split("\n\n", 1)
        t_zh = refine_zh_ml_terms(first_part)
        a_zh = refine_zh_ml_terms(rest_part)
    else:
        a_zh = refine_zh_ml_terms(translated)
        first_sent = a_zh.split("。", 1)[0]
        t_zh = (first_sent + "。") if first_sent else a_zh[:120]

    if len(t_zh) > 150:
        t_zh = t_zh[:148].rstrip("，、； ") + "…"
    return t_zh, a_zh


def ensure_chinese_translations(papers: list[dict[str, Any]], max_workers: int = 6) -> int:
    missing = [
        p for p in papers if p.get("abstract") and (not p.get("abstract_zh") or not p.get("teaser_zh"))
    ]
    if not missing:
        return 0

    print(f"[info] Translating {len(missing)} paper abstract(s) into Chinese (workers={max_workers})...")
    done_cnt = 0

    def _worker(item: dict[str, Any]) -> tuple[str, str, str]:
        t_zh, a_zh = translate_paper_summary_pair(item.get("teaser", ""), item.get("abstract", ""))
        return item["id"], t_zh, a_zh

    by_id = {p["id"]: p for p in missing}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = [pool.submit(_worker, p) for p in missing]
        for fut in as_completed(futures):
            pid, t_zh, a_zh = fut.result()
            if a_zh:
                by_id[pid]["abstract_zh"] = a_zh
                by_id[pid]["teaser_zh"] = t_zh or a_zh[:120]
                done_cnt += 1

    print(f"[ok] Translated {done_cnt}/{len(missing)} paper abstract(s) to Chinese.")
    return done_cnt


def fetch_arxiv_feed(search_query: str, max_results: int, retries: int = 3) -> bytes:
    params = urllib.parse.urlencode(
        {
            "search_query": search_query,
            "start": 0,
            "max_results": max_results,
            "sortBy": "submittedDate",
            "sortOrder": "descending",
        }
    )
    url = f"{ARXIV_API_ENDPOINT}?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read()
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            if attempt < retries:
                wait_s = 4.0 * attempt
                print(
                    f"[warn] arXiv request failed (attempt {attempt}/{retries}): {exc}. Retrying in {wait_s:.1f}s...",
                    file=sys.stderr,
                )
                time.sleep(wait_s)
    raise RuntimeError(f"Failed to query arXiv API after {retries} attempts: {last_err}")


def category_allowed(
    categories: list[str],
    allowed_exact: set[str],
    allowed_prefixes: list[str],
) -> bool:
    if not allowed_exact and not allowed_prefixes:
        return True
    for cat in categories:
        if cat in allowed_exact:
            return True
        if any(cat.startswith(pref) for pref in allowed_prefixes):
            return True
    return False


def parse_and_filter_entries(
    xml_payloads: list[bytes],
    arxiv_cfg: dict[str, Any],
    now_utc_iso: str,
) -> dict[str, dict[str, Any]]:
    allowed_exact = set(arxiv_cfg.get("allowed_categories", []))
    allowed_prefixes = list(arxiv_cfg.get("allowed_category_prefixes", []))
    topic_rules, fallback_topic_id = compile_topic_rules(arxiv_cfg)

    compiled_tracks: list[dict[str, Any]] = []
    all_regexes: list[re.Pattern[str]] = []
    for tr in arxiv_cfg.get("tracks", []):
        pats = []
        for p in tr.get("patterns", []):
            rx = re.compile(p["regex"], re.IGNORECASE)
            pats.append((p["term"], rx))
            all_regexes.append(rx)
        compiled_tracks.append(
            {
                "id": tr["id"],
                "patterns": pats,
            }
        )

    matched_by_id: dict[str, dict[str, Any]] = {}

    for payload in xml_payloads:
        root = ET.fromstring(payload)
        for entry in root.findall(f"{ATOM_NS}entry"):
            raw_id = clean_whitespace(entry.findtext(f"{ATOM_NS}id"))
            if not raw_id or "api/errors" in raw_id:
                continue
            arxiv_id, version = split_arxiv_id(raw_id)
            if arxiv_id in matched_by_id:
                continue

            title = clean_whitespace(entry.findtext(f"{ATOM_NS}title"))
            abstract = clean_whitespace(entry.findtext(f"{ATOM_NS}summary"))
            if not title or not abstract:
                continue

            primary_el = entry.find(f"{ARXIV_NS}primary_category")
            primary_cat = (
                primary_el.attrib.get("term", "").strip()
                if primary_el is not None
                else ""
            )
            categories: list[str] = []
            if primary_cat:
                categories.append(primary_cat)
            for cat_el in entry.findall(f"{ATOM_NS}category"):
                term = cat_el.attrib.get("term", "").strip()
                if term and term not in categories:
                    categories.append(term)
            if not primary_cat and categories:
                primary_cat = categories[0]

            if not category_allowed(categories, allowed_exact, allowed_prefixes):
                continue

            tracks: list[str] = []
            matched_terms: list[str] = []
            matched_in_title = False
            sanitized_abstract = NEGATED_MENTION_REGEX.sub(" ", abstract)

            for tr in compiled_tracks:
                track_hit = False
                for term_label, rx in tr["patterns"]:
                    in_title = bool(rx.search(title))
                    in_abs = bool(rx.search(sanitized_abstract))
                    if in_title or in_abs:
                        track_hit = True
                        if in_title:
                            matched_in_title = True
                        if term_label not in matched_terms:
                            matched_terms.append(term_label)
                if track_hit:
                    tracks.append(tr["id"])

            if not tracks:
                continue

            topics = classify_topics(title, sanitized_abstract, topic_rules, fallback_topic_id)

            authors: list[str] = []
            affiliations: list[str] = []
            for author_el in entry.findall(f"{ATOM_NS}author"):
                name = clean_whitespace(author_el.findtext(f"{ATOM_NS}name"))
                if name:
                    authors.append(name)
                for aff_el in author_el.findall(f"{ARXIV_NS}affiliation"):
                    aff = clean_whitespace(aff_el.text)
                    if aff and aff not in affiliations:
                        affiliations.append(aff)

            published_raw = clean_whitespace(entry.findtext(f"{ATOM_NS}published"))
            updated_raw = clean_whitespace(entry.findtext(f"{ATOM_NS}updated"))
            published_date = published_raw[:10] if len(published_raw) >= 10 else ""
            updated_date = updated_raw[:10] if len(updated_raw) >= 10 else published_date

            comment = clean_whitespace(entry.findtext(f"{ARXIV_NS}comment"))
            journal_ref = clean_whitespace(entry.findtext(f"{ARXIV_NS}journal_ref"))

            code_url, project_url = extract_urls(f"{comment} {abstract}")
            teaser = build_teaser(abstract, all_regexes)
            relevance_score = (
                (10 if matched_in_title else 0)
                + 2 * len(tracks)
                + len(matched_terms)
            )

            matched_by_id[arxiv_id] = {
                "id": arxiv_id,
                "version": version,
                "title": title,
                "authors": authors,
                "affiliations": affiliations,
                "published": published_date,
                "published_ts": published_raw,
                "updated": updated_date,
                "primary_category": primary_cat,
                "categories": categories,
                "tracks": tracks,
                "topics": topics,
                "matched_in_title": matched_in_title,
                "matched_terms": matched_terms,
                "relevance_score": relevance_score,
                "comment": comment,
                "journal_ref": journal_ref,
                "teaser": teaser,
                "abstract": abstract,
                "arxiv_url": f"https://arxiv.org/abs/{arxiv_id}",
                "pdf_url": f"https://arxiv.org/pdf/{arxiv_id}",
                "code_url": code_url,
                "project_url": project_url,
                "bibtex": build_bibtex(
                    arxiv_id=arxiv_id,
                    title=title,
                    authors=authors,
                    published=published_date,
                    primary_category=primary_cat,
                ),
                "first_seen_utc": now_utc_iso,
            }

    return matched_by_id


def format_en_series(items: list[str]) -> str:
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    if len(items) == 2:
        return f"{items[0]} and {items[1]}"
    return ", ".join(items[:-1]) + f", and {items[-1]}"


def build_site_i18n(
    site_cfg: dict[str, Any],
    arxiv_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    repo = site_cfg.get("repo", "0917Ray/Daily-Paper")
    title_en = site_cfg.get("title_en", "Daily Papers")
    title_zh = site_cfg.get("title_zh", "每日论文速递")
    tracks = (arxiv_cfg or {}).get("tracks", [])

    en_track_names: list[str] = []
    zh_track_names: list[str] = []
    for tr in tracks:
        label_en = tr.get("label_en", tr["id"])
        short = tr.get("short_label", "")
        if short and f"({short})" not in label_en and short != label_en:
            en_track_names.append(f"{label_en} ({short})")
        else:
            en_track_names.append(label_en)
        zh_track_names.append(tr.get("label_zh", label_en))

    en_scope_clause = (
        f" — currently covering {format_en_series(en_track_names)} —"
        if en_track_names
        else ""
    )
    zh_scope_clause = (
        f"（当前覆盖{'、'.join(zh_track_names)}）"
        if zh_track_names
        else ""
    )

    default_lead_en = (
        f"Automated daily arXiv paper feed across tracked research directions{en_scope_clause} "
        "supporting daily, monthly, yearly, and full-archive views, topic filtering, "
        "Lark push, and one-click BibTeX."
    )
    default_lead_zh = (
        f"每日自动追踪 arXiv 重点研究方向最新预印本{zh_scope_clause}，支持单日查看及按月、"
        "按年、全部归档纵览，提供研究主题筛选、Lark 消息卡片推送与一键 BibTeX 引用。"
    )

    return {
        "en": {
            "pageTitle": f"{title_en} · arXiv Feed",
            "brandTitle": site_cfg.get("brand_en", "Daily Papers"),
            "awesomeLink": "Awesome TTA",
            "allPostsLink": "← All Posts",
            "homeLink": "Homepage",
            "footerHomeLink": "FANG Changrui · Homepage",
            "footerAwesomeLink": "Awesome TTA Papers",
            "footerPostsLink": "All Posts →",
            "darkOffLabel": "Dark",
            "darkOnLabel": "Light",
            "heroTitle": title_en,
            "starLabel": "GitHub Stars",
            "starTitle": f"View and star {repo} on GitHub",
            "heroLead": site_cfg.get("lead_en") or default_lead_en,
            "scopeAxis": "View",
            "scopeDay": "Daily",
            "scopeMonth": "Monthly",
            "scopeYear": "Yearly",
            "scopeAll": "All archive",
            "trackAxis": "Track",
            "topicAxis": "Topic",
            "allOption": "All",
            "searchPlaceholder": "Search title, topic, author, arXiv ID, comment, or abstract...",
            "sortLabel": "Sort",
            "sortNewest": "Newest",
            "sortRelevance": "Title focus",
            "sortOldest": "Oldest",
            "layoutLabel": "Layout",
            "layoutCards": "Detailed",
            "layoutTable": "Quick table",
            "resetBtn": "Reset",
            "activeFilterPrefix": "Filtered by · ",
            "lastSyncedPrefix": "Synced ",
            "tocHeading": "Archive",
            "allArchiveNode": "All archive",
            "newerPrefix": "← ",
            "olderSuffix": " →",
            "prevPage": "← Previous",
            "nextPage": "Next →",
            "colDate": "Date",
            "colPaper": "Title & Topics",
            "colTrack": "Track",
            "colLinks": "Links",
            "copyShort": "Copy Bib",
            "copiedShort": "Copied",
            "metaDate": "Date",
            "metaTrack": "Track",
            "metaTopics": "Topics",
            "metaAuthors": "Authors",
            "metaNote": "Note",
            "collapseMeta": "Less",
            "summaryLabel": "Abstract",
            "expandAllSummaries": "Expand abstracts",
            "collapseAllSummaries": "Collapse abstracts",
            "codeLabel": "Code",
            "projectLabel": "Project Page",
            "showBib": "View BibTeX",
            "hideBib": "Hide BibTeX",
            "copyBib": "Copy BibTeX",
            "copiedBib": "Copied BibTeX",
            "emptyState": "No papers match the active track, topic, and keyword filters.",
            "footerNote": title_en,
        },
        "zh": {
            "pageTitle": f"{title_zh} · {title_en}",
            "brandTitle": site_cfg.get("brand_zh", "每日论文"),
            "awesomeLink": "Awesome TTA",
            "allPostsLink": "← 全部文章",
            "homeLink": "个人主页",
            "footerHomeLink": "方昌瑞 · 个人主页",
            "footerAwesomeLink": "Awesome TTA 精选论文",
            "footerPostsLink": "返回全部文章 →",
            "darkOffLabel": "夜读",
            "darkOnLabel": "日间",
            "heroTitle": title_zh,
            "starLabel": "GitHub Stars",
            "starTitle": f"前往 GitHub 查看或 Star {repo}",
            "heroLead": site_cfg.get("lead_zh") or default_lead_zh,
            "scopeAxis": "浏览维度",
            "scopeDay": "单日查看",
            "scopeMonth": "按月纵览",
            "scopeYear": "按年纵览",
            "scopeAll": "全部纵览",
            "trackAxis": "研究方向",
            "topicAxis": "研究主题",
            "allOption": "全部",
            "searchPlaceholder": "检索标题、研究主题、作者、arXiv 编号、备注或摘要关键词...",
            "sortLabel": "排序",
            "sortNewest": "最新日期",
            "sortRelevance": "标题优先",
            "sortOldest": "最早日期",
            "layoutLabel": "视图",
            "layoutCards": "详细卡片",
            "layoutTable": "速查表格",
            "resetBtn": "重置",
            "activeFilterPrefix": "当前筛选 · ",
            "lastSyncedPrefix": "最近同步 ",
            "tocHeading": "归档导航",
            "allArchiveNode": "全部归档",
            "newerPrefix": "← ",
            "olderSuffix": " →",
            "prevPage": "← 上一页",
            "nextPage": "下一页 →",
            "colDate": "日期",
            "colPaper": "论文标题与研究主题",
            "colTrack": "方向",
            "colLinks": "链接与引用",
            "copyShort": "复制 Bib",
            "copiedShort": "已复制",
            "metaDate": "发布日期",
            "metaTrack": "研究方向",
            "metaTopics": "研究主题",
            "metaAuthors": "作者署名",
            "metaNote": "论文备注",
            "collapseMeta": "收起",
            "summaryLabel": "论文摘要",
            "expandAllSummaries": "展开本页摘要",
            "collapseAllSummaries": "收起本页摘要",
            "codeLabel": "开源代码",
            "projectLabel": "项目主页",
            "showBib": "查看 BibTeX",
            "hideBib": "收起 BibTeX",
            "copyBib": "复制 BibTeX",
            "copiedBib": "已复制 BibTeX",
            "emptyState": "没有同时满足当前研究方向、研究主题与关键词筛选条件的论文。",
            "footerNote": title_zh,
        },
    }


def build_topic_taxonomy(arxiv_cfg: dict[str, Any]) -> list[dict[str, str]]:
    taxonomy = [
        {
            "id": tp["id"],
            "en": tp.get("label_en", tp["id"]),
            "zh": tp.get("label_zh", tp.get("label_en", tp["id"])),
        }
        for tp in arxiv_cfg.get("topics", [])
    ]
    fb = arxiv_cfg.get("fallback_topic")
    if fb and fb.get("id") and all(t["id"] != fb["id"] for t in taxonomy):
        taxonomy.append(
            {
                "id": fb["id"],
                "en": fb.get("label_en", fb["id"]),
                "zh": fb.get("label_zh", fb.get("label_en", fb["id"])),
            }
        )
    return taxonomy


def write_papers_js(
    config: dict[str, Any],
    meta: dict[str, Any],
    papers: list[dict[str, Any]],
) -> None:
    site_cfg = config.get("site", {})
    arxiv_cfg = config.get("arxiv", {})
    tracks_taxonomy = [
        {
            "id": tr["id"],
            "short": tr.get("short_label", tr["id"].upper()),
            "en": tr.get("label_en", tr["id"]),
            "zh": tr.get("label_zh", tr.get("label_en", tr["id"])),
        }
        for tr in arxiv_cfg.get("tracks", [])
    ]
    topics_taxonomy = build_topic_taxonomy(arxiv_cfg)
    i18n_obj = build_site_i18n(site_cfg, arxiv_cfg)

    content = (
        "// Auto-generated by scripts/update_papers.py - edit config.json or data/papers.json.\n\n"
        f"window.SITE_CONFIG = {json.dumps(site_cfg, ensure_ascii=False, indent=2)};\n\n"
        f"window.SITE_I18N = {json.dumps(i18n_obj, ensure_ascii=False, indent=2)};\n"
        "window.SITE_I18N.en.scopeHeading = function (scope, label, n) {\n"
        "  var w = n === 1 ? ' paper' : ' papers';\n"
        "  if (scope === 'all') return 'All archive · ' + n + w;\n"
        "  return label + ' · ' + n + w;\n"
        "};\n"
        "window.SITE_I18N.zh.scopeHeading = function (scope, label, n) {\n"
        "  if (scope === 'all') return '全部归档纵览 · 共 ' + n + ' 篇';\n"
        "  if (scope === 'year') return label + ' 年度纵览 · 共 ' + n + ' 篇';\n"
        "  if (scope === 'month') return label + ' 月度纵览 · 共 ' + n + ' 篇';\n"
        "  return label + ' · ' + n + ' 篇';\n"
        "};\n"
        "window.SITE_I18N.en.showingScopeSummary = function (startIdx, endIdx, scopeTotal, archiveTotal) {\n"
        "  var w = scopeTotal === 1 ? ' paper' : ' papers';\n"
        "  var rangePart = scopeTotal > (endIdx - startIdx + 1) ? ' (showing ' + startIdx + '-' + endIdx + ')' : '';\n"
        "  return scopeTotal + w + rangePart + ' · ' + archiveTotal + ' in filtered archive';\n"
        "};\n"
        "window.SITE_I18N.zh.showingScopeSummary = function (startIdx, endIdx, scopeTotal, archiveTotal) {\n"
        "  var rangePart = scopeTotal > (endIdx - startIdx + 1) ? '（当前第 ' + startIdx + '-' + endIdx + ' 篇）' : '';\n"
        "  return '当前范围共 ' + scopeTotal + ' 篇' + rangePart + ' · 筛选归档共 ' + archiveTotal + ' 篇';\n"
        "};\n"
        "window.SITE_I18N.en.yearLabel = function (y) { return String(y || ''); };\n"
        "window.SITE_I18N.zh.yearLabel = function (y) { return String(y || '') + ' 年'; };\n"
        "window.SITE_I18N.en.monthShortLabel = function (ym) {\n"
        "  var parts = String(ym || '').split('-');\n"
        "  var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];\n"
        "  var mIdx = parseInt(parts[1], 10) - 1;\n"
        "  return names[mIdx] || ym;\n"
        "};\n"
        "window.SITE_I18N.zh.monthShortLabel = function (ym) {\n"
        "  var parts = String(ym || '').split('-');\n"
        "  if (parts.length === 2) return parseInt(parts[1], 10) + ' 月';\n"
        "  return ym;\n"
        "};\n"
        "window.SITE_I18N.en.monthLabel = function (ym) {\n"
        "  var parts = String(ym || '').split('-');\n"
        "  var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];\n"
        "  var mIdx = parseInt(parts[1], 10) - 1;\n"
        "  return (names[mIdx] ? names[mIdx] + ' ' + parts[0] : ym);\n"
        "};\n"
        "window.SITE_I18N.zh.monthLabel = function (ym) {\n"
        "  var parts = String(ym || '').split('-');\n"
        "  if (parts.length === 2) return parts[0] + ' 年 ' + parseInt(parts[1], 10) + ' 月';\n"
        "  return ym;\n"
        "};\n\n"
        f"window.TRACK_TAXONOMY = {json.dumps(tracks_taxonomy, ensure_ascii=False, indent=2)};\n\n"
        f"window.TOPIC_TAXONOMY = {json.dumps(topics_taxonomy, ensure_ascii=False, indent=2)};\n\n"
        f"window.DAILY_META = {json.dumps(meta, ensure_ascii=False, indent=2)};\n\n"
        f"window.PAPERS_DATA = {json.dumps(papers, ensure_ascii=False, indent=2)};\n"
    )
    PAPERS_JS_PATH.write_text(content, encoding="utf-8")


def sign_lark_request(secret: str, timestamp: str) -> str:
    string_to_sign = f"{timestamp}\n{secret}".encode("utf-8")
    digest = hmac.new(string_to_sign, digestmod=hashlib.sha256).digest()
    return base64.b64encode(digest).decode("utf-8")


def format_authors_short(authors: list[str], limit: int = 3) -> str:
    if not authors:
        return "Unknown"
    if len(authors) <= limit:
        return ", ".join(authors)
    return ", ".join(authors[:limit]) + f" et al. ({len(authors)})"


def build_lark_card_payload(
    papers_to_push: list[dict[str, Any]],
    config: dict[str, Any],
    date_label: str,
    is_test: bool = False,
    secret: str = "",
) -> dict[str, Any]:
    site_cfg = config.get("site", {})
    lark_cfg = config.get("lark", {})
    arxiv_cfg = config.get("arxiv", {})
    max_in_card = int(lark_cfg.get("max_papers_in_card", 12))
    site_url = site_cfg.get("site_url", "https://0917ray.github.io/Daily-Paper/")
    awesome_url = site_cfg.get(
        "awesome_tta_url", "https://0917ray.github.io/Awesome-Test-Time-Adaptation/"
    )

    track_short_map = {
        tr["id"]: tr.get("short_label", tr["id"].upper())
        for tr in arxiv_cfg.get("tracks", [])
    }
    topic_bilingual_map = {
        tp["id"]: (
            f"{tp['en']} / {tp['zh']}"
            if tp.get("zh") and tp.get("zh") != tp.get("en")
            else tp.get("en", tp["id"])
        )
        for tp in build_topic_taxonomy(arxiv_cfg)
    }

    title_en = site_cfg.get("title_en", "Daily Papers")
    configured_tracks = arxiv_cfg.get("tracks", [])
    track_shorts = [
        tr.get("short_label", tr["id"].upper()) for tr in configured_tracks
    ]

    total = len(papers_to_push)
    prefix = "[Test] " if is_test else ""
    if total == 0:
        tracks_joined = " / ".join(track_shorts) if track_shorts else "configured tracks"
        header_title = (
            f"{prefix}{title_en} · arXiv | {date_label} (No new papers / 今日无新增)"
        )
        elements: list[dict[str, Any]] = [
            {
                "tag": "div",
                "text": {
                    "tag": "lark_md",
                    "content": (
                        f"今日 arXiv 暂无所追踪方向（{tracks_joined}）的新论文更新。\n"
                        f"No new preprints announced on arXiv today across tracked directions ({tracks_joined})."
                    ),
                },
            }
        ]
    else:
        track_count_parts: list[str] = []
        seen_track_ids: set[str] = set()
        for tr in configured_tracks:
            tid = tr["id"]
            seen_track_ids.add(tid)
            short = track_short_map.get(tid, tid.upper())
            cnt = sum(1 for p in papers_to_push if tid in p.get("tracks", []))
            track_count_parts.append(f"**{short}** ({cnt})")
        for p in papers_to_push:
            for tid in p.get("tracks", []):
                if tid not in seen_track_ids:
                    seen_track_ids.add(tid)
                    cnt = sum(1 for item in papers_to_push if tid in item.get("tracks", []))
                    track_count_parts.append(f"**{tid.upper()}** ({cnt})")
        tracks_summary = " · ".join(track_count_parts) if track_count_parts else "—"

        en_word = "paper" if total == 1 else "papers"
        header_title = (
            f"{prefix}{title_en} · arXiv | {date_label} ({total} new {en_word} / {total} 篇新论文)"
        )
        elements = [
            {
                "tag": "div",
                "text": {
                    "tag": "lark_md",
                    "content": (
                        f"方向 / Tracks：{tracks_summary}  |  "
                        f"今日新增 / Total：**{total}** preprints"
                    ),
                },
            },
            {"tag": "hr"},
        ]

        max_card_bytes = 23500
        used_bytes = 0
        rendered_count = 0

        for idx, p in enumerate(papers_to_push[:max_in_card], start=1):
            track_badges = " / ".join(
                track_short_map.get(tid, tid.upper()) for tid in p.get("tracks", [])
            )
            topics_list = [
                topic_bilingual_map.get(tp, tp) for tp in p.get("topics", [])[:2]
            ]
            topics_str = " · ".join(f"`{tp}`" for tp in topics_list) if topics_list else ""
            authors_str = format_authors_short(p.get("authors", []))
            pub_str = p.get("published", "")
            comment_str = p.get("comment", "")
            note_part = f"\nNote / 备注：{comment_str}" if comment_str else ""
            topic_part = f" · {topics_str}" if topics_str else ""

            links = [
                f"[arXiv:{p['id']}]({p['arxiv_url']})",
                f"[PDF]({p['pdf_url']})",
            ]
            if p.get("code_url"):
                links.append(f"[Code / 代码]({p['code_url']})")
            if p.get("project_url"):
                links.append(f"[Project / 主页]({p['project_url']})")

            teaser_zh = p.get("teaser_zh", "").strip()
            teaser_en = p.get("teaser", "").strip()
            summary_lines: list[str] = []
            if teaser_zh:
                summary_lines.append(f"**中**：{teaser_zh}")
            if teaser_en:
                summary_lines.append(f"**EN**：{teaser_en}")
            summary_block = "\n".join(summary_lines)

            md_block = (
                f"**{idx}. [{p['title']}]({p['arxiv_url']})**\n"
                f"**[{track_badges}]**{topic_part}\n"
                f"{pub_str} · {authors_str}"
                f"{note_part}\n"
                f"{summary_block}\n"
                f"{' · '.join(links)}"
            )
            block_bytes = len(md_block.encode("utf-8"))
            if rendered_count > 0 and (used_bytes + block_bytes) > max_card_bytes:
                break

            used_bytes += block_bytes
            rendered_count += 1
            elements.append(
                {
                    "tag": "div",
                    "text": {"tag": "lark_md", "content": md_block},
                }
            )
            elements.append({"tag": "hr"})

        if total > rendered_count:
            rem = total - rendered_count
            rem_word = "paper" if rem == 1 else "papers"
            elements.append(
                {
                    "tag": "div",
                    "text": {
                        "tag": "lark_md",
                        "content": (
                            f"另有 **{rem}** 篇同批次论文，请前往网站查看完整双语摘要与 BibTeX。\n"
                            f"**{rem}** more {rem_word} in this batch on the website."
                        ),
                    },
                }
            )

    elements.append(
        {
            "tag": "action",
            "actions": [
                {
                    "tag": "button",
                    "text": {
                        "tag": "plain_text",
                        "content": f"打开每日论文网站 · {title_en} ↗",
                    },
                    "type": "primary",
                    "url": site_url,
                },
                {
                    "tag": "button",
                    "text": {
                        "tag": "plain_text",
                        "content": "Awesome TTA ↗",
                    },
                    "type": "default",
                    "url": awesome_url,
                },
            ],
        }
    )

    payload: dict[str, Any] = {
        "msg_type": "interactive",
        "card": {
            "config": {"wide_screen_mode": True, "enable_forward": True},
            "header": {
                "template": "turquoise",
                "title": {"tag": "plain_text", "content": header_title},
            },
            "elements": elements,
        },
    }

    if secret:
        ts = str(int(time.time()))
        payload["timestamp"] = ts
        payload["sign"] = sign_lark_request(secret, ts)

    return payload


def send_lark_webhook(webhook_url: str, payload: dict[str, Any]) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        webhook_url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Non-JSON response from Lark webhook: {raw}") from exc

    code = parsed.get("code", parsed.get("StatusCode", -1))
    if code != 0:
        raise RuntimeError(f"Lark webhook returned error: {parsed}")


def sort_papers(papers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        papers,
        key=lambda p: (
            p.get("published", ""),
            int(p.get("relevance_score", 0)),
            p.get("published_ts", ""),
            p.get("id", ""),
        ),
        reverse=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Fetch daily arXiv papers across configured tracks, rebuild site data, and push to Lark."
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help="Path to config.json",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=None,
        help="Override lookback window in days",
    )
    parser.add_argument(
        "--init",
        action="store_true",
        help="Bootstrap initial paper archive (uses initial_lookback_days and skips Lark push)",
    )
    parser.add_argument(
        "--rebuild-only",
        action="store_true",
        help="Re-classify topics and regenerate papers-data.js from existing data/papers.json",
    )
    parser.add_argument(
        "--notify-lark",
        action="store_true",
        help="Send newly discovered papers to Lark via LARK_WEBHOOK_URL",
    )
    parser.add_argument(
        "--test-lark",
        action="store_true",
        help="Send the latest published day's papers from archive to Lark for testing",
    )
    parser.add_argument(
        "--dry-run-lark",
        action="store_true",
        help="Print the Lark interactive card JSON payload without sending",
    )
    parser.add_argument(
        "--skip-translate",
        action="store_true",
        help="Skip translating missing Chinese abstracts",
    )
    args = parser.parse_args()

    config = json.loads(args.config.read_text(encoding="utf-8"))
    arxiv_cfg = config.get("arxiv", {})
    lark_cfg = config.get("lark", {})
    topic_rules, fallback_topic_id = compile_topic_rules(arxiv_cfg)

    existing_meta: dict[str, Any] = {}
    existing_papers_by_id: dict[str, dict[str, Any]] = {}
    archive_existed = DATA_JSON_PATH.exists()

    if archive_existed:
        stored = json.loads(DATA_JSON_PATH.read_text(encoding="utf-8"))
        existing_meta = stored.get("meta", {})
        for item in stored.get("papers", []):
            if item.get("id"):
                sanitized_abs = NEGATED_MENTION_REGEX.sub(" ", item.get("abstract", ""))
                item["topics"] = classify_topics(
                    item.get("title", ""),
                    sanitized_abs,
                    topic_rules,
                    fallback_topic_id,
                )
                existing_papers_by_id[item["id"]] = item

    now_utc = dt.datetime.now(dt.timezone.utc)
    now_utc_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    new_papers: list[dict[str, Any]] = []

    if args.rebuild_only:
        merged_list = sort_papers(list(existing_papers_by_id.values()))
        if not args.skip_translate:
            ensure_chinese_translations(merged_list)
        meta = {
            **existing_meta,
            "total_papers": len(merged_list),
            "latest_published_date": merged_list[0]["published"] if merged_list else "",
        }
        DATA_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
        DATA_JSON_PATH.write_text(
            json.dumps({"meta": meta, "papers": merged_list}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        write_papers_js(config, meta, merged_list)
        print(f"[ok] Re-classified topics and rebuilt papers-data.js ({len(merged_list)} papers).")
    else:
        queries = arxiv_cfg.get("queries", [])
        max_results = int(arxiv_cfg.get("max_results_per_query", 100))
        delay_s = float(arxiv_cfg.get("request_delay_seconds", 3.2))

        xml_payloads: list[bytes] = []
        for idx, q in enumerate(queries):
            if idx > 0 and delay_s > 0:
                time.sleep(delay_s)
            q_name = q.get("name", f"query_{idx + 1}")
            print(f"[info] Querying arXiv ({q_name}, max_results={max_results})...")
            xml_payloads.append(fetch_arxiv_feed(q["search_query"], max_results=max_results))

        fetched_map = parse_and_filter_entries(xml_payloads, arxiv_cfg, now_utc_iso)
        print(f"[info] Verified {len(fetched_map)} matching papers across configured tracks from arXiv response.")

        is_bootstrap = args.init or not archive_existed
        if args.days is not None:
            lookback_days = args.days
        elif is_bootstrap:
            lookback_days = int(arxiv_cfg.get("initial_lookback_days", 45))
        else:
            lookback_days = int(arxiv_cfg.get("daily_lookback_days", 14))

        fetched_dates = [
            dt.date.fromisoformat(p["published"])
            for p in fetched_map.values()
            if re.match(r"^\d{4}-\d{2}-\d{2}$", p.get("published", ""))
        ]
        anchor_date = max(fetched_dates) if fetched_dates else now_utc.date()
        cutoff_date_str = (anchor_date - dt.timedelta(days=lookback_days)).isoformat()

        for pid, fresh in fetched_map.items():
            if pid in existing_papers_by_id:
                prev = existing_papers_by_id[pid]
                fresh["first_seen_utc"] = prev.get("first_seen_utc", now_utc_iso)
                if prev.get("abstract") == fresh.get("abstract"):
                    if prev.get("abstract_zh"):
                        fresh["abstract_zh"] = prev["abstract_zh"]
                    if prev.get("teaser_zh"):
                        fresh["teaser_zh"] = prev["teaser_zh"]
                existing_papers_by_id[pid] = fresh
            elif fresh.get("published", "") >= cutoff_date_str:
                existing_papers_by_id[pid] = fresh
                new_papers.append(fresh)

        max_archive = int(arxiv_cfg.get("archive_max_papers", 500))
        merged_list = sort_papers(list(existing_papers_by_id.values()))[:max_archive]
        if not args.skip_translate:
            ensure_chinese_translations(merged_list)
        new_papers = sort_papers(new_papers)

        meta = {
            "last_synced_utc": now_utc_iso,
            "total_papers": len(merged_list),
            "latest_published_date": merged_list[0]["published"] if merged_list else "",
            "last_run_new_count": len(new_papers),
        }

        DATA_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
        DATA_JSON_PATH.write_text(
            json.dumps({"meta": meta, "papers": merged_list}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        write_papers_js(config, meta, merged_list)
        print(
            f"[ok] Saved {len(merged_list)} total papers ({len(new_papers)} newly added, "
            f"cutoff >= {cutoff_date_str}, latest = {meta['latest_published_date']})."
        )

    if args.test_lark or args.dry_run_lark or (args.notify_lark and not args.init):
        webhook_url = os.environ.get("LARK_WEBHOOK_URL", "").strip()
        lark_secret = os.environ.get("LARK_SECRET", "").strip()

        if args.test_lark or (args.dry_run_lark and not new_papers):
            all_sorted = sort_papers(list(existing_papers_by_id.values()))
            latest_day = all_sorted[0]["published"] if all_sorted else now_utc.date().isoformat()
            target_papers = [p for p in all_sorted if p.get("published") == latest_day]
            date_label = latest_day
            is_test = True
        else:
            target_papers = new_papers
            date_label = (
                target_papers[0]["published"]
                if target_papers
                else now_utc.date().isoformat()
            )
            is_test = False

        if (
            not target_papers
            and not lark_cfg.get("notify_on_empty", False)
            and not args.test_lark
            and not args.dry_run_lark
        ):
            print("[info] No new papers today and notify_on_empty=false; skipping Lark push.")
            return 0

        payload = build_lark_card_payload(
            papers_to_push=target_papers,
            config=config,
            date_label=date_label,
            is_test=is_test,
            secret=lark_secret,
        )

        if args.dry_run_lark:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return 0

        if not webhook_url:
            if args.test_lark:
                print(
                    "[error] LARK_WEBHOOK_URL environment variable is not set. "
                    "Run with: LARK_WEBHOOK_URL='https://open.larksuite.com/open-apis/bot/v2/hook/...' python3 scripts/update_papers.py --test-lark",
                    file=sys.stderr,
                )
                return 1
            print("[warn] LARK_WEBHOOK_URL is not configured; skipping Lark webhook push.")
            return 0

        send_lark_webhook(webhook_url, payload)
        print(f"[ok] Pushed {len(target_papers)} paper(s) to Lark successfully.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
