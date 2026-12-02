"""Run the daily AI team: python -m agents.run

Reads data/analysis.json and data/macro.json (made by the pipeline), fetches
headlines, runs the news and macro analysts, then the lead analyst, and writes:

  data/news.json           headlines per stock
  data/agent_context.json  compact data the chat backend reads
  data/ai_report.json      the three agent reports shown on the dashboard

If one agent fails, the others still run and its previous report is kept
(marked as stale), so the page never goes blank.
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone

from . import analysts, llm
from .context import build_context
from .news import fetch_news
from .settings import DATA, SETTINGS

log = logging.getLogger("agents")


def _read(name: str, default=None):
    p = DATA / name
    return json.loads(p.read_text()) if p.exists() else default


def _write(name: str, payload) -> None:
    p = DATA / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    tmp.replace(p)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def run_agent(name: str, fn, previous: dict) -> dict:
    log.info("running %s analyst", name)
    try:
        return {"status": "ok", "generated_at": _now(), "output": fn()}
    except Exception as e:  # keep yesterday's report if today's fails
        log.error("%s analyst failed: %s", name, e)
        old = (previous.get("agents") or {}).get(name) or {}
        return {"status": "error", "error": str(e), "generated_at": old.get("generated_at"),
                "output": old.get("output"), "stale": bool(old.get("output"))}


def main(fetch=fetch_news) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    analysis = _read("analysis.json")
    if not analysis:
        log.error("data/analysis.json missing: run the pipeline first")
        return 1
    macro = _read("macro.json", {})
    previous = _read("ai_report.json", {})

    stocks = [s for s, a in (analysis.get("stocks") or {}).items() if not a.get("error")]
    news = fetch(stocks, per_symbol=SETTINGS.news_per_stock)
    _write("news.json", {"generated_at": _now(), "items": news})

    context = build_context(analysis, macro, news)
    _write("agent_context.json", context)

    reports = {
        "news": run_agent("news", lambda: analysts.news_analyst(context), previous),
        "macro": run_agent("macro", lambda: analysts.macro_analyst(context), previous),
    }
    fresh = lambda k: reports[k]["output"] if reports[k]["status"] == "ok" else None  # noqa: E731
    reports["lead"] = run_agent("lead", lambda: analysts.lead_analyst(context, fresh("news"), fresh("macro")), previous)

    report = {
        "generated_at": _now(),
        "data_as_of": context["data_as_of"],
        "model": SETTINGS.model,
        "language": SETTINGS.language,
        "agents": reports,
        "usage": llm.USAGE.as_dict(),
    }
    _write("ai_report.json", report)
    ok = [k for k, r in reports.items() if r["status"] == "ok"]
    log.info("agents ok: %s; usage: %s", ok, report["usage"])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
