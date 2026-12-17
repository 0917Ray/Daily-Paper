# Daily Papers

Automated daily arXiv paper tracker across configurable research directions — currently tracking **Test-Time Adaptation (TTA)** and **Test-Time Training (TTT)**, and designed for seamless expansion to new tracks and topics — styled in the unified editorial design system of [Awesome-Test-Time-Adaptation](https://github.com/0917Ray/Awesome-Test-Time-Adaptation) and synchronized with **Lark** custom bot notifications.

- **Website**: `https://0917ray.github.io/Daily-Paper/`
- **Schedule**: Runs daily at `09:25` (UTC+8 / Beijing Time) via GitHub Actions

## Project Structure

- `config.json`: Declarative retrieval & taxonomy configuration (arXiv search queries, allowed categories, research track regex rules, topic taxonomy, site metadata, and Lark settings). Add new entries under `arxiv.queries`, `arxiv.tracks`, and `arxiv.topics` to expand coverage without modifying code.
- `scripts/update_papers.py`: Zero-dependency Python 3 script that queries the arXiv Atom API, matches configured tracks & topics, deduplicates against `data/papers.json`, regenerates `papers-data.js`, and pushes interactive cards to Lark.
- `data/papers.json`: Rolling JSON archive of verified arXiv papers.
- `index.html` / `styles.css` / `app.js`: Pure static frontend supporting multi-scope browsing (`Daily / Monthly / Yearly / All archive`), 2-axis filtering (`Track × Topic`), full-text search, bilingual (`EN / 中文`) & `Light / Dark` theme sync, collapsible abstracts, and one-click BibTeX copy.
- `.github/workflows/daily.yml`: Daily cron workflow for arXiv sync, Lark push, and GitHub Pages deployment.

## Local Usage

```bash
# 1. Fetch recent arXiv papers across configured tracks (initial bootstrap, skips Lark push)
python3 scripts/update_papers.py --init

# 2. Rebuild papers-data.js locally after editing config.json
python3 scripts/update_papers.py --rebuild-only

# 3. Preview Lark interactive card JSON locally without sending
python3 scripts/update_papers.py --rebuild-only --dry-run-lark

# 4. Test sending the latest batch to your Lark group bot
LARK_WEBHOOK_URL="https://open.larksuite.com/open-apis/bot/v2/hook/YOUR_TOKEN" \
  python3 scripts/update_papers.py --test-lark

# 5. Start a local static server for preview
python3 -m http.server 8765
```

## Expanding Research Scope

To track additional research directions in the future, edit `config.json`:

1. Append new arXiv Atom search expressions under `arxiv.queries`.
2. Add a new track definition (`id`, `short_label`, `label_en`, `label_zh`, and `patterns`) under `arxiv.tracks`.
3. Optionally add fine-grained topic regex rules under `arxiv.topics`, then run `python3 scripts/update_papers.py --rebuild-only` (or push to `main`). Both the website UI (`Track` filter bar, hero description) and Lark cards will automatically reflect the expanded tracks.

## Deployment & Lark Setup

1. **Enable GitHub Pages**:
   In GitHub repository **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
2. **Add Lark Webhook Secret**:
   - In Lark, open your target chat group → **Settings → Bots → Add Bot → Custom Bot**, and copy the **Webhook URL** (and optional **Signature Verification** secret).
   - In GitHub repository **Settings → Secrets and variables → Actions → New repository secret**:
     - `LARK_WEBHOOK_URL`: Your Lark bot webhook URL (`https://open.larksuite.com/open-apis/bot/v2/hook/...`)
     - `LARK_SECRET` *(optional)*: Only needed if you enabled Signature Verification on the Lark bot.
