// Chat backend for the Agentic Stock Dashboard (Cloudflare Worker).
//
// The dashboard is a static page, so it can't hold the Anthropic API key.
// This small worker holds it as a secret, checks the chat password, and lets
// the Lead Analyst answer questions. The lead can consult the News Analyst and
// the Macro Analyst (each a separate Claude call with its own data) and look up
// any instrument's numbers.
import Anthropic from "@anthropic-ai/sdk";

const MAX_TOOL_ROUNDS = 5;
const MAX_HISTORY = 12;
const MAX_CHARS = 4000;
const DATA_TTL_MS = 10 * 60 * 1000;

let cache = { at: 0, context: null, report: null };

async function loadData(env) {
  if (cache.context && Date.now() - cache.at < DATA_TTL_MS) return cache;
  const base = env.DATA_URL.replace(/\/?$/, "/");
  const get = async (name) => {
    const r = await fetch(base + name + "?t=" + Date.now(), { cf: { cacheTtl: 300 } });
    if (!r.ok) throw new Error(`could not load ${name} (HTTP ${r.status})`);
    return r.json();
  };
  const [context, report] = await Promise.all([get("agent_context.json"), get("ai_report.json").catch(() => null)]);
  cache = { at: Date.now(), context, report };
  return cache;
}

const json = (s) => JSON.stringify(s);
const out = (r) => r?.status !== "error" || r?.output ? r?.output : null;

function overview(ctx) {
  const row = (b) => b.error ? `${b.symbol}: data error` :
    `${b.symbol}${b.name ? " (" + b.name + ")" : ""}: price ${b.price}, 1d ${b.change_1d_pct}%, score ${b.score} ${b.verdict}` +
    (b.signals?.length ? `, signals ${b.signals.join("/")}` : "");
  return [
    "Stocks: " + Object.values(ctx.stocks || {}).map(row).join("; "),
    "Forex: " + Object.values(ctx.forex || {}).map(row).join("; "),
    "Market: " + json(ctx.market),
  ].join("\n");
}

function leadSystem(ctx, report) {
  const lead = out(report?.agents?.lead);
  return [
    "You are the Lead Analyst of a small investment research team, chatting with the owner of a personal stock and forex dashboard.",
    "Answer their questions clearly and briefly, in the language they write in, for a non-specialist.",
    "You have today's data and today's written report below. When a question needs detail you don't have here, use your tools:",
    "- get_instrument: the full numbers for one ticker or currency pair (score breakdown, indicators, fundamentals, risk plan).",
    "- consult_news_analyst: ask the News Analyst about headlines and why stocks moved.",
    "- consult_macro_analyst: ask the Macro Analyst about the economy, interest rates, inflation and currencies.",
    "Only consult an analyst when it adds something; say briefly whom you consulted. Never invent numbers or news.",
    "If asked about a ticker that isn't on the watchlist, say it isn't tracked and that they can add it on the dashboard.",
    "This is research, not financial advice; mention that only when the user asks for a direct buy/sell decision.",
    "",
    `Data as of: ${ctx.data_as_of}`,
    `How the scores work: ${ctx.scoring_rules}`,
    overview(ctx),
    "",
    "Today's Lead Analyst report:",
    lead ? json(lead) : "(not available)",
  ].join("\n");
}

