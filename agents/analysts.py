"""The three daily agents: news analyst, macro analyst and the lead analyst.

Each agent is one Claude call with a clear role, the data it needs, and a JSON
schema for its answer. The lead analyst receives the other two answers.
"""
from __future__ import annotations

import json

from .llm import ask_json
from .settings import SETTINGS


def _obj(props: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or list(props), "additionalProperties": False}


STR = {"type": "string"}
STRS = {"type": "array", "items": STR}
TONE = {"type": "string", "enum": ["positive", "negative", "mixed", "neutral"]}


def _common_rules() -> str:
    return (
        f"Write every text field in {SETTINGS.language}, in plain language for a non-specialist investor. "
        "Be specific and concise. Use only the data provided; if the data doesn't explain something, say so instead of guessing. "
        "Never invent news, numbers or events. This is research, not financial advice."
    )


def _dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


# ---------------------------------------------------------------- news analyst
NEWS_SCHEMA = _obj({
    "overview": STR,
    "stocks": {"type": "array", "items": _obj({
        "symbol": STR,
        "move": STR,
        "why": STR,
        "sentiment": TONE,
        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
        "key_headlines": STRS,
    })},
})


def news_analyst(context: dict) -> dict:
    stocks = {s: {"price_moves": {k: b.get(k) for k in ("price", "change_1d_pct", "change_20d_pct", "change_60d_pct")},
                  "name": b.get("name"), "headlines": context["news"].get(s, [])}
              for s, b in context["stocks"].items() if not b.get("error")}
    system = (
        "You are the News Analyst on a small investment research team. Each day you explain why each stock on the "
        "watchlist moved, using the recent headlines provided. Link moves to concrete news (earnings, guidance, "
        "products, regulation, analyst actions, sector or market-wide moves). If no headline explains a move, say the "
        "move looks market- or sector-driven, or unexplained, and set confidence to low. "
        "In `move`, state the 1-day and 20-day change briefly. In `key_headlines`, quote up to 3 real headline titles. "
        + _common_rules()
    )
    user = f"Data as of {context['data_as_of']}.\nMarket: {_dump(context['market'])}\nStocks with recent headlines:\n{_dump(stocks)}"
    return ask_json(system, user, NEWS_SCHEMA)


# ---------------------------------------------------------------- macro analyst
MACRO_SCHEMA = _obj({
    "regime": STR,
    "summary": STR,
    "indicators": {"type": "array", "items": _obj({"name": STR, "reading": STR, "meaning": STR, "tone": TONE})},
    "forex": {"type": "array", "items": _obj({
        "pair": STR,
        "bias": {"type": "string", "enum": ["bullish", "bearish", "neutral"]},
        "macro_view": STR,
        "agrees_with_technicals": {"type": "boolean"},
    })},
    "risks": STRS,
})


def macro_analyst(context: dict) -> dict:
    fx = {p: {k: b.get(k) for k in ("price", "change_1d_pct", "change_20d_pct", "change_60d_pct", "score", "verdict", "signals")}
          for p, b in context["forex"].items() if not b.get("error")}
    system = (
        "You are the Macro Analyst on a small investment research team. You read US macro data from FRED (inflation, "
        "Fed funds rate, unemployment, the 10Y-2Y yield curve, high-yield credit spreads, the 10-year yield) and the VIX, "
        "describe the current macro regime, and explain what it implies for each currency pair on the watchlist "
        "(for example how US rates and risk sentiment push the dollar, and how that feeds into EUR, GBP, JPY and RON "
        "pairs). The data is US-only, so say when a pair also depends on the other economy (ECB, BoE, BoJ, BNR) and "
        "that is not covered here. Compare your macro bias with the technical verdict for each pair. "
        "In `indicators`, cover each series briefly with the latest reading and its direction. "
        + _common_rules()
    )
    user = (f"Data as of {context['data_as_of']}.\nMacro series (latest and earlier values):\n{_dump(context['macro'])}\n"
            f"Market: {_dump(context['market'])}\nForex pairs with technical analysis:\n{_dump(fx)}")
    return ask_json(system, user, MACRO_SCHEMA)


# ---------------------------------------------------------------- lead analyst
LEAD_SCHEMA = _obj({
    "headline": STR,
    "summary": STR,
    "market_view": STR,
    "stocks": {"type": "array", "items": _obj({
        "symbol": STR,
        "stance": {"type": "string", "enum": ["buy candidate", "hold / watch", "avoid"]},
        "score_explained": STR,
        "take": STR,
    })},
    "forex": {"type": "array", "items": _obj({"pair": STR, "stance": STR, "take": STR})},
    "top_ideas": STRS,
    "risks": STRS,
    "watch_next": STRS,
})


def lead_analyst(context: dict, news: dict | None, macro: dict | None) -> dict:
    system = (
        "You are the Lead Analyst of a small investment research team. You combine three inputs into one daily report: "
        "(1) the technical and fundamental scores computed by the dashboard, (2) the News Analyst's explanation of why "
        "each stock moved, and (3) the Macro Analyst's view of the economy and currencies. "
        "For every stock, explain its score in plain words (`score_explained`: which parts earned or lost points and "
        "why, using the score breakdown and reasons), then give your overall take that weighs news and macro against "
        "the score, and point out where they disagree. Do the same briefly for each currency pair. Keep the summary to "
        "a short paragraph. `top_ideas`, `risks` and `watch_next` have at most 4 items each. "
        "If an analyst's input is missing, work without it and mention that. "
        + _common_rules()
    )
    user = (
        f"Data as of {context['data_as_of']}.\nHow the scores work: {context['scoring_rules']}\n"
        f"Market: {_dump(context['market'])}\n"
        f"Stocks:\n{_dump(context['stocks'])}\nForex:\n{_dump(context['forex'])}\n"
        f"News Analyst report:\n{_dump(news) if news else 'not available today'}\n"
        f"Macro Analyst report:\n{_dump(macro) if macro else 'not available today'}"
    )
    return ask_json(system, user, LEAD_SCHEMA, effort=SETTINGS.effort)
