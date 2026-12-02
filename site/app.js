/* Agentic Stock Dashboard front end: reads analysis.json + watchlist.json produced by the Python pipeline. */
(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  const state = {
    data: null, watchlist: null,
    tab: store.get("tab", "stocks"),
    sort: store.get("sort", { key: "score", dir: -1 }),
    filter: "", open: null, chart: null,
    pending: store.get("pending", []),   // [{action, section, symbol, at}]
  };

  // ------------------------------------------------------------ formatting
  const isFx = () => state.tab === "forex";
  const fmtPrice = (v) => v == null ? "—" : isFx() ? Number(v).toFixed(v >= 20 ? 3 : 4) : "$" + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPct = (v, d = 2) => v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(d)}%`;
  const fmtNum = (v, d = 2) => v == null ? "—" : Number(v).toFixed(d);
  const fmtBig = (v) => { if (v == null) return "—"; const a = Math.abs(v); return a >= 1e12 ? (v / 1e12).toFixed(2) + "T" : a >= 1e9 ? (v / 1e9).toFixed(1) + "B" : a >= 1e6 ? (v / 1e6).toFixed(1) + "M" : String(v); };
  const ratioPct = (v) => v == null ? "—" : (v * 100).toFixed(1) + "%";
  const cls = (v) => v == null ? "" : v > 0 ? "up" : v < 0 ? "down" : "";
  const scoreColor = (s) => s >= 65 ? css("--up") : s >= 45 ? css("--warn") : css("--down");
  const verdictColor = (v) => /STRONG|LEAN|BULL/.test(v) ? "up" : /NEUTRAL/.test(v) ? "warn" : "down";

  // ------------------------------------------------------------ data
  async function getJSON(path) {
    const r = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  }

  async function load() {
    try {
      const [data, watchlist] = await Promise.all([getJSON("data/analysis.json"), getJSON("data/watchlist.json").catch(() => null)]);
      state.data = data; state.watchlist = watchlist;
      prunePending();
      render();
    } catch (e) {
      $("#asOf").textContent = "Could not load data: " + e.message;
    }
  }

  function prunePending() {
    // a pending change is done once the published data reflects it (or after 2 hours)
    const now = Date.now();
    state.pending = state.pending.filter((p) => {
      if (now - p.at > 2 * 3600e3) return false;
      const have = !!(state.data?.[p.section]?.[p.symbol]);
      return p.action === "add" ? !have : have;
    });
    store.set("pending", state.pending);
  }

  // ------------------------------------------------------------ header / market
  function renderHeader() {
    document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === state.tab)));
    const g = state.data.data_as_of || state.data.generated_at;
    $("#asOf").textContent = g ? "Data as of " + new Date(g).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  }

  const MACRO_FMT = {
    CPIAUCSL: (o) => ({ k: "CPI (index)", v: fmtNum(o.value, 1), d: o.prev ? fmtPct((o.value / o.prev - 1) * 100) + " m/m" : "" }),
    FEDFUNDS: (o) => ({ k: "Fed funds", v: fmtNum(o.value) + "%", d: o.prev != null ? deltaPts(o) : "" }),
    UNRATE: (o) => ({ k: "Unemployment", v: fmtNum(o.value, 1) + "%", d: o.prev != null ? deltaPts(o) : "" }),
    T10Y2Y: (o) => ({ k: "10Y–2Y curve", v: fmtNum(o.value) + "%", d: o.value < 0 ? "inverted" : "normal" }),
    BAMLH0A0HYM2: (o) => ({ k: "HY credit spread", v: fmtNum(o.value) + "%", d: o.prev != null ? deltaPts(o) : "" }),
    DGS10: (o) => ({ k: "10Y Treasury", v: fmtNum(o.value) + "%", d: o.prev != null ? deltaPts(o) : "" }),
    VIX: (o) => ({ k: "VIX", v: fmtNum(o.value, 1), d: o.value >= 30 ? "fear" : o.value >= 22 ? "elevated" : "calm" }),
  };
  function deltaPts(o) { const d = o.value - o.prev; return `${d > 0 ? "+" : ""}${d.toFixed(2)} pts`; }

  function renderMarket() {
    const m = state.data.market || {};
    const tiles = [];
    if (m.spy_price != null) tiles.push({ k: "S&P 500 (SPY)", v: "$" + fmtNum(m.spy_price), d: m.spy_above_200 ? "above 200-day" : "below 200-day", c: m.spy_above_200 ? "up" : "down" });
    for (const [id, o] of Object.entries(m.macro || {})) {
      const f = MACRO_FMT[id]; if (!f) continue;
      const t = f(o); t.title = `${o.label} · ${o.date}${o.stale ? " (stale)" : ""}`; tiles.push(t);
    }
    $("#marketTiles").innerHTML = tiles.map((t) => `<div class="tile" title="${esc(t.title || "")}"><div class="k">${esc(t.k)}</div><div class="v">${esc(t.v)}</div><div class="d ${t.c || "muted"}">${esc(t.d)}</div></div>`).join("")
      || `<div class="muted">No market data yet.</div>`;
    $("#marketNotes").innerHTML = (m.notes || []).map(reasonLi).join("");
  }

  const TONE = { "+": ["▲", "up"], "-": ["▼", "down"], "!": ["⚠", "warn"] };
  const reasonLi = (r) => { const [i, c] = TONE[r.tone] || ["•", ""]; return `<li><span class="${c}">${i}</span><span>${esc(r.text)}</span></li>`; };

  // ------------------------------------------------------------ table
  function items() {
    const sec = state.data[state.tab] || {};
    const removing = new Set(state.pending.filter((p) => p.action === "remove" && p.section === state.tab).map((p) => p.symbol));
    let list = Object.values(sec).filter((a) => !removing.has(a.symbol));
    const f = state.filter.trim().toUpperCase();
    if (f) list = list.filter((a) => a.symbol.includes(f) || (a.name || "").toUpperCase().includes(f) || (a.sector || "").toUpperCase().includes(f));
    const { key, dir } = state.sort;
    const val = (a) => key === "rr" ? a.risk?.rr : a[key];
    return list.sort((a, b) => {
      if (a.error && !b.error) return 1; if (b.error && !a.error) return -1;
      const x = val(a), y = val(b);
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
    });
  }

  function renderToday() {
    const all = [...Object.values(state.data.stocks || {}), ...Object.values(state.data.forex || {})].filter((a) => !a.error);
    const chips = [];
    for (const a of all) for (const s of a.signals || []) if (!["BROKEN"].includes(s.type)) chips.push({ a, s });
    chips.sort((p, q) => q.a.score - p.a.score);
    $("#todayChips").innerHTML = chips.slice(0, 12).map(({ a, s }) =>
      `<button class="chip sig-${s.type}" data-jump="${esc(a.symbol)}" data-section="${a.symbol in (state.data.forex || {}) ? "forex" : "stocks"}" title="${esc(s.text)}">${esc(a.symbol)} ${esc(s.type.toLowerCase())} · ${a.score}</button>`).join("")
      || `<span class="muted small">No active setups.</span>`;
  }

  function renderRows() {
    const tbody = $("#rows");
    const list = items();
    document.querySelectorAll("th[data-sort]").forEach((th) => {
      const on = th.dataset.sort === state.sort.key;
      th.classList.toggle("sorted", on);
      th.textContent = th.textContent.replace(/ [↑↓]$/, "") + (on ? (state.sort.dir < 0 ? " ↓" : " ↑") : "");
    });
    $("#addInput").placeholder = isFx() ? "Add pair (e.g. EURGBP)" : "Add ticker (e.g. TSLA)";
    const pendingAdds = state.pending.filter((p) => p.action === "add" && p.section === state.tab);
    let html = list.map(rowHtml).join("");
    html += pendingAdds.map((p) => `<tr><td><span class="sym">${esc(p.symbol)}</span><div class="sub">waiting for next data run…</div></td><td colspan="7" class="muted small">Added — appears after the update workflow finishes (about 2–3 minutes).</td></tr>`).join("");
    tbody.innerHTML = html || `<tr><td colspan="8" class="muted">Nothing here yet. Add a ${isFx() ? "pair" : "ticker"} above.</td></tr>`;
    if (state.open && list.some((a) => a.symbol === state.open)) openDetail(state.open, false);
  }

  function rowHtml(a) {
    if (a.error) return `<tr class="row" data-sym="${esc(a.symbol)}"><td><span class="sym">${esc(a.symbol)}</span></td><td colspan="6" class="muted small">⚠ ${esc(a.error)}</td><td><button class="x" data-remove="${esc(a.symbol)}" aria-label="Remove ${esc(a.symbol)}">✕</button></td></tr>`;
    const sig = (a.signals || []).map((s) => `<span class="chip sig-${s.type}" title="${esc(s.text)}">${esc(s.type)}</span>`).join(" ") || `<span class="muted">—</span>`;
    const rs = a.indicators?.rs_3m;
    const sub = [a.name && !isFx() ? a.name : null, a.sector, rs != null ? `RS ${fmtPct(rs, 0)}` : null].filter(Boolean).join(" · ");
    const rr = a.risk?.rr;
    return `<tr class="row${state.open === a.symbol ? " open" : ""}" data-sym="${esc(a.symbol)}" tabindex="0">
      <td><span class="sym">${esc(a.symbol)}</span><div class="sub">${esc(sub)}</div></td>
      <td class="num">${fmtPrice(a.price)}</td>
      <td class="num ${cls(a.change_pct)}">${fmtPct(a.change_pct)}</td>
      <td class="num"><span class="score"><span class="bar"><i style="width:${a.score}%;background:${scoreColor(a.score)}"></i></span><b>${a.score}</b></span></td>
      <td><span class="verdict ${verdictColor(a.verdict)}">${esc(a.verdict)}</span></td>
      <td class="hide-xs">${sig}</td>
      <td class="num hide-sm ${rr >= 2 ? "up" : rr != null && rr < 1 ? "down" : ""}">${rr != null ? "1:" + fmtNum(rr, 1) : "—"}</td>
      <td><button class="x" data-remove="${esc(a.symbol)}" aria-label="Remove ${esc(a.symbol)}" title="Remove from watchlist">✕</button></td>
    </tr>`;
  }

  // ------------------------------------------------------------ detail
  function closeDetail() {
    state.chart?.remove(); state.chart = null;
    document.querySelector("tr.detail")?.remove();
    document.querySelectorAll("tr.row.open").forEach((r) => r.classList.remove("open"));
  }

  function openDetail(sym, toggle = true) {
    const wasOpen = state.open === sym && document.querySelector("tr.detail");
    closeDetail();
    if (toggle && wasOpen) { state.open = null; return; }
    const a = state.data[state.tab]?.[sym]; const row = document.querySelector(`tr.row[data-sym="${CSS.escape(sym)}"]`);
    if (!a || a.error || !row) return;
    state.open = sym; row.classList.add("open");
    const tr = document.createElement("tr"); tr.className = "detail";
    tr.innerHTML = `<td colspan="8">${detailHtml(a)}</td>`;
    row.after(tr);
    drawChart(a, tr.querySelector(".chart"), store.get("range", 130));
    // let the AI layer (ai.js) add its take on this instrument
    document.dispatchEvent(new CustomEvent("detail-open", { detail: { symbol: sym, section: state.tab, el: tr.querySelector(".detail-inner") } }));
    tr.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
      store.set("range", +b.dataset.range); drawChart(a, tr.querySelector(".chart"), +b.dataset.range);
      tr.querySelectorAll("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    }));
  }

  const PART_LABEL = { trend: "Trend", momentum: "Momentum", relative_strength: "vs S&P 500", trend_strength: "Trend strength", volume: "Volume flow", drawdown: "Near 52w high", valuation: "Valuation", growth: "Growth", profitability: "Profitability", balance_sheet: "Balance sheet" };

  function partsHtml(title, block) {
    if (!block) return "";
    const rows = Object.entries(block.parts).map(([k, p]) => {
      const pct = p.max ? (p.points / p.max) * 100 : 0;
      return `<div class="part"><span>${esc(PART_LABEL[k] || k)}</span><span class="bar"><i style="width:${pct}%;background:${scoreColor(pct)}"></i></span><span class="num">${p.points}/${p.max}</span></div>`;
    }).join("");
    return `<div><div class="small muted" style="margin:6px 0">${esc(title)} <b style="color:var(--text)">${block.score}</b>/100</div><div class="parts">${rows}</div></div>`;
  }

  function detailHtml(a) {
    const x = a.indicators || {}; const f = a.fundamentals || {}; const r = a.risk;
    const range = store.get("range", 130);
    const kv = (k, v, c = "") => `<div class="kv"><div class="k">${esc(k)}</div><div class="v ${c}">${v}</div></div>`;
    const ind = [
      kv("RSI 14", fmtNum(x.rsi, 1), x.rsi > 70 ? "down" : x.rsi < 30 ? "up" : ""),
      kv("MACD", fmtNum(x.macd, isFx() ? 5 : 2), x.macd > x.macd_signal ? "up" : "down"),
      kv("ADX 14", fmtNum(x.adx, 1)),
      kv("EMA 50", `${fmtPrice(x.ema50)} <span class="small ${cls(x.price - x.ema50)}">${fmtPct((x.price / x.ema50 - 1) * 100, 1)}</span>`),
      kv("EMA 200", `${fmtPrice(x.ema200)} <span class="small ${cls(x.price - x.ema200)}">${fmtPct((x.price / x.ema200 - 1) * 100, 1)}</span>`),
      kv("ATR (daily)", `${fmtNum(x.atr_pct, 2)}%`),
      kv("Bollinger pos.", x.bb_pos != null ? Math.round(x.bb_pos * 100) + "%" : "—"),
      kv("From 52w high", fmtPct(x.from_high_pct, 1), cls(x.from_high_pct)),
      kv("ROC 20d / 60d", `${fmtPct(x.roc_20, 1)} / ${fmtPct(x.roc_60, 1)}`),
      ...(isFx() ? [] : [
        kv("RS vs SPY 1M / 3M", `${fmtPct(x.rs_1m, 1)} / ${fmtPct(x.rs_3m, 1)}`, cls(x.rs_3m)),
        kv("Volume", x.volume_ratio != null ? fmtNum(x.volume_ratio, 2) + "× avg" : "—"),
        kv("OBV", x.obv_rising ? "Accumulation" : "Distribution", x.obv_rising ? "up" : "down"),
      ]),
      kv("Support", (x.supports || []).slice(0, 2).map(fmtPrice).join(" · ") || "—"),
      kv("Resistance", (x.resistances || []).slice(0, 2).map(fmtPrice).join(" · ") || "—"),
    ].join("");
    const fund = isFx() ? "" : `<div class="card wide"><h3>Fundamentals</h3><div class="grid-kv">${[
      kv("Market cap", fmtBig(f.market_cap)), kv("P/E", fmtNum(f.pe, 1)), kv("Forward P/E", fmtNum(f.forward_pe, 1)),
      kv("PEG", fmtNum(f.peg ?? f.peg_trailing, 2)), kv("P/S", fmtNum(f.ps, 1)), kv("P/B", fmtNum(f.pb, 1)),
      kv("EPS growth", ratioPct(f.eps_growth), cls(f.eps_growth)), kv("Revenue growth", ratioPct(f.revenue_growth), cls(f.revenue_growth)),
      kv("Profit margin", ratioPct(f.profit_margin)), kv("ROE", ratioPct(f.roe)), kv("Debt/equity", f.debt_to_equity != null ? fmtNum(f.debt_to_equity, 0) + "%" : "—"),
      kv("Dividend yield", f.dividend_yield != null ? fmtNum(f.dividend_yield, 2) + "%" : "—"),  // yfinance reports this in percent
      kv("Beta", fmtNum(f.beta, 2)),
    ].join("")}</div></div>`;
    const risk = r ? `<div class="card"><h3>Entry & risk <span style="float:right" class="${r.rr >= 2 ? "up" : r.rr < 1 ? "down" : ""}">R:R 1:${fmtNum(r.rr, 1)}</span></h3>
      <div class="risk-line">${fmtPrice(r.entry)} → stop <span class="down">${fmtPrice(r.stop)} (${fmtPct(r.stop_pct, 1)})</span></div>
      <div class="risk-line">target <span class="up">${fmtPrice(r.target)} (${fmtPct(r.target_pct, 1)})</span></div>
      <p class="small muted" style="margin:8px 0 0">Stop ≈ 2× the average daily range (ATR) or just under support; target = next swing high or 52-week high.</p></div>` : "";
    const sig = (a.signals || []).length ? `<ul class="reasons">${a.signals.map((s) => `<li><span class="chip sig-${s.type}" style="padding:0 4px">${esc(s.type[0])}</span><span><b>${esc(s.type)}</b> — ${esc(s.text)}</span></li>`).join("")}</ul>` : `<span class="muted small">No active setup.</span>`;
    const w = a.weights || {};
    return `<div class="detail-inner">
      <div class="chart-box">
        <div class="chart-tools">${[["1M", 22], ["3M", 65], ["6M", 130], ["1Y", 260]].map(([l, n]) => `<button class="ghost" data-range="${n}" aria-pressed="${n === range}">${l}</button>`).join("")}
          <span class="small muted" style="margin-left:auto;align-self:center">EMA <span style="color:#60a5fa">20</span> · <span style="color:#f59e0b">50</span> · <span style="color:#a855f7">200</span></span></div>
        <div class="chart"></div>
      </div>
      <div class="side">
        <div class="card"><h3>Score ${a.score} · ${esc(a.verdict)}</h3>
          ${partsHtml(`Technical (${w.technical ?? 100}%)`, a.technical)}
          ${partsHtml(`Fundamental (${w.fundamental ?? 0}%)`, a.fundamental)}
          ${a.market_adjustment ? `<div class="small down" style="margin-top:6px">Market adjustment ${a.market_adjustment}</div>` : ""}
        </div>
        ${risk}
      </div>
      <div class="card"><h3>Why this score</h3><ul class="reasons">${(a.reasons || []).map(reasonLi).join("") || "<li class='muted'>—</li>"}</ul></div>
      <div class="card"><h3>Setups</h3>${sig}</div>
      <div class="card wide"><h3>Indicators</h3><div class="grid-kv">${ind}</div></div>
      ${fund}
    </div>`;
  }

  function drawChart(a, el, bars) {
    state.chart?.remove(); state.chart = null;
    if (!window.LightweightCharts || !a.chart) { el.innerHTML = `<p class="muted small">Chart unavailable.</p>`; return; }
    const LC = window.LightweightCharts;
    const c = a.chart;
    const chart = LC.createChart(el, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: css("--muted"), fontFamily: css("--font") },
      grid: { vertLines: { color: css("--line") + "55" }, horzLines: { color: css("--line") + "55" } },
      rightPriceScale: { borderColor: css("--line") }, timeScale: { borderColor: css("--line") },
      crosshair: { mode: 0 },
      handleScroll: true, handleScale: true,
    });
    const prec = isFx() ? 4 : 2;
    const candles = chart.addCandlestickSeries({
      upColor: css("--up"), downColor: css("--down"), wickUpColor: css("--up"), wickDownColor: css("--down"), borderVisible: false,
      priceFormat: { type: "price", precision: prec, minMove: 1 / 10 ** prec },
    });
    candles.setData(c.date.map((t, i) => ({ time: t, open: c.open[i], high: c.high[i], low: c.low[i], close: c.close[i] })));
    for (const [k, color] of [["ema20", "#60a5fa"], ["ema50", "#f59e0b"], ["ema200", "#a855f7"]]) {
      const s = chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(c.date.map((t, i) => ({ time: t, value: c[k][i] })).filter((p) => p.value != null));
    }
    if (a.risk) {
      candles.createPriceLine({ price: a.risk.stop, color: css("--down"), lineStyle: 2, lineWidth: 1, title: "stop" });
      candles.createPriceLine({ price: a.risk.target, color: css("--up"), lineStyle: 2, lineWidth: 1, title: "target" });
    }
    if (!isFx() && c.volume.some((v) => v > 0)) {
      const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      vol.setData(c.date.map((t, i) => ({ time: t, value: c.volume[i], color: (c.close[i] >= c.open[i] ? css("--up") : css("--down")) + "55" })));
      candles.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.22 } });
    }
    const n = c.date.length;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - bars), to: n + 2 });
    state.chart = chart;
  }

  // ------------------------------------------------------------ watchlist changes
  function repo() {
    const saved = store.get("repo", "");
    if (saved) return saved;
    const m = location.hostname.match(/^([^.]+)\.github\.io$/);
    const seg = location.pathname.split("/").filter(Boolean)[0];
    return m && seg ? `${m[1]}/${seg}` : "";
  }

  function normalise(raw) {
    const s = raw.trim().toUpperCase().replace("/", "").replace("=X", "");
    if (isFx()) return /^[A-Z]{6}$/.test(s) ? s : null;
    return /^[A-Z0-9.\-^]{1,12}$/.test(s) ? s : null;
  }

  const undoBtn = (symbol, section) => ` <button class="linkbtn" data-undo="${esc(symbol)}" data-section="${section}">Undo</button>`;

  // Take back a change the page is still waiting on (e.g. an ✕ clicked by mistake).
  function undoChange(symbol, section) {
    const p = state.pending.find((x) => x.symbol === symbol && x.section === section);
    if (!p) return false;
    state.pending = state.pending.filter((x) => x !== p);
    store.set("pending", state.pending);
    renderRows();
    if (p.dispatched) {
      // the workflow already started on GitHub, so start the opposite change too
      changeWatchlist(p.action === "add" ? "remove" : "add", symbol, section);
    } else {
      const r = repo();
      const wfUrl = r ? `https://github.com/${r}/actions/workflows/update-data.yml` : "";
      showPending(`${p.action === "remove" ? "Restored" : "Cancelled adding"} <b>${esc(symbol)}</b>. Nothing was changed on GitHub.` +
        (r ? ` If you already ran <a href="${wfUrl}" target="_blank" rel="noopener">the Update data workflow</a> for it, run it once more with action <b>${p.action === "remove" ? "add" : "remove"}</b>.` : ""));
    }
    return true;
  }

  async function changeWatchlist(action, symbol, section = state.tab) {
    const r = repo(); const token = store.get("token", "");
    state.pending = state.pending.filter((p) => !(p.symbol === symbol && p.section === section));
    const entry = { action, section, symbol, at: Date.now() };
    state.pending.push(entry);
    store.set("pending", state.pending);
    if (state.open === symbol) { state.open = null; closeDetail(); }
    renderRows();

    if (!r) { showPending(`Set your repository in ⚙ Settings so changes can be saved.`); return; }
    const wfUrl = `https://github.com/${r}/actions/workflows/update-data.yml`;
    if (!token) {
      showPending(`To ${action} <b>${esc(symbol)}</b>, open <a href="${wfUrl}" target="_blank" rel="noopener">the Update data workflow</a>, click <b>Run workflow</b>, and choose action <b>${action}</b>, section <b>${section}</b>, symbols <b>${esc(symbol)}</b>. Or save a token in ⚙ Settings to do this with one click.` + undoBtn(symbol, section));
      return;
    }
    showPending(`Saving: ${action} ${esc(symbol)}…`);
    try {
      const res = await fetch(`https://api.github.com/repos/${r}/actions/workflows/update-data.yml/dispatches`, {
        method: "POST",
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
        body: JSON.stringify({ ref: "main", inputs: { action, section, symbols: symbol } }),
      });
      if (res.status !== 204) throw new Error(`GitHub answered ${res.status}`);
      entry.dispatched = true; store.set("pending", state.pending);
      showPending(`${action === "add" ? "Adding" : "Removing"} <b>${esc(symbol)}</b>. The page updates after the workflow finishes, in about 2–3 minutes (<a href="${wfUrl}" target="_blank" rel="noopener">watch it</a>).` + undoBtn(symbol, section));
      setTimeout(load, 180e3);
    } catch (e) {
      showPending(`Couldn't start the workflow (${esc(e.message)}). Check the token in ⚙ Settings, or <a href="${wfUrl}" target="_blank" rel="noopener">run it on GitHub</a>.`);
    }
  }

  function showPending(html) { const el = $("#pending"); el.innerHTML = html; el.hidden = !html; }

  // ------------------------------------------------------------ CSV
  function exportCsv() {
    const head = ["symbol", "name", "price", "change_pct", "score", "verdict", "signals", "stop", "target", "rr"];
    const lines = [head.join(",")].concat(items().filter((a) => !a.error).map((a) => [
      a.symbol, a.name || "", a.price, a.change_pct, a.score, a.verdict, (a.signals || []).map((s) => s.type).join(" "), a.risk?.stop, a.risk?.target, a.risk?.rr,
    ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")));
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `${state.tab}-${new Date().toISOString().slice(0, 10)}.csv` });
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ------------------------------------------------------------ wiring
  function render() { renderHeader(); renderMarket(); renderToday(); renderRows(); }

  document.addEventListener("click", (e) => {
    const t = e.target;
    const tab = t.closest(".tabs button");
    if (tab) { state.tab = tab.dataset.tab; store.set("tab", state.tab); state.open = null; closeDetail(); render(); return; }
    const undo = t.closest("[data-undo]");
    if (undo) { undoChange(undo.dataset.undo, undo.dataset.section); return; }
    const rm = t.closest("[data-remove]");
    if (rm) { e.stopPropagation(); changeWatchlist("remove", rm.dataset.remove); return; }
    const jump = t.closest("[data-jump]");
    if (jump) {
      state.tab = jump.dataset.section; store.set("tab", state.tab); state.filter = ""; $("#search").value = "";
      render(); openDetail(jump.dataset.jump, false);
      document.querySelector(`tr.row[data-sym="${CSS.escape(jump.dataset.jump)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const th = t.closest("th[data-sort]");
    if (th) {
      const k = th.dataset.sort;
      state.sort = state.sort.key === k ? { key: k, dir: -state.sort.dir } : { key: k, dir: k === "symbol" || k === "verdict" ? 1 : -1 };
      store.set("sort", state.sort); renderRows(); return;
    }
    const row = t.closest("tr.row");
    if (row && !t.closest("a,button")) openDetail(row.dataset.sym);
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea")) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
    else if (e.key === "Escape") { state.open = null; closeDetail(); }
    else if (e.key === "r" || e.key === "R") load();
    else if (e.key === "Enter" && e.target.matches("tr.row")) openDetail(e.target.dataset.sym);
  });

  $("#search").addEventListener("input", (e) => { state.filter = e.target.value; renderRows(); });
  $("#addForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const sym = normalise($("#addInput").value);
    if (!sym) { showPending(isFx() ? "Enter a 6-letter currency pair, like EURGBP." : "Enter a ticker symbol, like TSLA."); return; }
    $("#addInput").value = "";
    if (state.pending.some((p) => p.symbol === sym && p.section === state.tab && p.action === "remove")) { undoChange(sym, state.tab); return; }
    if (state.data?.[state.tab]?.[sym]) { showPending(`${esc(sym)} is already on your list.`); return; }
    changeWatchlist("add", sym);
  });
  $("#csvBtn").addEventListener("click", exportCsv);
  $("#settingsBtn").addEventListener("click", () => {
    $("#repoInput").value = repo(); $("#tokenInput").value = store.get("token", ""); $("#settings").showModal();
  });
  $("#settings").addEventListener("close", () => {
    if ($("#settings").returnValue !== "save") return;
    store.set("repo", $("#repoInput").value.trim()); store.set("token", $("#tokenInput").value.trim());
    showPending("Settings saved.");
  });

  load();
})();
