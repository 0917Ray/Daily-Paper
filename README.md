# Daily TTA & TTT Papers

Automated daily arXiv paper tracker for **Test-Time Adaptation (TTA)** and **Test-Time Training (TTT)**, styled in the unified editorial design system of [Awesome-Test-Time-Adaptation](https://github.com/0917Ray/Awesome-Test-Time-Adaptation) and synchronized with **Lark** custom bot notifications.

- **Website**: `https://0917ray.github.io/Daily-Paper/`
- **Schedule**: Runs daily at `09:25` (UTC+8 / Beijing Time) via GitHub Actions

## Project Structure

- `config.json`: Declarative retrieval rules (arXiv search queries, allowed categories, TTA / TTT regex patterns, research topic taxonomy, and Lark settings).
- `scripts/update_papers.py`: Zero-dependency Python 3 script that queries the arXiv Atom API, classifies TTA/TTT topics, deduplicates against `data/papers.json`, regenerates `papers-data.js`, and pushes interactive cards to Lark.
- `data/papers.json`: Rolling JSON archive of verified TTA & TTT papers.
- `index.html` / `styles.css` / `app.js`: Pure static frontend supporting 2-axis filtering (`Track × Topic`), month-folded accordion archive with instant single-day switching, full-text search, bilingual (`EN / 中文`) & `Light / Dark` theme sync, collapsible abstracts, and one-click BibTeX copy.
- `.github/workflows/daily.yml`: Daily cron workflow for arXiv sync, Lark push, and GitHub Pages deployment.

## Local Usage

```bash
# 1. Fetch recent arXiv TTA & TTT papers (initial bootstrap, skips Lark push)
python3 scripts/update_papers.py --init

# 2. Preview Lark interactive card JSON locally without sending
python3 scripts/update_papers.py --dry-run-lark

# 3. Test sending the latest batch to your Lark group bot
LARK_WEBHOOK_URL="https://open.larksuite.com/open-apis/bot/v2/hook/YOUR_TOKEN" \
  python3 scripts/update_papers.py --test-lark

# 4. Start a local static server for preview
python3 -m http.server 8765
```

## Deployment & Lark Setup

1. **Enable GitHub Pages**:
   In GitHub repository **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
2. **Add Lark Webhook Secret**:
   - In Lark, open your target chat group → **Settings → Bots → Add Bot → Custom Bot**, and copy the **Webhook URL** (and optional **Signature Verification** secret).
   - In GitHub repository **Settings → Secrets and variables → Actions → New repository secret**:
     - `LARK_WEBHOOK_URL`: Your Lark bot webhook URL (`https://open.larksuite.com/open-apis/bot/v2/hook/...`)
     - `LARK_SECRET` *(optional)*: Only needed if you enabled Signature Verification on the Lark bot.
