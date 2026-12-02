# Agentic Stock Dashboard

A personal stock and forex dashboard with a small team of Claude-powered AI
analysts. It started as a copy of [stock-dashboard](https://github.com/Carabushu/Stock-Dashboard)
(data pipeline, explained scores, dashboard page) and adds:

| Agent | What it does | When |
|---|---|---|
| **News analyst** | Reads the latest headlines for each stock and explains why it moved | On demand, or daily |
| **Macro analyst** | Interprets the FRED data (inflation, Fed rate, jobs, yield curve, credit) and what it means for each currency pair | On demand, or daily |
| **Lead analyst** | Combines the technical/fundamental score, news and macro into a written daily report and explains every score | On demand, or daily |
| **Chat** | Ask the lead analyst anything; it consults the news and macro analysts when needed | Any time |

The reports appear in the **AI report** section of the dashboard (one card per
agent) and in each ticker's detail panel. Romanian setup guide: [SETUP-RO.md](SETUP-RO.md).

## How it fits together

```
GitHub Actions, Mon–Fri 21:30 UTC (update-data.yml)
  pipeline.fetch → pipeline.analyze → agents.run (if enabled) → commit data/ → publish GitHub Pages
                                         │
            news.json, agent_context.json, ai_report.json
                                         │
GitHub Pages (static page) ── chat question ──► Cloudflare Worker (chat-worker/)
                                                  holds ANTHROPIC_API_KEY + CHAT_PASSWORD,
                                                  lead analyst ↔ news / macro analysts
```

* **Agents** (`agents/`): Python, Anthropic SDK, structured JSON outputs.
  Settings in `config/agents.json` (model, effort, report language, `daily_ai`).
  **The daily AI run is off by default** (`"daily_ai": false`): market data still
  updates daily for free; the agents run only when you start *Update data* with
  "Run the AI analysts now" ticked. Set `"daily_ai": true` to run them every weekday. If one agent
  fails, the others still run and its previous report is kept and marked.
  Each run records its token usage and estimated cost (shown on the page).
* **Chat backend** (`chat-worker/`): a static page can't keep an API key secret,
  so a tiny Cloudflare Worker (free plan) holds it. The page sends your question
  plus a password; the worker checks the password and that the request comes
  from your GitHub Pages site, then runs the lead analyst with three tools:
  `get_instrument`, `consult_news_analyst`, `consult_macro_analyst`.
  Deployed by `.github/workflows/deploy-chat.yml`.

### Setup

1. **GitHub Pages:** Settings → Pages → Source: **GitHub Actions**.
2. **Secrets** (Settings → Secrets and variables → Actions):
   `ANTHROPIC_API_KEY`, `FRED_API_KEY`.
3. Run **Actions → Update data → Run workflow** once (tick "Run the AI analysts now" for an AI report).
4. **Chat:** free Cloudflare account → open *Workers & Pages* once (pick a
   workers.dev subdomain) → *My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"*.
   Add secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (shown on the
   Workers & Pages page) and `CHAT_PASSWORD` (any password you choose), then run
   **Actions → Deploy chat server**. On the dashboard, ⚙ Settings → enter the chat password.
5. Recommended: set a monthly spend limit in the Claude Console (Settings → Limits).

### Running the agents locally

```bash
pip install -r requirements.txt
export ANTHROPIC_API_KEY=...
python -m pipeline.fetch && python -m pipeline.analyze && python -m agents.run
cd chat-worker && npm ci && npm test      # chat backend tests (offline)
```

---

The sections below describe the data pipeline and scoring inherited from stock-dashboard.

## Step 1: data pipeline (done)

```bash
pip install -r requirements.txt

# manage your watchlist
python -m pipeline.watchlist list
python -m pipeline.watchlist add stocks TSLA META
python -m pipeline.watchlist remove stocks MSFT
python -m pipeline.watchlist add forex EUR/GBP      # stored as EURGBP

# download data -> data/snapshot.json and data/macro.json
python -m pipeline.fetch

# analyse -> data/analysis.json (scores, signals, reasons, chart data)
python -m pipeline.analyze

# tests
python -m pytest -q
```

Data sources (no API keys needed):

| What | Source |
|---|---|
| Stock prices (2 years daily), quote, fundamentals (P/E, PEG, growth, margins, sector…) | Yahoo Finance via `yfinance` |
| Forex pairs (EURUSD, EURRON…) | Yahoo Finance (`EURUSD=X`) |
| Benchmark for relative strength | SPY |
| Macro: CPI, Fed funds, unemployment, 10Y-2Y curve, HY credit spread, 10Y yield | FRED public CSV |
| Market fear gauge | VIX (`^VIX`) |

**FRED API key (free, recommended):** FRED's public download often times out
from GitHub's servers. Get a free key at https://fred.stlouisfed.org/docs/api/api_key.html
and add it in the repo under Settings → Secrets and variables → Actions as
`FRED_API_KEY`. Locally: `export FRED_API_KEY=...` before running the fetch.

If one ticker fails, the others still save; failures are listed in the log and
kept in the JSON with an `error` field.

## Step 2: how the score works

Every instrument gets a 0–100 **technical score** from five parts:

| Part | Points | What earns them |
|---|---|---|
| Trend | 35 | Price above the 50- and 200-day averages, 50 above 200, 20-day average rising |
| Momentum | 25 | RSI in the 50–70 zone, MACD above its signal, MACD histogram rising |
| Relative strength (stocks) / trend strength (forex) | 15 | Beating the S&P 500 over 3 months / ADX ≥ 25 with an uptrend |
| Volume flow | 10 | On-balance volume above its 20-day average (forex gets a neutral 5) |
| Drawdown | 15 | Close to the 52-week high |

Stocks also get a 0–100 **fundamental score** (valuation 30: P/E and PEG; growth 30:
earnings and revenue; profitability 25: margin and ROE; balance sheet 15: debt/equity).
Missing fields are left out and the rest rescaled.

**Final score (stocks)** = 60% technical + 40% fundamental, minus a market adjustment
(−5 when the S&P 500 is below its 200-day average, −2/−5 when the VIX is above 22/30).
**Forex** uses the technical score only.

**Verdicts:** stocks STRONG ≥70, LEAN LONG ≥60, NEUTRAL ≥45, WEAK ≥30, else AVOID.
Forex BULLISH ≥65, NEUTRAL ≥40, else BEARISH.

**Signals:** DIP (pullback in a long-term uptrend with low RSI), PULLBACK (uptrend
touching its 50-day average), BREAKOUT (near the 52-week high with a squeeze or
volume surge), OVERBOUGHT (RSI > 75), BROKEN (below a falling 200-day average).

**Risk plan:** stop 2×ATR below price (or just under nearby support), target the next
swing high or the 52-week high, and the reward-to-risk ratio.

Each instrument also gets a plain-English **reasons** list explaining the score.

This is a personal research tool, not financial advice.

## Step 3: the dashboard page

`site/` is a plain HTML/JS page (no build step). It reads `data/analysis.json` and
shows a Stocks tab and a Forex tab, market context, today's setups, a sortable
watchlist with score bars and signals, CSV export, and a detail panel per ticker
with a candlestick chart (EMA 20/50/200, stop and target lines), the score
breakdown, the reasons, indicators and fundamentals.

**Adding and removing tickers from the page:** the + Add and ✕ buttons run the
*Update data* workflow with your change. Two ways:
- *No setup:* the page links you to the workflow on GitHub; click **Run workflow** and
  fill in action / section / symbols.
- *One click:* in ⚙ Settings, paste a fine-grained GitHub token limited to this repo
  with **Actions: read and write**. It is stored only in your browser.

Preview locally: `python -m pipeline.analyze`, then copy `site/`, `data/analysis.json`
and `config/watchlist.json` into one folder (`data/` for the JSON) and run
`python -m http.server` there. Keys: `/` filter, `Esc` close, `R` reload.

Chart library: TradingView Lightweight Charts 4.2 (Apache-2.0), vendored in `site/vendor/`.

## Roadmap
1. Data pipeline ✅
2. Analysis engine ✅: indicators (RSI, MACD, EMAs, ATR, Bollinger, RS vs SPY) and an explained score
3. Dashboard page ✅: watchlist with add/remove, detail panel with chart, forex section, market context
4. Daily GitHub Action + GitHub Pages hosting ✅
5. AI analysts (news, macro, lead) + chat ✅
