// Offline tests: a fake Claude client stands in for the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { answer, cleanHistory } from "../src/index.js";

const ctx = {
  data_as_of: "2026-12-02",
  scoring_rules: "rules",
  market: { vix: 19 },
  macro: { FEDFUNDS: { latest: 3.88 } },
  stocks: { NVDA: { symbol: "NVDA", name: "NVIDIA", price: 151.5, change_1d_pct: -3.3, score: 49, verdict: "NEUTRAL" } },
  forex: { EURUSD: { symbol: "EURUSD", price: 1.08, score: 33, verdict: "BEARISH" } },
  news: { NVDA: [{ title: "Chip stocks slide" }] },
};
const report = { agents: { lead: { status: "ok", output: { headline: "h" } }, news: { status: "ok", output: {} }, macro: { status: "ok", output: {} } } };
const env = { MODEL: "claude-opus-5-5", EFFORT: "low", CHAT_PASSWORD: "pw", ANTHROPIC_API_KEY: "k", ALLOWED_ORIGINS: "https://me.github.io", DATA_URL: "https://x/data/" };

function fakeClient(script) {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async (req) => { calls.push(req); return script(req, calls.length); } } },
  };
}
const usage = { input_tokens: 10, output_tokens: 5 };

test("lead consults the news analyst, then answers", async () => {
  const client = fakeClient((req, n) => {
    if (n === 1) return { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "t1", name: "consult_news_analyst", input: { question: "why NVDA down?", symbols: ["nvda"] } }] };
    if (n === 2) { // the news analyst's own call
      assert.match(req.system, /Chip stocks slide/);
      return { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Chip selloff." }] };
    }
    const last = req.messages.at(-1).content[0];
    assert.equal(last.type, "tool_result");
    assert.equal(last.content, "Chip selloff.");
    return { stop_reason: "end_turn", usage, content: [{ type: "text", text: "NVDA fell with chip stocks." }] };
  });
  const r = await answer(env, [{ role: "user", content: "De ce a scazut NVDA?" }], { client, data: { context: ctx, report } });
  assert.equal(r.answer, "NVDA fell with chip stocks.");
  assert.deepEqual(r.consulted, ["news"]);
  assert.equal(r.usage.input_tokens, 30);
  assert.equal(client.calls[0].fallbacks, "default");
  assert.match(client.calls[0].system[0].text, /NVDA \(NVIDIA\)/);
});

test("get_instrument returns data or a helpful miss", async () => {
  const client = fakeClient((req, n) => n === 1
    ? { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "a", name: "get_instrument", input: { symbol: "eurusd" } }, { type: "tool_use", id: "b", name: "get_instrument", input: { symbol: "TSLA" } }] }
    : { stop_reason: "end_turn", usage, content: [{ type: "text", text: "ok" }] });
  await answer(env, [{ role: "user", content: "q" }], { client, data: { context: ctx, report } });
  const results = client.calls[1].messages.at(-1).content;
  assert.match(results[0].content, /"BEARISH"/);
  assert.match(results[1].content, /not on the watchlist/);
});

test("history is cleaned and must end with a user message", () => {
  assert.equal(cleanHistory([{ role: "assistant", content: "hi" }]), null);
  assert.deepEqual(cleanHistory([{ role: "assistant", content: "hi" }, { role: "user", content: "q" }, { role: "system", content: "x" }]), [{ role: "user", content: "q" }]);
  assert.equal(cleanHistory([{ role: "user", content: "x".repeat(9000) }])[0].content.length, 4000);
});

test("HTTP: password and origin are enforced", async () => {
  const req = (headers, body = { messages: [{ role: "user", content: "q" }] }) =>
    new Request("https://w.dev/chat", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await worker.fetch(req({ Origin: "https://me.github.io" }), env)).status, 401);
  assert.equal((await worker.fetch(req({ Origin: "https://evil.example", "X-Chat-Key": "pw" }), env)).status, 403);
  const pre = await worker.fetch(new Request("https://w.dev/chat", { method: "OPTIONS", headers: { Origin: "https://me.github.io" } }), env);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://me.github.io");
  assert.equal((await worker.fetch(req({ Origin: "https://me.github.io", "X-Chat-Key": "pw" }, { messages: [] }), env)).status, 400);
});