const TOOLS = [
  {
    name: "get_instrument",
    description: "Get the full analysis numbers for one stock ticker or forex pair on the watchlist (e.g. AAPL, EURUSD).",
    input_schema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false },
    strict: true,
  },
  {
    name: "consult_news_analyst",
    description: "Ask the News Analyst a question about recent headlines and why stocks moved. Optionally limit to some tickers.",
    input_schema: {
      type: "object",
      properties: { question: { type: "string" }, symbols: { type: "array", items: { type: "string" } } },
      required: ["question", "symbols"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "consult_macro_analyst",
    description: "Ask the Macro Analyst a question about US macro data (inflation, rates, jobs, yield curve, credit) and currency pairs.",
    input_schema: { type: "object", properties: { question: { type: "string" } }, required: ["question"], additionalProperties: false },
    strict: true,
  },
];

function modelExtras(model) {
  // Server-side fallback if a safety filter declines; not offered on Haiku.
  return model.startsWith("claude-haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}

async function askAnalyst(client, env, usage, system, question) {
  const resp = await client.beta.messages.create({
    model: env.MODEL, max_tokens: 8000,
    system, messages: [{ role: "user", content: question }],
    output_config: { effort: env.EFFORT || "low" },
    ...modelExtras(env.MODEL),
  });
  addUsage(usage, resp.usage);
  if (resp.stop_reason === "refusal") return "The analyst declined to answer this.";
  return resp.content.filter((b) => b.type === "text").map((b) => b.text).join("\n") || "(no answer)";
}

function addUsage(u, x) {
  if (!x) return;
  u.input_tokens += x.input_tokens || 0;
  u.output_tokens += x.output_tokens || 0;
  u.cache_read_tokens += x.cache_read_input_tokens || 0;
  u.cache_write_tokens += x.cache_creation_input_tokens || 0;
}

async function runTool(name, input, { client, env, ctx, report, usage }) {
  const find = (sym) => {
    const s = String(sym || "").toUpperCase().replace(/[^A-Z0-9.^-]/g, "");
    return ctx.stocks?.[s] || ctx.forex?.[s] || null;
  };
  if (name === "get_instrument") {
    const b = find(input.symbol);
    return b ? json(b) : `${input.symbol} is not on the watchlist. Tracked: ${[...Object.keys(ctx.stocks || {}), ...Object.keys(ctx.forex || {})].join(", ")}`;
  }
  if (name === "consult_news_analyst") {
    const syms = (input.symbols || []).map((s) => String(s).toUpperCase()).filter((s) => ctx.stocks?.[s]);
    const pick = syms.length ? syms : Object.keys(ctx.stocks || {});
    const news = Object.fromEntries(pick.map((s) => [s, ctx.news?.[s] || []]));
    const moves = Object.fromEntries(pick.map((s) => [s, { name: ctx.stocks[s]?.name, change_1d_pct: ctx.stocks[s]?.change_1d_pct, change_20d_pct: ctx.stocks[s]?.change_20d_pct }]));
    const system = [
      "You are the News Analyst on a small investment research team. Answer the Lead Analyst's question using only the headlines and price moves below.",
      "Be concise and concrete; quote headline titles when useful; if the headlines don't answer it, say so. Never invent news.",
      `Data as of ${ctx.data_as_of}.`,
      "Your daily report: " + json(out(report?.agents?.news) || "(not available)"),
      "Price moves: " + json(moves),
      "Headlines: " + json(news),
    ].join("\n");
    return askAnalyst(client, env, usage, system, input.question);
  }
  if (name === "consult_macro_analyst") {
    const fx = Object.fromEntries(Object.entries(ctx.forex || {}).map(([k, b]) => [k, { price: b.price, change_20d_pct: b.change_20d_pct, score: b.score, verdict: b.verdict }]));
    const system = [
      "You are the Macro Analyst on a small investment research team. Answer the Lead Analyst's question using the US macro data (FRED) and forex data below.",
      "Be concise; explain what the numbers mean. The data is US-only: say when an answer also depends on other economies. Never invent data.",
      `Data as of ${ctx.data_as_of}.`,
      "Your daily report: " + json(out(report?.agents?.macro) || "(not available)"),
      "Macro series: " + json(ctx.macro),
      "Market: " + json(ctx.market),
      "Forex: " + json(fx),
    ].join("\n");
    return askAnalyst(client, env, usage, system, input.question);
  }
  return `Unknown tool ${name}`;
}

export async function answer(env, history, deps = {}) {
  const client = deps.client || new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2 });
  const { context: ctx, report } = deps.data || (await loadData(env));
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  const consulted = new Set();
  const system = [{ type: "text", text: leadSystem(ctx, report), cache_control: { type: "ephemeral" } }];
  const messages = history.map((m) => ({ role: m.role, content: m.content }));

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const last = round === MAX_TOOL_ROUNDS;
    const resp = await client.beta.messages.create({
      model: env.MODEL, max_tokens: 8000, system, messages,
      tools: TOOLS, tool_choice: last ? { type: "none" } : { type: "auto" },
      output_config: { effort: env.EFFORT || "low" },
      cache_control: { type: "ephemeral" },
      ...modelExtras(env.MODEL),
    });
    addUsage(usage, resp.usage);
    if (resp.stop_reason === "refusal") return { answer: "I can't help with that one. Try asking it another way.", consulted: [...consulted], usage };
    if (resp.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: resp.content }); continue; }
    const calls = resp.content.filter((b) => b.type === "tool_use");
    if (resp.stop_reason !== "tool_use" || !calls.length) {
      const text = resp.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      return { answer: text || "(no answer)", consulted: [...consulted], usage };
    }
    messages.push({ role: "assistant", content: resp.content });
    const results = await Promise.all(calls.map(async (c) => {
      if (c.name.startsWith("consult_")) consulted.add(c.name === "consult_news_analyst" ? "news" : "macro");
      try {
        return { type: "tool_result", tool_use_id: c.id, content: String(await runTool(c.name, c.input || {}, { client, env, ctx, report, usage })) };
      } catch (e) {
        return { type: "tool_result", tool_use_id: c.id, content: `Tool failed: ${e.message}`, is_error: true };
      }
    }));
    messages.push({ role: "user", content: results });
  }
  return { answer: "(no answer)", consulted: [...consulted], usage };
}

// ------------------------------------------------------------ HTTP
function cors(env, origin) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = origin && allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0] || "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Chat-Key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function cleanHistory(raw) {
  if (!Array.isArray(raw)) return null;
  const msgs = raw.slice(-MAX_HISTORY)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return null;
  return msgs;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = { ...cors(env, origin), "Content-Type": "application/json" };
    const reply = (status, body) => new Response(json(body), { status, headers });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return reply(200, { ok: true, service: "agentic-stock-dashboard chat" });
    if (request.method !== "POST" || url.pathname !== "/chat") return reply(404, { error: "Not found" });

    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (allowed.length && origin && !allowed.includes(origin)) return reply(403, { error: "This site may not use the chat." });
    if (!env.CHAT_PASSWORD || !safeEqual(request.headers.get("X-Chat-Key"), env.CHAT_PASSWORD)) return reply(401, { error: "Wrong or missing chat password." });
    if (!env.ANTHROPIC_API_KEY) return reply(500, { error: "The chat server has no Anthropic API key." });

    let body;
    try { body = await request.json(); } catch { return reply(400, { error: "Invalid JSON." }); }
    const history = cleanHistory(body?.messages);
    if (!history) return reply(400, { error: "Send messages ending with a user question." });

    try {
      return reply(200, await answer(env, history));
    } catch (e) {
      const status = e?.status === 429 ? 429 : 502;
      return reply(status, { error: status === 429 ? "Too many requests to Claude right now. Try again in a minute." : `The analyst couldn't answer: ${e?.message || e}` });
    }
  },
};
