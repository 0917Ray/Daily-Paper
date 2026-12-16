/* ==========================================================================
   Daily TTA & TTT Papers · Multi-Scope (Day / Month / Year / All) Explorer
   Unified Design Language with Awesome-Test-Time-Adaptation
   ========================================================================== */

(function () {
  "use strict";

  const siteCfg = window.SITE_CONFIG || {};
  const REPOSITORY = siteCfg.repo || "0917Ray/Daily-Paper";
  const REPO_API_URL = "https://api.github.com/repos/" + REPOSITORY;
  const CACHE_TTL = 15 * 60 * 1000;
  const REQUEST_TIMEOUT = 8000;

  const CARDS_PAGE_SIZE = 10;
  const TABLE_PAGE_SIZE = 25;

  const rawPapers = Array.isArray(window.PAPERS_DATA) ? window.PAPERS_DATA : [];
  const trackTaxonomy = Array.isArray(window.TRACK_TAXONOMY) ? window.TRACK_TAXONOMY : [];
  const topicTaxonomy = Array.isArray(window.TOPIC_TAXONOMY) ? window.TOPIC_TAXONOMY : [];
  const dailyMeta = window.DAILY_META || {};

  const VENUE_HIGHLIGHT_RE =
    /\b((?:CVPR|ICCV|ECCV|NeurIPS|NIPS|ICML|ICLR|ACL|EMNLP|NAACL|AAAI|IJCAI|TPAMI|IJCV|TMLR|KDD|MICCAI|ICASSP|INTERSPEECH|CoRL|RSS|ICRA|IROS)(?:\s*20\d{2})?(?:\s*(?:Oral|Spotlight|Highlight))?)\b/g;

  const papersById = Object.create(null);

  const papers = rawPapers.map(function (p, idx) {
    const tracks = Array.isArray(p.tracks) ? p.tracks : [];
    const topics = Array.isArray(p.topics) ? p.topics : [];
    const authorsList = Array.isArray(p.authors)
      ? p.authors
      : String(p.authors || "")
          .split(/\s*,\s*/)
          .filter(Boolean);
    const authorsStr = authorsList.join(", ");
    const published = String(p.published || "");
    const yearKey = published.length >= 4 ? published.slice(0, 4) : "Unknown";
    const monthKey = published.length >= 7 ? published.slice(0, 7) : "Unknown";
    const dayShort = published.length >= 10 ? published.slice(5, 10) : published;
    const noteText = [p.comment, p.journal_ref].filter(Boolean).join(" · ");

    const topicLabelsZh = topics
      .map(function (tid) {
        const found = topicTaxonomy.find((item) => item.id === tid);
        return found ? found.zh : "";
      })
      .filter(Boolean);

    const haystack = [
      p.id,
      p.title,
      authorsStr,
      (p.affiliations || []).join(" "),
      tracks.join(" "),
      topics.join(" "),
      topicLabelsZh.join(" "),
      (p.matched_terms || []).join(" "),
      published,
      noteText,
      p.abstract,
      p.abstract_zh,
      p.teaser_zh,
      p.bibtex
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .toLowerCase();

    const item = {
      ...p,
      _idx: idx,
      authorsList: authorsList,
      authorsStr: authorsStr,
      tracks: tracks,
      topics: topics,
      published: published,
      yearKey: yearKey,
      monthKey: monthKey,
      dayShort: dayShort,
      noteText: noteText,
      relevanceScore: Number(p.relevance_score || 0),
      matchedInTitle: Boolean(p.matched_in_title),
      haystack: haystack
    };
    papersById[item.id] = item;
    return item;
  });

  const allDatesSorted = Array.from(
    new Set(papers.map((p) => p.published).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
  ).sort((a, b) => b.localeCompare(a));
  const initialDate = allDatesSorted[0] || "";
  const initialMonth = initialDate ? initialDate.slice(0, 7) : "";
  const initialYear = initialDate ? initialDate.slice(0, 4) : "";

  const state = {
    lang: "en",
    scope: "day",          // "day" | "month" | "year" | "all"
    layout: "cards",       // "cards" | "table"
    page: 1,
    tracks: new Set(),
    topics: new Set(),
    selectedDate: initialDate,
    selectedMonth: initialMonth,
    selectedYear: initialYear,
    expandedYear: initialYear,
    expandedMonth: initialMonth,
    openAuthors: new Set(),
    manualCollapsedAuthors: new Set(),
    openSummaries: new Set(),
    sortBy: "newest",      // "newest" | "relevance" | "oldest"
    query: ""
  };

  const htmlEl = document.documentElement;
  const brandTitleEl = document.getElementById("brand-title");
  const awesomeLinkEl = document.getElementById("awesome-tta-link");
  const allPostsLinkEl = document.getElementById("all-posts-link");
  const homeLinkEl = document.getElementById("home-link");
  const heroTitleEl = document.getElementById("hero-title");
  const heroLeadEl = document.getElementById("hero-lead");
  const repoStarLinkEl = document.getElementById("repo-star-link");
  const repoStarLabelEl = document.getElementById("repo-star-label");
  const repoStarSepEl = document.getElementById("repo-star-sep");
  const repoStarCountEl = document.getElementById("repo-star-count");

  const scopeAxisLabelEl = document.getElementById("scope-axis-label");
  const trackAxisLabelEl = document.getElementById("track-axis-label");
  const topicAxisLabelEl = document.getElementById("topic-axis-label");
  const scopeFiltersEl = document.getElementById("scope-filters");
  const trackFiltersEl = document.getElementById("track-filters");
  const topicFiltersEl = document.getElementById("topic-filters");

  const searchInput = document.getElementById("search-input");
  const sortLabelEl = document.getElementById("sort-label");
  const btnSortNewestEl = document.getElementById("btn-sort-newest");
  const btnSortRelevanceEl = document.getElementById("btn-sort-relevance");
  const btnSortOldestEl = document.getElementById("btn-sort-oldest");
  const resetBtn = document.getElementById("reset-filters-btn");

  const resultsCountEl = document.getElementById("results-count");
  const syncSepEl = document.getElementById("sync-sep");
  const lastSyncedEl = document.getElementById("last-synced");
  const activeSummaryEl = document.getElementById("active-summary");
  const layoutLabelEl = document.getElementById("layout-label");
  const btnLayoutCardsEl = document.getElementById("btn-layout-cards");
  const btnLayoutTableEl = document.getElementById("btn-layout-table");
  const toggleAllSummariesBtn = document.getElementById("toggle-all-summaries-btn");

  const articleGridEl = document.getElementById("article-grid");
  const spineTocHeadingEl = document.getElementById("spine-toc-heading");
  const spineArchiveTreeEl = document.getElementById("spine-archive-tree");
  const proseEl = document.getElementById("article-prose");

  const footerNoteEl = document.getElementById("footer-note");
  const footerAwesomeLinkEl = document.getElementById("footer-awesome-link");
  const footerHomeLinkEl = document.getElementById("footer-home-link");
  const footerPostsLinkEl = document.getElementById("footer-posts-link");
  const darkBtn = document.getElementById("dark-mode-btn");
  const langBtns = document.querySelectorAll("[data-lang-btn]");
  const sortBtns = document.querySelectorAll("[data-sort-btn]");
  const layoutBtns = document.querySelectorAll("[data-layout-btn]");

  let metaCascadeTemplates = Object.create(null);
  let lastMeasuredProseWidth = 0;

  /* Resolve personal-site root links cleanly when previewing on localhost */
  if (
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1" ||
    window.location.protocol === "file:"
  ) {
    const homeUrl = siteCfg.homepage_url || "https://0917ray.github.io/";
    const postsUrl = siteCfg.posts_url || "https://0917ray.github.io/posts/";
    if (homeLinkEl) homeLinkEl.href = homeUrl;
    if (footerHomeLinkEl) footerHomeLinkEl.href = homeUrl;
    if (allPostsLinkEl) allPostsLinkEl.href = postsUrl;
    if (footerPostsLinkEl) footerPostsLinkEl.href = postsUrl;
  }

  function t() {
    return (window.SITE_I18N && window.SITE_I18N[state.lang]) || (window.SITE_I18N && window.SITE_I18N.en) || {};
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatNoteHtml(noteStr) {
    const escaped = escapeHtml(noteStr);
    return escaped.replace(VENUE_HIGHLIGHT_RE, '<span class="paper-note-honor">$1</span>');
  }

  function getTrackLabel(trackId) {
    const found = trackTaxonomy.find(function (item) {
      return item.id === trackId;
    });
    if (!found) return trackId.toUpperCase();
    return found[state.lang] || found.en || trackId.toUpperCase();
  }

  function getTrackShortLabel(trackId) {
    const found = trackTaxonomy.find(function (item) {
      return item.id === trackId;
    });
    return found && found.short ? found.short : trackId.toUpperCase();
  }

  function getTopicLabel(topicId) {
    const found = topicTaxonomy.find(function (item) {
      return item.id === topicId;
    });
    if (!found) return topicId;
    return found[state.lang] || found.en || topicId;
  }

  function syncUrlParams() {
    try {
      const url = new URL(window.location.href);
      if (state.scope !== "day") {
        url.searchParams.set("scope", state.scope);
      } else {
        url.searchParams.delete("scope");
      }

      url.searchParams.delete("date");
      url.searchParams.delete("month");
      url.searchParams.delete("year");

      if (state.scope === "day" && state.selectedDate && state.selectedDate !== initialDate) {
        url.searchParams.set("date", state.selectedDate);
      } else if (state.scope === "month" && state.selectedMonth) {
        url.searchParams.set("month", state.selectedMonth);
      } else if (state.scope === "year" && state.selectedYear) {
        url.searchParams.set("year", state.selectedYear);
      }

      if (state.layout === "table") {
        url.searchParams.set("layout", "table");
      } else {
        url.searchParams.delete("layout");
      }
      window.history.replaceState(null, "", url.toString());
    } catch (e) {}
  }

  function revealReadingPaneTopIfScrolled() {
    if (!articleGridEl) return;
    const rect = articleGridEl.getBoundingClientRect();
    const headerOffset = 74;
    if (rect.top < headerOffset) {
      const targetY = window.scrollY + rect.top - headerOffset;
      window.scrollTo({ top: Math.max(0, targetY), behavior: "smooth" });
    }
  }

  function activateDay(dateStr, shouldScrollPane) {
    if (!dateStr) return;
    state.scope = "day";
    state.selectedDate = dateStr;
    state.selectedMonth = dateStr.slice(0, 7);
    state.selectedYear = dateStr.slice(0, 4);
    state.expandedYear = state.selectedYear;
    state.expandedMonth = state.selectedMonth;
    state.page = 1;
    syncUrlParams();
    renderFilterAxes();
    renderContent();
    if (shouldScrollPane) revealReadingPaneTopIfScrolled();
  }

  function activateMonth(monthStr, shouldScrollPane, toggleDatesIfSame) {
    if (!monthStr) return;
    const wasSameMonthOverview = state.scope === "month" && state.selectedMonth === monthStr;
    state.scope = "month";
    state.selectedMonth = monthStr;
    state.selectedYear = monthStr.slice(0, 4);
    state.expandedYear = state.selectedYear;
    if (toggleDatesIfSame && wasSameMonthOverview) {
      state.expandedMonth = state.expandedMonth === monthStr ? "" : monthStr;
    } else {
      state.expandedMonth = monthStr;
    }
    state.page = 1;
    syncUrlParams();
    renderFilterAxes();
    renderContent();
    if (shouldScrollPane) revealReadingPaneTopIfScrolled();
  }

  function activateYear(yearStr, shouldScrollPane) {
    if (!yearStr) return;
    state.scope = "year";
    state.selectedYear = yearStr;
    state.expandedYear = yearStr;
    state.expandedMonth = "";
    state.page = 1;
    syncUrlParams();
    renderFilterAxes();
    renderContent();
    if (shouldScrollPane) revealReadingPaneTopIfScrolled();
  }

  function activateAll(shouldScrollPane) {
    state.scope = "all";
    state.expandedMonth = "";
    state.page = 1;
    syncUrlParams();
    renderFilterAxes();
    renderContent();
    if (shouldScrollPane) revealReadingPaneTopIfScrolled();
  }

  /* Responsive single-line author auto-collapse */
  function buildAuthorCollapsedHtml(paperId, authors, keptIndices, isZh) {
    const keptSet = new Set(keptIndices);
    const total = authors.length;
    const titleText = isZh
      ? "展开全部 " + total + " 位作者"
      : "Show all " + total + " authors";
    const ellipsisBtn =
      '<button type="button" class="meta-ellipsis-btn" data-toggle-authors="' +
      escapeHtml(paperId) +
      '" data-toggle-action="expand" aria-expanded="false" title="' +
      escapeHtml(titleText) +
      '" aria-label="' +
      escapeHtml(titleText) +
      '">...</button>';

    const segments = [];
    let inOmittedSpan = false;
    for (let i = 0; i < total; i += 1) {
      if (keptSet.has(i)) {
        inOmittedSpan = false;
        segments.push(escapeHtml(authors[i]));
      } else if (!inOmittedSpan) {
        inOmittedSpan = true;
        segments.push(ellipsisBtn);
      }
    }
    return {
      html: segments.join(", "),
      plainText: authors
        .filter(function (_, idx) {
          return keptSet.has(idx);
        })
        .join(" ")
        .toLowerCase()
    };
  }

  function buildAuthorRenderInfo(p, isZh, dict) {
    const authors = p.authorsList;
    const fullStr = p.authorsStr;
    const fullEscaped = escapeHtml(fullStr);
    const collapseBtn =
      '<button type="button" class="meta-collapse-btn" data-toggle-authors="' +
      escapeHtml(p.id) +
      '" data-toggle-action="collapse" aria-expanded="true">' +
      escapeHtml(dict.collapseMeta || (isZh ? "收起" : "Less")) +
      "</button>";

    if (state.openAuthors.has(p.id)) {
      return { autoFitKey: "", isExpanded: true, html: fullEscaped + collapseBtn };
    }

    const total = authors.length;
    const tiers = [
      {
        html: fullEscaped,
        plainLower: fullStr.toLowerCase()
      }
    ];

    if (total > 3) {
      const t1 = buildAuthorCollapsedHtml(p.id, authors, [0, 1, total - 1], isZh);
      tiers.push({ html: t1.html, plainLower: t1.plainText });
    }
    if (total > 2) {
      const t2 = buildAuthorCollapsedHtml(p.id, authors, [0, total - 1], isZh);
      tiers.push({ html: t2.html, plainLower: t2.plainText });
    }
    if (total > 1) {
      const t3 = buildAuthorCollapsedHtml(p.id, authors, [0], isZh);
      tiers.push({ html: t3.html, plainLower: t3.plainText });
    }

    const key = "authors:" + p.id;
    metaCascadeTemplates[key] = {
      pid: p.id,
      tiers: tiers,
      expandedHtml: fullEscaped + collapseBtn
    };
    return { autoFitKey: key, isExpanded: false, html: fullEscaped };
  }

  function fitCollapsibleMetaLines(force) {
    if (!proseEl || state.layout !== "cards") return;
    const currentWidth = proseEl.clientWidth;
    if (!currentWidth) return;
    if (!force && currentWidth === lastMeasuredProseWidth) return;
    lastMeasuredProseWidth = currentWidth;

    const q = state.query.trim().toLowerCase();
    const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

    proseEl.querySelectorAll("dd[data-autofit-meta]").forEach(function (ddEl) {
      const key = ddEl.getAttribute("data-autofit-meta");
      const tpl = metaCascadeTemplates[key];
      if (!tpl || !tpl.tiers || !tpl.tiers.length) return;

      ddEl.innerHTML = tpl.tiers[0].html;
      ddEl.classList.remove("is-expanded");

      const computed = window.getComputedStyle(ddEl);
      const lineH = parseFloat(computed.lineHeight) || (parseFloat(computed.fontSize) || 14) * 1.58;
      const maxSingleLineH = lineH * 1.45;

      if (ddEl.offsetHeight <= maxSingleLineH || tpl.tiers.length === 1) {
        ddEl.setAttribute("data-active-tier", "0");
        return;
      }

      let chosenTier = tpl.tiers[tpl.tiers.length - 1];
      let chosenIdx = tpl.tiers.length - 1;
      for (let i = 1; i < tpl.tiers.length; i += 1) {
        ddEl.innerHTML = tpl.tiers[i].html;
        if (ddEl.offsetHeight <= maxSingleLineH || i === tpl.tiers.length - 1) {
          chosenTier = tpl.tiers[i];
          chosenIdx = i;
          break;
        }
      }

      if (qTokens.length > 0 && !state.manualCollapsedAuthors.has(tpl.pid)) {
        const fullLower = tpl.tiers[0].plainLower;
        const matchesHidden = qTokens.some(function (tk) {
          return fullLower.includes(tk) && !chosenTier.plainLower.includes(tk);
        });
        if (matchesHidden) {
          ddEl.innerHTML = tpl.expandedHtml;
          ddEl.classList.add("is-expanded");
          ddEl.setAttribute("data-active-tier", "search-expanded");
          return;
        }
      }

      ddEl.setAttribute("data-active-tier", String(chosenIdx));
    });
  }

  function toggleMultiSelect(selectedSet, clickedId) {
    if (!clickedId || clickedId === "all") {
      selectedSet.clear();
      return;
    }
    if (selectedSet.has(clickedId)) {
      selectedSet.delete(clickedId);
    } else {
      selectedSet.add(clickedId);
    }
  }

  function hasAnyActiveFilter() {
    return state.tracks.size > 0 || state.topics.size > 0 || state.query.trim() !== "";
  }

  function currentTheme() {
    return htmlEl.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }

  function applyTheme(nextTheme) {
    const normalized = nextTheme === "dark" ? "dark" : "light";
    htmlEl.setAttribute("data-theme", normalized);
    try {
      localStorage.setItem("theme", normalized);
      localStorage.setItem("ray-theme-mode", normalized);
    } catch (e) {}
  }

  function updateDarkLabel() {
    const dict = t();
    darkBtn.textContent = currentTheme() === "dark" ? dict.darkOnLabel : dict.darkOffLabel;
  }

  function formatLastSynced(dict) {
    const iso = dailyMeta.last_synced_utc || "";
    if (!iso) return "";
    const clean = iso.replace("T", " ").replace(/:\d{2}Z$/, " UTC");
    return (dict.lastSyncedPrefix || "Synced ") + clean;
  }

  function applyLangChrome() {
    const dict = t();
    htmlEl.setAttribute("lang", state.lang === "zh" ? "zh-CN" : "en");
    htmlEl.setAttribute("data-lang", state.lang);
    document.title = dict.pageTitle || "Daily TTA & TTT Papers";
    brandTitleEl.textContent = dict.brandTitle || "Daily Paper";
    if (awesomeLinkEl) awesomeLinkEl.textContent = dict.awesomeLink || "Awesome TTA";
    allPostsLinkEl.textContent = dict.allPostsLink || "← All Posts";
    homeLinkEl.textContent = dict.homeLink || "Homepage";
    heroTitleEl.textContent = dict.heroTitle || "Daily TTA & TTT Papers";
    heroLeadEl.textContent = dict.heroLead || "";
    if (repoStarLabelEl) repoStarLabelEl.textContent = dict.starLabel || "GitHub Stars";
    if (repoStarLinkEl) repoStarLinkEl.title = dict.starTitle || "";

    if (scopeAxisLabelEl) scopeAxisLabelEl.textContent = dict.scopeAxis || "View";
    trackAxisLabelEl.textContent = dict.trackAxis || "Track";
    topicAxisLabelEl.textContent = dict.topicAxis || "Topic";
    searchInput.placeholder = dict.searchPlaceholder || "";
    sortLabelEl.textContent = dict.sortLabel || "Sort";
    btnSortNewestEl.textContent = dict.sortNewest || "Newest";
    btnSortRelevanceEl.textContent = dict.sortRelevance || "Title focus";
    btnSortOldestEl.textContent = dict.sortOldest || "Oldest";
    if (layoutLabelEl) layoutLabelEl.textContent = dict.layoutLabel || "Layout";
    if (btnLayoutCardsEl) btnLayoutCardsEl.textContent = dict.layoutCards || "Detailed";
    if (btnLayoutTableEl) btnLayoutTableEl.textContent = dict.layoutTable || "Quick table";
    resetBtn.textContent = dict.resetBtn || "Reset";
    spineTocHeadingEl.textContent = dict.tocHeading || "Archive";

    footerNoteEl.textContent = dict.footerNote || "Daily TTA & TTT Papers";
    if (footerAwesomeLinkEl) footerAwesomeLinkEl.textContent = dict.footerAwesomeLink || "Awesome TTA Papers";
    footerHomeLinkEl.textContent = dict.footerHomeLink || "FANG Changrui · Homepage";
    footerPostsLinkEl.textContent = dict.footerPostsLink || "All Posts →";

    const syncedText = formatLastSynced(dict);
    if (lastSyncedEl) {
      lastSyncedEl.textContent = syncedText;
      if (syncSepEl) syncSepEl.hidden = !syncedText;
    }

    langBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-lang-btn") === state.lang);
    });

    layoutBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-layout-btn") === state.layout);
    });

    sortBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-sort-btn") === state.sortBy);
    });

    updateDarkLabel();
  }

  function bindAxisRow(containerEl, axisItems, isSelectedFn, attrName, onToggle) {
    if (!containerEl) return;
    containerEl.innerHTML = axisItems
      .map(function (item) {
        const isSelected = isSelectedFn(item.id);
        const countPart =
          typeof item.count === "number"
            ? '<span class="axis-count">(' + item.count + ")</span>"
            : "";
        return (
          '<button type="button" role="tab" class="axis-tab" ' +
          attrName +
          '="' +
          escapeHtml(item.id) +
          '" aria-selected="' +
          (isSelected ? "true" : "false") +
          '">' +
          escapeHtml(item.label) +
          countPart +
          "</button>"
        );
      })
      .join("");

    containerEl.querySelectorAll("[" + attrName + "]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        onToggle(btn.getAttribute(attrName));
      });
    });
  }

  function renderFilterAxes() {
    const dict = t();
    const total = papers.length;

    /* 0. Scope Axis (Daily / Monthly / Yearly / All archive) */
    const scopeItems = [
      { id: "day", label: dict.scopeDay || "Daily" },
      { id: "month", label: dict.scopeMonth || "Monthly" },
      { id: "year", label: dict.scopeYear || "Yearly" },
      { id: "all", label: dict.scopeAll || "All archive", count: total }
    ];
    bindAxisRow(
      scopeFiltersEl,
      scopeItems,
      function (id) {
        return state.scope === id;
      },
      "data-scope",
      function (clickedScope) {
        if (!clickedScope || clickedScope === state.scope) return;
        if (clickedScope === "day") {
          let targetDate = state.selectedDate;
          if (state.selectedMonth && (!targetDate || targetDate.slice(0, 7) !== state.selectedMonth)) {
            const inMonth = allDatesSorted.find((d) => d.slice(0, 7) === state.selectedMonth);
            if (inMonth) targetDate = inMonth;
          }
          activateDay(targetDate || initialDate, false);
        } else if (clickedScope === "month") {
          let targetMonth = state.selectedMonth || (state.selectedDate ? state.selectedDate.slice(0, 7) : initialMonth);
          if (state.selectedYear && targetMonth.slice(0, 4) !== state.selectedYear) {
            const inYear = allDatesSorted.find((d) => d.slice(0, 4) === state.selectedYear);
            if (inYear) targetMonth = inYear.slice(0, 7);
          }
          activateMonth(targetMonth, false, false);
        } else if (clickedScope === "year") {
          const targetYear = state.selectedYear || (state.selectedMonth ? state.selectedMonth.slice(0, 4) : initialYear);
          activateYear(targetYear, false);
        } else if (clickedScope === "all") {
          activateAll(false);
        }
      }
    );

    /* 1. Track (TTA / TTT) */
    const trackItems = [
      { id: "all", label: dict.allOption || "All", count: total },
      ...trackTaxonomy.map((tr) => ({
        id: tr.id,
        label: getTrackLabel(tr.id),
        count: papers.filter((p) => p.tracks.includes(tr.id)).length
      }))
    ];
    bindAxisRow(
      trackFiltersEl,
      trackItems,
      function (id) {
        return id === "all" ? state.tracks.size === 0 : state.tracks.has(id);
      },
      "data-track",
      function (clicked) {
        toggleMultiSelect(state.tracks, clicked);
        state.page = 1;
        renderFilterAxes();
        renderContent();
      }
    );

    /* 2. TTA / TTT Research Topic */
    const presentTopics = new Set();
    papers.forEach(function (p) {
      p.topics.forEach(function (tp) {
        presentTopics.add(tp);
      });
    });

    const orderedTopicIds = [];
    topicTaxonomy.forEach(function (tp) {
      if (presentTopics.has(tp.id)) orderedTopicIds.push(tp.id);
    });
    Array.from(presentTopics)
      .sort()
      .forEach(function (tp) {
        if (!orderedTopicIds.includes(tp)) orderedTopicIds.push(tp);
      });

    const topicItems = [
      { id: "all", label: dict.allOption || "All", count: total },
      ...orderedTopicIds.map((tp) => ({
        id: tp,
        label: getTopicLabel(tp),
        count: papers.filter((p) => p.topics.includes(tp)).length
      }))
    ];
    bindAxisRow(
      topicFiltersEl,
      topicItems,
      function (id) {
        return id === "all" ? state.topics.size === 0 : state.topics.has(id);
      },
      "data-topic",
      function (clicked) {
        toggleMultiSelect(state.topics, clicked);
        state.page = 1;
        renderFilterAxes();
        renderContent();
      }
    );

    resetBtn.hidden = !hasAnyActiveFilter();
  }

  function matchesPaper(p, qTokens) {
    if (state.tracks.size > 0 && !p.tracks.some((tr) => state.tracks.has(tr))) return false;
    if (state.topics.size > 0 && !p.topics.some((tp) => state.topics.has(tp))) return false;
    if (!qTokens.length) return true;
    for (let i = 0; i < qTokens.length; i += 1) {
      if (!p.haystack.includes(qTokens[i])) return false;
    }
    return true;
  }

  function writeClipboardText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error("execCommand copy failed"));
      } catch (err) {
        reject(err);
      }
    });
  }

  function renderArchiveTree(filteredTotal, byYear, yearKeys, byMonth, byDate) {
    if (!spineArchiveTreeEl) return;
    const dict = t();

    if (!filteredTotal) {
      spineArchiveTreeEl.innerHTML = "";
      return;
    }

    const chevronSvg =
      '<svg class="tree-chevron" width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4.25 2.5L8 6L4.25 9.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const isAllActive = state.scope === "all";
    const allNodeHtml =
      '<button type="button" class="tree-all-btn' +
      (isAllActive ? " is-active" : "") +
      '" data-select-all="true">' +
      "<span>" +
      escapeHtml(dict.allArchiveNode || "All archive") +
      "</span>" +
      '<span class="tree-count">(' +
      filteredTotal +
      ")</span></button>";

    const yearsHtml = yearKeys
      .map(function (yr) {
        const yGroup = byYear[yr];
        const isYearOpen = state.expandedYear === yr;
        const isYearActive = state.scope === "year" && state.selectedYear === yr;
        const yrTitle = typeof dict.yearLabel === "function" ? dict.yearLabel(yr) : yr;

        const monthsHtml = yGroup.months
          .map(function (ym) {
            const mGroup = byMonth[ym];
            const isMonthOpen = state.expandedMonth === ym;
            const isMonthActive = state.scope === "month" && state.selectedMonth === ym;
            const mTitle =
              typeof dict.monthShortLabel === "function" ? dict.monthShortLabel(ym) : ym;

            const datesHtml = mGroup.dates
              .map(function (dateStr) {
                const dayCnt = byDate[dateStr].length;
                const isDayActive = state.scope === "day" && state.selectedDate === dateStr;
                return (
                  '<button type="button" class="spine-date-btn' +
                  (isDayActive ? " is-active" : "") +
                  '" data-select-date="' +
                  escapeHtml(dateStr) +
                  '">' +
                  "<span>" +
                  escapeHtml(dateStr.slice(5)) +
                  "</span>" +
                  '<span class="spine-date-count">(' +
                  dayCnt +
                  ")</span></button>"
                );
              })
              .join("");

            return (
              '<div class="month-node">' +
              '<div class="tree-node-row">' +
              '<button type="button" class="tree-fold-btn" data-toggle-month="' +
              escapeHtml(ym) +
              '" aria-expanded="' +
              (isMonthOpen ? "true" : "false") +
              '" aria-label="Toggle ' +
              escapeHtml(ym) +
              '">' +
              chevronSvg +
              "</button>" +
              '<button type="button" class="tree-select-btn' +
              (isMonthActive ? " is-active" : "") +
              '" data-select-month="' +
              escapeHtml(ym) +
              '">' +
              "<span>" +
              escapeHtml(mTitle) +
              "</span>" +
              '<span class="tree-count">(' +
              mGroup.items.length +
              ")</span></button>" +
              "</div>" +
              '<div class="month-dates"' +
              (isMonthOpen ? "" : " hidden") +
              ">" +
              datesHtml +
              "</div></div>"
            );
          })
          .join("");

        return (
          '<div class="year-group">' +
          '<div class="tree-node-row">' +
          '<button type="button" class="tree-fold-btn" data-toggle-year="' +
          escapeHtml(yr) +
          '" aria-expanded="' +
          (isYearOpen ? "true" : "false") +
          '" aria-label="Toggle ' +
          escapeHtml(yr) +
          '">' +
          chevronSvg +
          "</button>" +
          '<button type="button" class="tree-select-btn tree-select-btn--year' +
          (isYearActive ? " is-active" : "") +
          '" data-select-year="' +
          escapeHtml(yr) +
          '">' +
          "<span>" +
          escapeHtml(yrTitle) +
          "</span>" +
          '<span class="tree-count">(' +
          yGroup.items.length +
          ")</span></button>" +
          "</div>" +
          '<div class="year-months"' +
          (isYearOpen ? "" : " hidden") +
          ">" +
          monthsHtml +
          "</div></div>"
        );
      })
      .join("");

    spineArchiveTreeEl.innerHTML = allNodeHtml + yearsHtml;

    const activeEl = spineArchiveTreeEl.querySelector(".is-active");
    if (activeEl && spineArchiveTreeEl.scrollHeight > spineArchiveTreeEl.clientHeight) {
      const treeRect = spineArchiveTreeEl.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      if (elRect.bottom > treeRect.bottom) {
        spineArchiveTreeEl.scrollTop += elRect.bottom - treeRect.bottom + 12;
      } else if (elRect.top < treeRect.top) {
        spineArchiveTreeEl.scrollTop -= treeRect.top - elRect.top + 12;
      }
    }
  }

  function renderPaperEntryHtml(p, isZh, dict, copyIconSvg, chevronIconSvg, showDateJump) {
    const authorInfo = buildAuthorRenderInfo(p, isZh, dict);
    const authorsDdAttr = authorInfo.autoFitKey
      ? ' class="paper-authors" data-autofit-meta="' + escapeHtml(authorInfo.autoFitKey) + '"'
      : ' class="paper-authors is-expanded"';

    const tracksBtnsHtml = p.tracks
      .map(function (tr) {
        const act = state.tracks.has(tr) ? " is-active" : "";
        return (
          '<button type="button" class="inline-meta-filter' +
          act +
          '" data-inline-track="' +
          escapeHtml(tr) +
          '">' +
          escapeHtml(getTrackLabel(tr)) +
          "</button>"
        );
      })
      .join("");

    const dateJumpHtml = showDateJump
      ? '<span class="slash-sep" aria-hidden="true">·</span> <button type="button" class="inline-date-jump" data-jump-date="' +
        escapeHtml(p.published) +
        '">' +
        escapeHtml(p.published) +
        "</button>"
      : "";

    const topicsBtnsHtml = p.topics
      .map(function (tp) {
        const act = state.topics.has(tp) ? " is-active" : "";
        return (
          '<button type="button" class="inline-filter-trigger' +
          act +
          '" data-inline-topic="' +
          escapeHtml(tp) +
          '">#' +
          escapeHtml(getTopicLabel(tp)) +
          "</button>"
        );
      })
      .join("");

    const noteRowHtml = p.noteText
      ? "<dt>" +
        escapeHtml(dict.metaNote || "Note") +
        "</dt><dd>" +
        formatNoteHtml(p.noteText) +
        "</dd>"
      : "";

    const isOpenAttr = state.openSummaries.has(p.id) ? " open" : "";
    const safeDomId = p.id.replace(/[^A-Za-z0-9_-]/g, "-");

    const codeLinkHtml = p.code_url
      ? '<span class="slash-sep" aria-hidden="true">·</span><a href="' +
        escapeHtml(p.code_url) +
        '" target="_blank" rel="noopener">' +
        escapeHtml(dict.codeLabel || "Code") +
        "</a>"
      : "";

    const projectLinkHtml = p.project_url
      ? '<span class="slash-sep" aria-hidden="true">·</span><a href="' +
        escapeHtml(p.project_url) +
        '" target="_blank" rel="noopener">' +
        escapeHtml(dict.projectLabel || "Project Page") +
        "</a>"
      : "";

    const summaryTeaserText = isZh
      ? p.teaser_zh || p.abstract_zh || p.teaser || p.abstract
      : p.teaser || p.abstract;
    const summaryBodyText = isZh ? p.abstract_zh || p.abstract : p.abstract;

    return (
      '<article class="paper-entry" id="paper-' +
      escapeHtml(safeDomId) +
      '">' +
      '<h3 class="paper-title">' +
      '<a class="paper-title-link" href="' +
      escapeHtml(p.arxiv_url) +
      '" target="_blank" rel="noopener">' +
      escapeHtml(p.title) +
      "</a></h3>" +
      '<dl class="paper-meta">' +
      "<dt>" +
      escapeHtml(dict.metaTrack || "Track") +
      "</dt>" +
      "<dd>" +
      tracksBtnsHtml +
      dateJumpHtml +
      "</dd>" +
      "<dt>" +
      escapeHtml(dict.metaTopics || "Topics") +
      "</dt>" +
      '<dd class="paper-topics">' +
      topicsBtnsHtml +
      "</dd>" +
      "<dt>" +
      escapeHtml(dict.metaAuthors || "Authors") +
      "</dt>" +
      "<dd" +
      authorsDdAttr +
      ">" +
      authorInfo.html +
      "</dd>" +
      noteRowHtml +
      "</dl>" +
      '<details class="paper-summary" data-summary-id="' +
      escapeHtml(p.id) +
      '"' +
      isOpenAttr +
      ">" +
      '<summary class="paper-summary-toggle">' +
      chevronIconSvg +
      '<span class="paper-summary-label">' +
      escapeHtml(dict.summaryLabel || "Abstract") +
      "</span>" +
      '<span class="slash-sep paper-summary-sep" aria-hidden="true">·</span>' +
      '<span class="paper-summary-teaser">' +
      escapeHtml(summaryTeaserText) +
      "</span>" +
      "</summary>" +
      '<div class="paper-summary-body">' +
      '<p class="paper-takeaway">' +
      escapeHtml(summaryBodyText) +
      "</p>" +
      "</div>" +
      "</details>" +
      '<div class="paper-actions">' +
      '<div class="paper-links">' +
      '<a href="' +
      escapeHtml(p.arxiv_url) +
      '" target="_blank" rel="noopener">arXiv:' +
      escapeHtml(p.id) +
      "</a>" +
      '<span class="slash-sep" aria-hidden="true">·</span>' +
      '<a href="' +
      escapeHtml(p.pdf_url) +
      '" target="_blank" rel="noopener">PDF</a>' +
      codeLinkHtml +
      projectLinkHtml +
      "</div>" +
      '<div class="paper-bib-controls">' +
      '<button type="button" class="bib-toggle-link" data-toggle-bib="bib-panel-' +
      escapeHtml(safeDomId) +
      '" aria-expanded="false">' +
      escapeHtml(dict.showBib || "View BibTeX") +
      "</button>" +
      '<button type="button" class="bib-copy-btn" data-copy-bib="bib-code-' +
      escapeHtml(safeDomId) +
      '">' +
      copyIconSvg +
      '<span class="bib-copy-label">' +
      escapeHtml(dict.copyBib || "Copy BibTeX") +
      "</span></button>" +
      "</div>" +
      "</div>" +
      '<div class="paper-bib-panel" id="bib-panel-' +
      escapeHtml(safeDomId) +
      '" hidden><pre><code id="bib-code-' +
      escapeHtml(safeDomId) +
      '">' +
      escapeHtml(p.bibtex) +
      "</code></pre></div>" +
      "</article>"
    );
  }

  function renderQuickTableHtml(pageItems, dict) {
    const rowsHtml = pageItems
      .map(function (p) {
        const trackStr = p.tracks.map(getTrackShortLabel).join(" / ");
        const topicsHtml = p.topics
          .map(function (tp) {
            const act = state.topics.has(tp) ? " is-active" : "";
            return (
              '<button type="button" class="inline-filter-trigger' +
              act +
              '" data-inline-topic="' +
              escapeHtml(tp) +
              '">#' +
              escapeHtml(getTopicLabel(tp)) +
              "</button>"
            );
          })
          .join("");

        const codePart = p.code_url
          ? ' <span class="slash-sep" aria-hidden="true">·</span> <a href="' +
            escapeHtml(p.code_url) +
            '" target="_blank" rel="noopener">' +
            escapeHtml(dict.codeLabel || "Code") +
            "</a>"
          : "";

        return (
          "<tr>" +
          '<td class="table-date-cell"><button type="button" class="inline-date-jump" data-jump-date="' +
          escapeHtml(p.published) +
          '">' +
          escapeHtml(p.published) +
          "</button></td>" +
          "<td>" +
          '<a class="table-title-link" href="' +
          escapeHtml(p.arxiv_url) +
          '" target="_blank" rel="noopener">' +
          escapeHtml(p.title) +
          "</a>" +
          '<div class="table-subtopics">' +
          topicsHtml +
          "</div></td>" +
          '<td class="table-track-cell">' +
          escapeHtml(trackStr) +
          "</td>" +
          '<td class="table-links-cell">' +
          '<a href="' +
          escapeHtml(p.arxiv_url) +
          '" target="_blank" rel="noopener">arXiv</a>' +
          ' <span class="slash-sep" aria-hidden="true">·</span> ' +
          '<a href="' +
          escapeHtml(p.pdf_url) +
          '" target="_blank" rel="noopener">PDF</a>' +
          codePart +
          ' <span class="slash-sep" aria-hidden="true">·</span> ' +
          '<button type="button" class="table-bib-btn" data-copy-raw-bib="' +
          escapeHtml(p.id) +
          '">' +
          escapeHtml(dict.copyShort || "Copy Bib") +
          "</button></td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<div class="table-scroll"><table><thead><tr>' +
      "<th>" +
      escapeHtml(dict.colDate || "Date") +
      "</th>" +
      "<th>" +
      escapeHtml(dict.colPaper || "Title & Topics") +
      "</th>" +
      "<th>" +
      escapeHtml(dict.colTrack || "Track") +
      "</th>" +
      "<th>" +
      escapeHtml(dict.colLinks || "Links") +
      "</th>" +
      "</tr></thead><tbody>" +
      rowsHtml +
      "</tbody></table></div>"
    );
  }

  function buildStepNavHtml(stepAttr, newerKey, newerLabel, olderKey, olderLabel, dict) {
    if (!newerKey && !olderKey) return "";
    const parts = [];
    if (newerKey) {
      parts.push(
        '<button type="button" class="day-step-btn" ' +
          stepAttr +
          '="' +
          escapeHtml(newerKey) +
          '">' +
          escapeHtml((dict.newerPrefix || "← ") + newerLabel) +
          "</button>"
      );
    }
    if (newerKey && olderKey) {
      parts.push('<span class="slash-sep" aria-hidden="true">/</span>');
    }
    if (olderKey) {
      parts.push(
        '<button type="button" class="day-step-btn" ' +
          stepAttr +
          '="' +
          escapeHtml(olderKey) +
          '">' +
          escapeHtml(olderLabel + (dict.olderSuffix || " →")) +
          "</button>"
      );
    }
    return '<nav class="day-step-nav" aria-label="Adjacent periods">' + parts.join("") + "</nav>";
  }

  function buildPaginationHtml(currentPage, totalPages, dict) {
    if (totalPages <= 1) return "";
    const pages = [];
    for (let i = 1; i <= totalPages; i += 1) {
      if (i === 1 || i === totalPages || (i >= currentPage - 2 && i <= currentPage + 2)) {
        pages.push(i);
      } else if (pages[pages.length - 1] !== "...") {
        pages.push("...");
      }
    }

    const numsHtml = pages
      .map(function (item) {
        if (item === "...") {
          return '<span class="page-ellipsis" aria-hidden="true">…</span>';
        }
        return (
          '<button type="button" class="page-btn' +
          (item === currentPage ? " is-active" : "") +
          '" data-goto-page="' +
          item +
          '">' +
          item +
          "</button>"
        );
      })
      .join("");

    return (
      '<nav class="pagination-bar" aria-label="Pagination">' +
      '<button type="button" class="page-btn"' +
      (currentPage <= 1 ? " disabled" : ' data-goto-page="' + (currentPage - 1) + '"') +
      ">" +
      escapeHtml(dict.prevPage || "← Previous") +
      "</button>" +
      '<div class="page-numbers">' +
      numsHtml +
      "</div>" +
      '<button type="button" class="page-btn"' +
      (currentPage >= totalPages ? " disabled" : ' data-goto-page="' + (currentPage + 1) + '"') +
      ">" +
      escapeHtml(dict.nextPage || "Next →") +
      "</button>" +
      "</nav>"
    );
  }

  function sortScopePapers(items) {
    return items.slice().sort(function (a, b) {
      if (state.sortBy === "oldest") {
        return (
          a.published.localeCompare(b.published) ||
          b.relevanceScore - a.relevanceScore ||
          String(a.id).localeCompare(String(b.id))
        );
      }
      if (state.sortBy === "relevance") {
        return (
          Number(b.matchedInTitle) - Number(a.matchedInTitle) ||
          b.relevanceScore - a.relevanceScore ||
          b.published.localeCompare(a.published) ||
          String(b.id).localeCompare(String(a.id))
        );
      }
      return (
        b.published.localeCompare(a.published) ||
        b.relevanceScore - a.relevanceScore ||
        String(b.id).localeCompare(String(a.id))
      );
    });
  }

  function renderContent() {
    const dict = t();
    const isZh = state.lang === "zh";
    const q = state.query.trim().toLowerCase();
    const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

    const filtered = papers.filter((p) => matchesPaper(p, qTokens));

    const summaryParts = [];
    if (state.tracks.size > 0) {
      summaryParts.push(
        Array.from(state.tracks)
          .map((tr) => getTrackLabel(tr))
          .join(" / ")
      );
    }
    if (state.topics.size > 0) {
      summaryParts.push(
        Array.from(state.topics)
          .map((tp) => "#" + getTopicLabel(tp))
          .join(" / ")
      );
    }
    if (state.query.trim()) {
      summaryParts.push('"' + state.query.trim() + '"');
    }
    const summaryText = summaryParts.length
      ? (dict.activeFilterPrefix || "Filtered by · ") + summaryParts.join(" · ")
      : "";
    activeSummaryEl.textContent = summaryText;
    activeSummaryEl.hidden = !summaryText;
    resetBtn.hidden = !hasAnyActiveFilter();

    if (!filtered.length) {
      resultsCountEl.textContent = isZh ? "无匹配论文" : "0 matching papers";
      if (toggleAllSummariesBtn) toggleAllSummariesBtn.hidden = true;
      renderArchiveTree(0, Object.create(null), [], Object.create(null), Object.create(null));
      proseEl.innerHTML =
        '<p class="empty-state">' + escapeHtml(dict.emptyState || "No matching papers.") + "</p>";
      return;
    }

    /* Group filtered archive into Year -> Month -> Date hierarchies */
    const byDate = Object.create(null);
    const byMonth = Object.create(null);
    const byYear = Object.create(null);

    filtered.forEach(function (p) {
      const d = p.published || "Unknown";
      const ym = p.monthKey || "Unknown";
      const yr = p.yearKey || "Unknown";

      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(p);

      if (!byMonth[ym]) byMonth[ym] = { items: [], dateSet: new Set(), dates: [] };
      byMonth[ym].items.push(p);
      byMonth[ym].dateSet.add(d);

      if (!byYear[yr]) byYear[yr] = { items: [], monthSet: new Set(), months: [] };
      byYear[yr].items.push(p);
      byYear[yr].monthSet.add(ym);
    });

    const dateKeysSorted = Object.keys(byDate).sort((a, b) => b.localeCompare(a));
    const monthKeysSorted = Object.keys(byMonth).sort((a, b) => b.localeCompare(a));
    const yearKeysSorted = Object.keys(byYear).sort((a, b) => b.localeCompare(a));

    monthKeysSorted.forEach(function (ym) {
      byMonth[ym].dates = Array.from(byMonth[ym].dateSet).sort((a, b) => b.localeCompare(a));
    });
    yearKeysSorted.forEach(function (yr) {
      byYear[yr].months = Array.from(byYear[yr].monthSet).sort((a, b) => b.localeCompare(a));
    });

    /* Snap selected Day / Month / Year cleanly if active filter narrowed them out */
    if (!byDate[state.selectedDate]) {
      state.selectedDate = dateKeysSorted[0];
    }
    if (!byMonth[state.selectedMonth]) {
      state.selectedMonth = monthKeysSorted[0];
    }
    if (!byYear[state.selectedYear]) {
      state.selectedYear = yearKeysSorted[0];
    }
    if (state.scope === "day") {
      state.selectedMonth = state.selectedDate.slice(0, 7);
      state.selectedYear = state.selectedDate.slice(0, 4);
      if (!state.expandedYear) state.expandedYear = state.selectedYear;
    } else if (state.scope === "month") {
      state.selectedYear = state.selectedMonth.slice(0, 4);
    }

    renderArchiveTree(filtered.length, byYear, yearKeysSorted, byMonth, byDate);

    /* Determine active scope's paper collection, heading, and adjacent period stepper */
    let rawScopePapers = [];
    let scopeLabel = "";
    let stepNavHtml = "";

    if (state.scope === "day") {
      rawScopePapers = byDate[state.selectedDate] || [];
      scopeLabel = state.selectedDate;
      const idx = dateKeysSorted.indexOf(state.selectedDate);
      const newer = idx > 0 ? dateKeysSorted[idx - 1] : "";
      const older = idx >= 0 && idx < dateKeysSorted.length - 1 ? dateKeysSorted[idx + 1] : "";
      stepNavHtml = buildStepNavHtml(
        "data-step-day",
        newer,
        newer ? newer.slice(5) : "",
        older,
        older ? older.slice(5) : "",
        dict
      );
    } else if (state.scope === "month") {
      rawScopePapers = (byMonth[state.selectedMonth] && byMonth[state.selectedMonth].items) || [];
      scopeLabel =
        typeof dict.monthLabel === "function"
          ? dict.monthLabel(state.selectedMonth)
          : state.selectedMonth;
      const idx = monthKeysSorted.indexOf(state.selectedMonth);
      const newer = idx > 0 ? monthKeysSorted[idx - 1] : "";
      const older = idx >= 0 && idx < monthKeysSorted.length - 1 ? monthKeysSorted[idx + 1] : "";
      const fmtM = function (ym) {
        if (!ym) return "";
        return typeof dict.monthLabel === "function" ? dict.monthLabel(ym) : ym;
      };
      stepNavHtml = buildStepNavHtml(
        "data-step-month",
        newer,
        fmtM(newer),
        older,
        fmtM(older),
        dict
      );
    } else if (state.scope === "year") {
      rawScopePapers = (byYear[state.selectedYear] && byYear[state.selectedYear].items) || [];
      scopeLabel =
        typeof dict.yearLabel === "function"
          ? dict.yearLabel(state.selectedYear)
          : state.selectedYear;
      const idx = yearKeysSorted.indexOf(state.selectedYear);
      const newer = idx > 0 ? yearKeysSorted[idx - 1] : "";
      const older = idx >= 0 && idx < yearKeysSorted.length - 1 ? yearKeysSorted[idx + 1] : "";
      const fmtY = function (yr) {
        if (!yr) return "";
        return typeof dict.yearLabel === "function" ? dict.yearLabel(yr) : yr;
      };
      stepNavHtml = buildStepNavHtml(
        "data-step-year",
        newer,
        fmtY(newer),
        older,
        fmtY(older),
        dict
      );
    } else {
      rawScopePapers = filtered;
      scopeLabel = dict.allArchiveNode || "All archive";
    }

    const sortedScopePapers = sortScopePapers(rawScopePapers);
    const pageSize = state.layout === "table" ? TABLE_PAGE_SIZE : CARDS_PAGE_SIZE;
    const totalPages = Math.max(1, Math.ceil(sortedScopePapers.length / pageSize));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;

    const startOffset = (state.page - 1) * pageSize;
    const pageItems = sortedScopePapers.slice(startOffset, startOffset + pageSize);

    if (typeof dict.showingScopeSummary === "function") {
      resultsCountEl.textContent = dict.showingScopeSummary(
        startOffset + 1,
        startOffset + pageItems.length,
        sortedScopePapers.length,
        filtered.length
      );
    } else {
      resultsCountEl.textContent =
        sortedScopePapers.length + " papers · " + filtered.length + " in archive";
    }

    function updateToggleAllLabel() {
      if (!toggleAllSummariesBtn) return;
      if (state.layout === "table") {
        toggleAllSummariesBtn.hidden = true;
        return;
      }
      toggleAllSummariesBtn.hidden = false;
      const allOpen = pageItems.every(function (p) {
        return state.openSummaries.has(p.id);
      });
      toggleAllSummariesBtn.textContent = allOpen
        ? dict.collapseAllSummaries || "Collapse abstracts"
        : dict.expandAllSummaries || "Expand abstracts";
    }
    updateToggleAllLabel();

    const headingText =
      typeof dict.scopeHeading === "function"
        ? dict.scopeHeading(state.scope, scopeLabel, sortedScopePapers.length)
        : scopeLabel + " · " + sortedScopePapers.length;

    metaCascadeTemplates = Object.create(null);

    let bodyHtml = "";
    if (state.layout === "table") {
      bodyHtml = renderQuickTableHtml(pageItems, dict);
    } else {
      const copyIconSvg =
        '<svg class="bib-copy-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.25" y="5.25" width="8.5" height="8.5" stroke="currentColor" stroke-width="1.4"/><path d="M10.75 5.25V2.25H2.25V10.75H5.25" stroke="currentColor" stroke-width="1.4"/></svg>';

      const chevronIconSvg =
        '<svg class="paper-summary-chevron" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4.25 2.5L8 6L4.25 9.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

      const showDateJump = state.scope !== "day";
      bodyHtml = pageItems
        .map((p) => renderPaperEntryHtml(p, isZh, dict, copyIconSvg, chevronIconSvg, showDateJump))
        .join("");
    }

    const paginationHtml = buildPaginationHtml(state.page, totalPages, dict);

    proseEl.innerHTML =
      '<section class="day-section">' +
      '<div class="day-heading-bar">' +
      '<h2 class="day-heading">' +
      escapeHtml(headingText) +
      "</h2>" +
      stepNavHtml +
      "</div>" +
      bodyHtml +
      paginationHtml +
      "</section>";

    /* Bind inline filter buttons */
    proseEl.querySelectorAll("[data-inline-track]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        toggleMultiSelect(state.tracks, btn.getAttribute("data-inline-track"));
        state.page = 1;
        renderFilterAxes();
        renderContent();
      });
    });

    proseEl.querySelectorAll("[data-inline-topic]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        toggleMultiSelect(state.topics, btn.getAttribute("data-inline-topic"));
        state.page = 1;
        renderFilterAxes();
        renderContent();
      });
    });

    /* Bind <details> summary toggle state tracking */
    proseEl.querySelectorAll("details[data-summary-id]").forEach(function (det) {
      det.addEventListener("toggle", function () {
        const pid = det.getAttribute("data-summary-id");
        if (!pid) return;
        if (det.open) state.openSummaries.add(pid);
        else state.openSummaries.delete(pid);
        updateToggleAllLabel();
      });
    });

    /* Bind BibTeX toggle & copy buttons (Cards view) */
    proseEl.querySelectorAll("[data-toggle-bib]").forEach(function (btn) {
      const panelEl = document.getElementById(btn.getAttribute("data-toggle-bib"));
      if (!panelEl) return;
      btn.addEventListener("click", function () {
        const willOpen = panelEl.hidden;
        panelEl.hidden = !willOpen;
        btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        btn.textContent = willOpen ? t().hideBib : t().showBib;
      });
    });

    proseEl.querySelectorAll("[data-copy-bib]").forEach(function (btn) {
      const codeEl = document.getElementById(btn.getAttribute("data-copy-bib"));
      if (!codeEl) return;
      const labelSpan = btn.querySelector(".bib-copy-label");
      btn.addEventListener("click", function () {
        writeClipboardText(codeEl.textContent.trim()).then(function () {
          if (labelSpan) labelSpan.textContent = t().copiedBib;
          btn.classList.add("is-copied");
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () {
            if (labelSpan) labelSpan.textContent = t().copyBib;
            btn.classList.remove("is-copied");
          }, 1800);
        });
      });
    });

    /* Bind BibTeX one-click copy in Quick Table rows */
    proseEl.querySelectorAll("[data-copy-raw-bib]").forEach(function (btn) {
      const pid = btn.getAttribute("data-copy-raw-bib");
      const item = pid ? papersById[pid] : null;
      if (!item || !item.bibtex) return;
      btn.addEventListener("click", function () {
        writeClipboardText(item.bibtex.trim()).then(function () {
          btn.textContent = t().copiedShort || "Copied";
          btn.classList.add("is-copied");
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () {
            btn.textContent = t().copyShort || "Copy Bib";
            btn.classList.remove("is-copied");
          }, 1800);
        });
      });
    });

    if (state.layout === "cards") {
      fitCollapsibleMetaLines(true);
    }
  }

  async function syncRepoStars() {
    if (!repoStarCountEl) return;
    const cacheKey = "daily-paper:repo-stars";

    function showStars(n) {
      if (typeof n === "number") {
        repoStarCountEl.textContent = String(n);
        repoStarCountEl.hidden = false;
        if (repoStarSepEl) repoStarSepEl.hidden = false;
      }
    }

    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && typeof cached.stars === "number") {
        showStars(cached.stars);
        if (cached.cachedAt && Date.now() - cached.cachedAt < CACHE_TTL) {
          return;
        }
      }
    } catch (e) {}

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT) : null;

    try {
      const res = await fetch(REPO_API_URL, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        cache: "no-store",
        signal: controller ? controller.signal : undefined
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const repoData = await res.json();
      if (repoData && typeof repoData.stargazers_count === "number") {
        showStars(repoData.stargazers_count);
        try {
          localStorage.setItem(
            cacheKey,
            JSON.stringify({ stars: repoData.stargazers_count, cachedAt: Date.now() })
          );
        } catch (e) {}
      }
    } catch (err) {
      // Silently ignore before first push or when rate-limited
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function setLang(nextLang) {
    if (nextLang !== "en" && nextLang !== "zh") return;
    state.lang = nextLang;
    try {
      localStorage.setItem("ray-site-lang", nextLang);
    } catch (e) {}
    applyLangChrome();
    renderFilterAxes();
    renderContent();
  }

  function parseMultiParam(rawVal) {
    if (!rawVal) return [];
    return String(rawVal)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /* Initialize preferences & URL params */
  try {
    const params = new URLSearchParams(window.location.search);
    const urlLang = params.get("lang");
    const savedLang = localStorage.getItem("ray-site-lang");
    if (urlLang === "en" || urlLang === "zh") {
      state.lang = urlLang;
      localStorage.setItem("ray-site-lang", urlLang);
    } else if (savedLang === "en" || savedLang === "zh") {
      state.lang = savedLang;
    }

    const urlTheme = params.get("theme");
    const savedTheme =
      urlTheme === "dark" || urlTheme === "light"
        ? urlTheme
        : localStorage.getItem("theme") || localStorage.getItem("ray-theme-mode");
    applyTheme(savedTheme === "dark" ? "dark" : "light");

    parseMultiParam(params.get("track")).forEach((tr) => {
      if (papers.some((p) => p.tracks.includes(tr))) state.tracks.add(tr);
    });
    parseMultiParam(params.get("topic")).forEach((tp) => {
      if (papers.some((p) => p.topics.includes(tp))) state.topics.add(tp);
    });

    const scopeParam = params.get("scope");
    if (scopeParam === "day" || scopeParam === "month" || scopeParam === "year" || scopeParam === "all") {
      state.scope = scopeParam;
      if (scopeParam !== "day") state.expandedMonth = "";
    }

    const layoutParam = params.get("layout");
    if (layoutParam === "cards" || layoutParam === "table") {
      state.layout = layoutParam;
    }

    const dateParam = params.get("date");
    if (dateParam && allDatesSorted.includes(dateParam)) {
      state.scope = "day";
      state.selectedDate = dateParam;
      state.selectedMonth = dateParam.slice(0, 7);
      state.selectedYear = dateParam.slice(0, 4);
      state.expandedYear = state.selectedYear;
      state.expandedMonth = state.selectedMonth;
    }

    const monthParam = params.get("month");
    if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
      state.selectedMonth = monthParam;
      state.selectedYear = monthParam.slice(0, 4);
      state.expandedYear = state.selectedYear;
      if (scopeParam === "month" || !scopeParam) {
        state.scope = "month";
        state.expandedMonth = monthParam;
      }
    }

    const yearParam = params.get("year");
    if (yearParam && /^\d{4}$/.test(yearParam)) {
      state.selectedYear = yearParam;
      state.expandedYear = yearParam;
      if (scopeParam === "year" || !scopeParam) {
        state.scope = "year";
        state.expandedMonth = "";
      }
    }

    const qParam = params.get("q");
    if (qParam) {
      state.query = qParam;
      searchInput.value = qParam;
    }
    const expandParam = params.get("expand");
    if (expandParam === "all") {
      papers.forEach((p) => state.openSummaries.add(p.id));
    }
  } catch (e) {}

  /* Delegate clicks on Left Archive Tree (All / Year / Month / Day) */
  if (spineArchiveTreeEl) {
    spineArchiveTreeEl.addEventListener("click", function (e) {
      const allBtn = e.target.closest("[data-select-all]");
      if (allBtn) {
        activateAll(true);
        return;
      }

      const foldYearBtn = e.target.closest("[data-toggle-year]");
      if (foldYearBtn) {
        const yr = foldYearBtn.getAttribute("data-toggle-year");
        if (yr) {
          state.expandedYear = state.expandedYear === yr ? "" : yr;
          renderContent();
        }
        return;
      }

      const selectYearBtn = e.target.closest("[data-select-year]");
      if (selectYearBtn) {
        const yr = selectYearBtn.getAttribute("data-select-year");
        if (yr) {
          activateYear(yr, true);
        }
        return;
      }

      const foldMonthBtn = e.target.closest("[data-toggle-month]");
      if (foldMonthBtn) {
        const ym = foldMonthBtn.getAttribute("data-toggle-month");
        if (ym) {
          state.expandedMonth = state.expandedMonth === ym ? "" : ym;
          renderContent();
        }
        return;
      }

      const selectMonthBtn = e.target.closest("[data-select-month]");
      if (selectMonthBtn) {
        const ym = selectMonthBtn.getAttribute("data-select-month");
        if (ym) {
          activateMonth(ym, true, true);
        }
        return;
      }

      const dateBtn = e.target.closest("[data-select-date]");
      if (dateBtn) {
        const targetDate = dateBtn.getAttribute("data-select-date");
        if (targetDate) {
          activateDay(targetDate, true);
        }
      }
    });
  }

  langBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      setLang(btn.getAttribute("data-lang-btn"));
    });
  });

  darkBtn.addEventListener("click", function () {
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
    updateDarkLabel();
  });

  window.addEventListener("storage", function (e) {
    if ((e.key === "theme" || e.key === "ray-theme-mode") && (e.newValue === "dark" || e.newValue === "light")) {
      htmlEl.setAttribute("data-theme", e.newValue);
      updateDarkLabel();
    }
    if (e.key === "ray-site-lang" && (e.newValue === "en" || e.newValue === "zh")) {
      state.lang = e.newValue;
      applyLangChrome();
      renderFilterAxes();
      renderContent();
    }
  });

  sortBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.sortBy = btn.getAttribute("data-sort-btn");
      state.page = 1;
      sortBtns.forEach(function (b) {
        b.classList.toggle("is-active", b.getAttribute("data-sort-btn") === state.sortBy);
      });
      renderContent();
    });
  });

  layoutBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      const nextLayout = btn.getAttribute("data-layout-btn");
      if (!nextLayout || nextLayout === state.layout) return;
      state.layout = nextLayout;
      state.page = 1;
      layoutBtns.forEach(function (b) {
        b.classList.toggle("is-active", b.getAttribute("data-layout-btn") === state.layout);
      });
      syncUrlParams();
      renderContent();
    });
  });

  searchInput.addEventListener("input", function (e) {
    state.query = e.target.value;
    state.page = 1;
    state.manualCollapsedAuthors.clear();
    renderContent();
  });

  resetBtn.addEventListener("click", function () {
    state.tracks.clear();
    state.topics.clear();
    state.query = "";
    state.page = 1;
    state.manualCollapsedAuthors.clear();
    searchInput.value = "";
    renderFilterAxes();
    renderContent();
  });

  proseEl.addEventListener("click", function (e) {
    const pageBtn = e.target.closest("[data-goto-page]");
    if (pageBtn) {
      const pNum = parseInt(pageBtn.getAttribute("data-goto-page"), 10);
      if (pNum && pNum !== state.page) {
        state.page = pNum;
        renderContent();
        revealReadingPaneTopIfScrolled();
      }
      return;
    }

    const jumpDateBtn = e.target.closest("[data-jump-date]");
    if (jumpDateBtn) {
      const d = jumpDateBtn.getAttribute("data-jump-date");
      if (d) activateDay(d, true);
      return;
    }

    const stepDayBtn = e.target.closest("[data-step-day]");
    if (stepDayBtn) {
      activateDay(stepDayBtn.getAttribute("data-step-day"), true);
      return;
    }

    const stepMonthBtn = e.target.closest("[data-step-month]");
    if (stepMonthBtn) {
      activateMonth(stepMonthBtn.getAttribute("data-step-month"), true, false);
      return;
    }

    const stepYearBtn = e.target.closest("[data-step-year]");
    if (stepYearBtn) {
      activateYear(stepYearBtn.getAttribute("data-step-year"), true);
      return;
    }

    const authorBtn = e.target.closest("[data-toggle-authors]");
    if (authorBtn) {
      const pid = authorBtn.getAttribute("data-toggle-authors");
      const action = authorBtn.getAttribute("data-toggle-action");
      if (pid) {
        if (action === "collapse") {
          state.openAuthors.delete(pid);
          if (state.query.trim()) state.manualCollapsedAuthors.add(pid);
        } else {
          state.openAuthors.add(pid);
          state.manualCollapsedAuthors.delete(pid);
        }
        renderContent();
      }
    }
  });

  let resizeMetaRaf = 0;
  function scheduleFitMetaLines(force) {
    if (resizeMetaRaf) cancelAnimationFrame(resizeMetaRaf);
    resizeMetaRaf = requestAnimationFrame(function () {
      resizeMetaRaf = 0;
      fitCollapsibleMetaLines(Boolean(force));
    });
  }

  window.addEventListener(
    "resize",
    function () {
      scheduleFitMetaLines(false);
    },
    { passive: true }
  );

  if (typeof ResizeObserver === "function" && proseEl) {
    const ro = new ResizeObserver(function () {
      scheduleFitMetaLines(false);
    });
    ro.observe(proseEl);
  }

  if (document.fonts) {
    if (document.fonts.ready) {
      document.fonts.ready.then(function () {
        fitCollapsibleMetaLines(true);
      });
    }
    if (typeof document.fonts.addEventListener === "function") {
      document.fonts.addEventListener("loadingdone", function () {
        fitCollapsibleMetaLines(true);
      });
    }
  }

  window.addEventListener("load", function () {
    fitCollapsibleMetaLines(true);
  });

  if (toggleAllSummariesBtn) {
    toggleAllSummariesBtn.addEventListener("click", function () {
      const visibleDet = Array.prototype.slice.call(proseEl.querySelectorAll("details[data-summary-id]"));
      const allOpen = visibleDet.length > 0 && visibleDet.every(function (d) { return d.open; });
      visibleDet.forEach(function (d) {
        const pid = d.getAttribute("data-summary-id");
        d.open = !allOpen;
        if (pid) {
          if (!allOpen) state.openSummaries.add(pid);
          else state.openSummaries.delete(pid);
        }
      });
      toggleAllSummariesBtn.textContent = !allOpen ? t().collapseAllSummaries : t().expandAllSummaries;
    });
  }

  applyLangChrome();
  renderFilterAxes();
  renderContent();
  syncRepoStars();
})();
