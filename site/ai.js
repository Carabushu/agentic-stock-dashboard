/* AI layer: shows the daily agent reports (data/ai_report.json) and the chat with the Lead Analyst. */
(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Tiny, safe markdown: escape first, then bold/italic/code, lists and paragraphs.
  function md(text) {
    const inline = (s) => esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    const out = []; let list = null;
    for (const raw of String(text ?? "").split(/\n/)) {
      const line = raw.trimEnd();
      const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (li) { if (!list) { list = []; } list.push(`<li>${inline(li[1])}</li>`); continue; }
      if (list) { out.push(`<ul>${list.join("")}</ul>`); list = null; }
      const h = line.match(/^#{1,4}\s+(.*)$/);
      if (h) out.push(`<p><b>${inline(h[1])}</b></p>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    if (list) out.push(`<ul>${list.join("")}</ul>`);
    return out.join("");
  }

  const state = { report: null, chatUrl: "", sending: false };

  async function getJSON(path) {
    const r = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  // ------------------------------------------------------------ report
  const okOut = (a) => a && a.output ? a.output : null;
  const TONE = { positive: "up", negative: "down", mixed: "warn", neutral: "muted", bullish: "up", bearish: "down" };
  const STANCE = { "buy candidate": "up", "hold / watch": "warn", avoid: "down" };
  const when = (iso) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";

  function status(a) {
    if (!a) return `<span class="muted small">not run yet</span>`;
    if (a.status === "ok") return `<span class="small muted">${esc(when(a.generated_at))}</span>`;
    return `<span class="small warn" title="${esc(a.error || "")}">⚠ ${a.stale ? "today's run failed, showing " + esc(when(a.generated_at)) : "failed: " + esc(a.error || "")}</span>`;
  }

  const bullets = (title, items) => items && items.length ? `<div class="ai-sub">${esc(title)}</div><ul class="ai-list">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "";

  function leadCard(a) {
    const o = okOut(a);
    if (!o) return `<article class="card ai-card wide"><h3>Lead analyst · daily report ${status(a)}</h3><p class="muted small">No report yet.</p></article>`;
    const stocks = (o.stocks || []).map((s) => `<details class="ai-item"><summary><b>${esc(s.symbol)}</b> <span class="verdict ${STANCE[s.stance] || "muted"}">${esc(s.stance)}</span></summary>
      <p><span class="ai-sub inline">Score explained</span> ${esc(s.score_explained)}</p><p><span class="ai-sub inline">Take</span> ${esc(s.take)}</p></details>`).join("");
    const fx = (o.forex || []).map((f) => `<details class="ai-item"><summary><b>${esc(f.pair)}</b> <span class="small muted">${esc(f.stance)}</span></summary><p>${esc(f.take)}</p></details>`).join("");
    return `<article class="card ai-card wide lead">
      <h3>Lead analyst · daily report ${status(a)}</h3>
      <p class="ai-headline">${esc(o.headline)}</p>
      <p>${esc(o.summary)}</p>
      ${o.market_view ? `<p><span class="ai-sub inline">Market</span> ${esc(o.market_view)}</p>` : ""}
      <div class="ai-cols">
        <div>${bullets("Top ideas", o.top_ideas)}</div>
        <div>${bullets("Risks", o.risks)}</div>
        <div>${bullets("Watch next", o.watch_next)}</div>
      </div>
      ${stocks ? `<div class="ai-sub">Stocks</div>${stocks}` : ""}
      ${fx ? `<div class="ai-sub">Forex</div>${fx}` : ""}
    </article>`;
  }

  function newsCard(a) {
    const o = okOut(a);
    const body = o ? `<p>${esc(o.overview)}</p>${(o.stocks || []).map((s) => `<details class="ai-item"><summary><b>${esc(s.symbol)}</b> <span class="${TONE[s.sentiment] || ""} small">${esc(s.sentiment)}</span> <span class="small muted">${esc(s.move)}</span></summary>
        <p>${esc(s.why)}</p>${(s.key_headlines || []).length ? `<ul class="ai-list small muted">${s.key_headlines.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}
        <div class="small muted">Confidence: ${esc(s.confidence)}</div></details>`).join("")}` : `<p class="muted small">No report yet.</p>`;
    return `<article class="card ai-card"><h3>News analyst ${status(a)}</h3>${body}</article>`;
  }

  function macroCard(a) {
    const o = okOut(a);
    const body = o ? `<p class="ai-headline small-h">${esc(o.regime)}</p><p>${esc(o.summary)}</p>
      ${(o.forex || []).map((f) => `<details class="ai-item"><summary><b>${esc(f.pair)}</b> <span class="${TONE[f.bias] || ""} small">${esc(f.bias)}</span>${f.agrees_with_technicals === false ? ` <span class="small warn">differs from chart</span>` : ""}</summary><p>${esc(f.macro_view)}</p></details>`).join("")}
      ${(o.indicators || []).length ? `<details class="ai-item"><summary>Indicators</summary><ul class="ai-list">${o.indicators.map((i) => `<li><b>${esc(i.name)}</b> <span class="${TONE[i.tone] || ""}">${esc(i.reading)}</span> — ${esc(i.meaning)}</li>`).join("")}</ul></details>` : ""}
      ${bullets("Risks", o.risks)}` : `<p class="muted small">No report yet.</p>`;
    return `<article class="card ai-card"><h3>Macro analyst ${status(a)}</h3>${body}</article>`;
  }

  function renderReport() {
    const r = state.report;
    if (!r) {
      $("#aiBody").innerHTML = `<div class="muted small">No AI report yet. The AI analysts run when you start the <b>Update data</b> workflow on GitHub with “Run the AI analysts now” ticked, or every weekday once <code>daily_ai</code> is turned on in <code>config/agents.json</code>.</div>`;
      return;
    }
    const u = r.usage || {};
    $("#aiMeta").textContent = [r.generated_at ? "Written " + when(r.generated_at) : "", r.model, u.estimated_cost_usd != null ? `run cost ≈ $${u.estimated_cost_usd.toFixed(2)}` : ""].filter(Boolean).join(" · ");
    const ag = r.agents || {};
    $("#aiBody").innerHTML = leadCard(ag.lead) + newsCard(ag.news) + macroCard(ag.macro);
  }

  // Add the AI view of one instrument to its detail panel.
  document.addEventListener("detail-open", (e) => {
    const { symbol, section, el } = e.detail || {};
    const ag = state.report?.agents || {};
    if (!el) return;
    const lead = okOut(ag.lead); const news = okOut(ag.news); const macro = okOut(ag.macro);
    const parts = [];
    if (section === "stocks") {
      const l = lead?.stocks?.find((s) => s.symbol === symbol);
      const n = news?.stocks?.find((s) => s.symbol === symbol);
      if (l) parts.push(`<p><span class="verdict ${STANCE[l.stance] || "muted"}">${esc(l.stance)}</span></p><p><span class="ai-sub inline">Score explained</span> ${esc(l.score_explained)}</p><p><span class="ai-sub inline">Lead</span> ${esc(l.take)}</p>`);
      if (n) parts.push(`<p><span class="ai-sub inline">News</span> ${esc(n.why)}</p>`);
    } else {
      const l = lead?.forex?.find((f) => f.pair === symbol);
      const m = macro?.forex?.find((f) => f.pair === symbol);
      if (l) parts.push(`<p><span class="ai-sub inline">Lead</span> ${esc(l.take)}</p>`);
      if (m) parts.push(`<p><span class="ai-sub inline">Macro (${esc(m.bias)})</span> ${esc(m.macro_view)}</p>`);
    }
    const card = document.createElement("div");
    card.className = "card wide ai-card";
    card.innerHTML = `<h3>AI analysts</h3>${parts.join("") || `<p class="muted small">No AI comment for ${esc(symbol)} yet.</p>`}
      <button class="ghost" data-ask="${esc(symbol)}">💬 Ask about ${esc(symbol)}</button>`;
    el.insertBefore(card, el.children[2] || null);
  });

  // ------------------------------------------------------------ chat
  const chatKey = () => store.get("chatKey", "");
  const chatUrl = () => store.get("chatUrl", "") || state.chatUrl;
  let history = store.get("chatHistory", []);

  function bubble(role, html, cls = "") {
    const d = document.createElement("div");
    d.className = `msg ${role} ${cls}`;
    d.innerHTML = html;
    $("#chatLog").append(d);
    $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
    return d;
  }

  function renderChat() {
    $("#chatLog").innerHTML = "";
    if (!history.length) {
      bubble("assistant", `<p>Hi! Ask me about any stock or currency on your list, today's report, or the economy. For example:</p>
        <div class="chips">${["Why did NVDA move today?", "Explain AAPL's score", "What does the macro data mean for EURRON?", "What are today's best setups?"].map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>`, "intro");
    }
    for (const m of history) bubble(m.role, m.role === "user" ? `<p>${esc(m.content)}</p>` : md(m.content) + (m.consulted?.length ? `<div class="small muted">Consulted: ${m.consulted.map((c) => c + " analyst").join(", ")}</div>` : ""));
    setupHint();
  }

  function setupHint() {
    const missing = !chatUrl() ? "the chat server isn't set up yet (see the README, step “Chat”)" : !chatKey() ? "enter your chat password in ⚙ Settings" : "";
    $("#chatSend").disabled = !!missing || state.sending;
    $("#chatLog").querySelector(".setup")?.remove();
    if (missing) bubble("assistant", `<p>To chat, ${esc(missing)}.</p>`, "setup");
  }

  function openChat(prefill) {
    $("#chat").hidden = false; $("#chatFab").hidden = true;
    renderChat();
    if (prefill) $("#chatInput").value = prefill;
    $("#chatInput").focus();
  }
  function closeChat() { $("#chat").hidden = true; $("#chatFab").hidden = false; }

  async function send(question) {
    question = question.trim();
    if (!question || state.sending) return;
    if (!chatUrl() || !chatKey()) { setupHint(); return; }
    $("#chatLog").querySelector(".intro")?.remove();
    history.push({ role: "user", content: question });
    bubble("user", `<p>${esc(question)}</p>`);
    $("#chatInput").value = "";
    state.sending = true; setupHint();
    const wait = bubble("assistant", `<p class="muted">Thinking… (the lead analyst may consult the others, this can take up to a minute)</p>`, "wait");
    try {
      const res = await fetch(chatUrl().replace(/\/$/, "") + "/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Chat-Key": chatKey() },
        body: JSON.stringify({ messages: history.slice(-12).map(({ role, content }) => ({ role, content })) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `server answered ${res.status}`);
      history.push({ role: "assistant", content: body.answer, consulted: body.consulted });
      wait.remove();
      bubble("assistant", md(body.answer) + (body.consulted?.length ? `<div class="small muted">Consulted: ${body.consulted.map((c) => c + " analyst").join(", ")}</div>` : ""));
    } catch (e) {
      history.pop();
      wait.remove();
      bubble("assistant", `<p class="down">Sorry, that didn't work: ${esc(e.message)}</p>`);
      $("#chatInput").value = question;
    } finally {
      store.set("chatHistory", history.slice(-30));
      state.sending = false; setupHint();
    }
  }

  $("#chatFab").addEventListener("click", () => openChat());
  $("#chatOpen2").addEventListener("click", () => openChat());
  $("#chatClose").addEventListener("click", closeChat);
  $("#chatClear").addEventListener("click", () => { history = []; store.set("chatHistory", history); renderChat(); });
  $("#chatForm").addEventListener("submit", (e) => { e.preventDefault(); send($("#chatInput").value); });
  $("#chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send($("#chatInput").value); }
    if (e.key === "Escape") closeChat();
  });
  document.addEventListener("click", (e) => {
    const q = e.target.closest("[data-q]");
    if (q) { send(q.dataset.q); return; }
    const ask = e.target.closest("[data-ask]");
    if (ask) { e.stopPropagation(); openChat(`What's your view on ${ask.dataset.ask} today?`); }
  });

  // settings: chat password + server address (the dialog itself is handled in app.js)
  $("#settingsBtn").addEventListener("click", () => { $("#chatKeyInput").value = chatKey(); $("#chatUrlInput").value = chatUrl(); });
  $("#settings").addEventListener("close", () => {
    if ($("#settings").returnValue !== "save") return;
    store.set("chatKey", $("#chatKeyInput").value.trim());
    const url = $("#chatUrlInput").value.trim();
    store.set("chatUrl", url && url !== state.chatUrl ? url : "");
    if (!$("#chat").hidden) setupHint();
  });

  // ------------------------------------------------------------ load
  async function load() {
    const [report, chat] = await Promise.all([getJSON("data/ai_report.json").catch(() => null), getJSON("data/chat.json").catch(() => null)]);
    state.report = report; state.chatUrl = chat?.url || "";
    renderReport();
  }
  window.addEventListener("keydown", (e) => { if ((e.key === "r" || e.key === "R") && !e.target.matches("input, textarea")) load(); });
  load();
})();
