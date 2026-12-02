"""Offline tests for the AI agents: a fake Claude client stands in for the API."""
import json
from types import SimpleNamespace

import pytest

from agents import llm, run
from agents.context import build_context, macro_brief
from agents.news import fetch_news, normalise

ANALYSIS = {
    "generated_at": "2026-12-02T21:40:00+00:00",
    "market": {"spy_price": 600, "spy_above_200": True, "vix": 18, "adjustment": 0, "notes": [{"tone": "+", "text": "calm"}]},
    "stocks": {
        "AAPL": {"symbol": "AAPL", "name": "Apple", "price": 200.0, "change_pct": 1.2, "score": 70, "verdict": "STRONG",
                 "technical": {"score": 75, "parts": {"trend": {"points": 35, "max": 35}}},
                 "fundamental": {"score": 63, "parts": {"growth": {"points": 20, "max": 30}}},
                 "signals": [{"type": "BREAKOUT", "text": "x"}], "reasons": [{"tone": "+", "text": "Above the 200-day"}],
                 "indicators": {"price": 200, "ema50": 190, "ema200": 180, "rsi": 61.234, "roc_20": 4.0},
                 "fundamentals": {"pe": 30.1}, "chart": {"date": ["2026-12-01"]}},
        "BAD": {"symbol": "BAD", "error": "no data"},
    },
    "forex": {"EURUSD": {"symbol": "EURUSD", "price": 1.08, "change_pct": -0.4, "score": 33, "verdict": "BEARISH",
                         "technical": {"score": 33, "parts": {}}, "indicators": {}, "reasons": []}},
}
MACRO = {
    "CPIAUCSL": {"label": "CPI", "observations": [{"date": "2025-10-01", "value": 100.0}, {"date": "2026-07-01", "value": 102.0}, {"date": "2026-10-01", "value": 103.0}]},
    "FEDFUNDS": {"label": "Fed funds", "error": "timeout"},
}


def test_context_is_compact_and_skips_charts():
    ctx = build_context(ANALYSIS, MACRO, {"AAPL": []})
    a = ctx["stocks"]["AAPL"]
    assert "chart" not in json.dumps(ctx)
    assert a["technical_parts"] == {"trend": "35/35"}
    assert a["indicators"]["vs_ema200_pct"] == 11.1
    assert a["signals"] == ["BREAKOUT"]
    assert ctx["stocks"]["BAD"] == {"symbol": "BAD", "error": "no data"}


def test_macro_brief_computes_inflation():
    m = macro_brief(MACRO)
    assert m["CPIAUCSL"]["inflation_yoy_pct"] == 3.0
    assert m["CPIAUCSL"]["3m_ago"] == 102.0
    assert m["FEDFUNDS"]["error"] == "timeout"


def test_news_normalises_both_yfinance_shapes():
    new = {"content": {"title": " T1 ", "pubDate": "2026-12-01T10:00:00Z", "summary": "s", "provider": {"displayName": "Reuters"},
                       "canonicalUrl": {"url": "https://r.com/a"}}}
    old = {"title": "T2", "providerPublishTime": 1764583200, "publisher": "AP", "link": "https://ap.org/b"}
    assert normalise(new)["publisher"] == "Reuters" and normalise(new)["title"] == "T1"
    assert normalise(old)["url"] == "https://ap.org/b"
    assert normalise({"content": {}}) is None


def test_fetch_news_survives_a_failing_ticker():
    def getter(sym):
        if sym == "X":
            raise RuntimeError("boom")
        return [{"title": "fresh", "providerPublishTime": 4102444800}, {"title": "fresh", "providerPublishTime": 4102444800},
                {"title": "ancient", "providerPublishTime": 1000}]
    out = fetch_news(["X", "AAPL"], getter=getter)
    assert out["X"] == []
    assert [n["title"] for n in out["AAPL"]] == ["fresh"]


class FakeClient:
    """Answers each agent with a minimal valid object for its schema."""

    def __init__(self, fail_on=None):
        self.requests = []
        self.fail_on = fail_on
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self.create))

    def create(self, **req):
        self.requests.append(req)
        system = req["system"]
        if self.fail_on and self.fail_on in system:
            raise llm.AgentError("simulated failure")
        schema = req["output_config"]["format"]["schema"]
        body = {k: ([] if v.get("type") == "array" else "x") for k, v in schema["properties"].items()}
        if "regime" in body:
            body["indicators"] = []
        usage = SimpleNamespace(input_tokens=1000, output_tokens=500, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(model="claude-opus-5-5", stop_reason="end_turn", usage=usage,
                               content=[SimpleNamespace(type="text", text=json.dumps(body))])


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    (tmp_path / "analysis.json").write_text(json.dumps(ANALYSIS))
    (tmp_path / "macro.json").write_text(json.dumps(MACRO))
    monkeypatch.setattr(run, "DATA", tmp_path)
    monkeypatch.setattr(llm, "USAGE", llm.Usage())
    return tmp_path


def fake_news(symbols, per_symbol=8):
    return {s: [{"title": f"{s} headline"}] for s in symbols}


def test_run_writes_report_and_context(data_dir, monkeypatch):
    fake = FakeClient()
    monkeypatch.setattr(llm, "_client", fake)
    assert run.main(fetch=fake_news) == 0
    rep = json.loads((data_dir / "ai_report.json").read_text())
    assert {k: v["status"] for k, v in rep["agents"].items()} == {"news": "ok", "macro": "ok", "lead": "ok"}
    assert rep["usage"]["calls"] == 3
    assert rep["usage"]["estimated_cost_usd"] == pytest.approx(3 * (1000 * 4 + 500 * 20) / 1e6)
    # the lead analyst sees both other reports and the news is fed to the news analyst
    assert "News Analyst report:\n{" in fake.requests[2]["messages"][0]["content"]
    assert "AAPL headline" in fake.requests[0]["messages"][0]["content"]
    assert fake.requests[0]["fallbacks"] == "default"
    ctx = json.loads((data_dir / "agent_context.json").read_text())
    assert ctx["news"]["AAPL"][0]["title"] == "AAPL headline"


def test_failed_agent_keeps_previous_report(data_dir, monkeypatch):
    (data_dir / "ai_report.json").write_text(json.dumps(
        {"agents": {"macro": {"status": "ok", "generated_at": "yesterday", "output": {"regime": "old"}}}}))
    monkeypatch.setattr(llm, "_client", FakeClient(fail_on="Macro Analyst on a small"))
    assert run.main(fetch=fake_news) == 0
    rep = json.loads((data_dir / "ai_report.json").read_text())
    m = rep["agents"]["macro"]
    assert m["status"] == "error" and m["stale"] and m["output"] == {"regime": "old"}
    assert rep["agents"]["lead"]["status"] == "ok"


def test_missing_api_key_is_reported(data_dir, monkeypatch):
    monkeypatch.setattr(llm, "_client", None)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert run.main(fetch=fake_news) == 1
    rep = json.loads((data_dir / "ai_report.json").read_text())
    assert "ANTHROPIC_API_KEY" in rep["agents"]["lead"]["error"]
