"""Compact, token-friendly views of the pipeline output for the agents.

analysis.json carries full chart arrays; the agents only need the numbers that
matter, so these helpers boil each instrument and each macro series down.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta


def _r(v, n=2):
    return None if v is None else round(float(v), n)


def instrument_brief(a: dict) -> dict:
    if a.get("error"):
        return {"symbol": a.get("symbol"), "error": a["error"]}
    x = a.get("indicators") or {}
    f = a.get("fundamentals") or {}
    brief = {
        "symbol": a["symbol"],
        "name": a.get("name"),
        "sector": a.get("sector"),
        "date": a.get("date"),
        "price": a.get("price"),
        "change_1d_pct": a.get("change_pct"),
        "change_20d_pct": x.get("roc_20"),
        "change_60d_pct": x.get("roc_60"),
        "score": a.get("score"),
        "verdict": a.get("verdict"),
        "technical_score": (a.get("technical") or {}).get("score"),
        "technical_parts": {k: f"{p['points']}/{p['max']}" for k, p in ((a.get("technical") or {}).get("parts") or {}).items()},
        "fundamental_score": (a.get("fundamental") or {}).get("score"),
        "fundamental_parts": {k: f"{p['points']}/{p['max']}" for k, p in ((a.get("fundamental") or {}).get("parts") or {}).items()} or None,
        "weights": a.get("weights"),
        "market_adjustment": a.get("market_adjustment"),
        "signals": [s["type"] for s in a.get("signals") or []],
        "reasons": [f"{r['tone']} {r['text']}" for r in a.get("reasons") or []],
        "indicators": {
            "rsi": _r(x.get("rsi"), 1), "adx": _r(x.get("adx"), 1),
            "macd_above_signal": None if x.get("macd") is None else x.get("macd") > x.get("macd_signal", 0),
            "vs_ema50_pct": _r((x["price"] / x["ema50"] - 1) * 100, 1) if x.get("price") and x.get("ema50") else None,
            "vs_ema200_pct": _r((x["price"] / x["ema200"] - 1) * 100, 1) if x.get("price") and x.get("ema200") else None,
            "from_52w_high_pct": x.get("from_high_pct"),
            "atr_pct": x.get("atr_pct"),
            "rs_vs_spy_3m_pct": x.get("rs_3m"),
            "volume_vs_avg": x.get("volume_ratio"),
        },
        "risk": a.get("risk"),
    }
    if f:
        brief["fundamentals"] = {k: f.get(k) for k in ("pe", "forward_pe", "peg", "eps_growth", "revenue_growth", "profit_margin", "debt_to_equity", "beta") if f.get(k) is not None}
    return {k: v for k, v in brief.items() if v not in (None, {}, [])}


def _value_on_or_before(obs: list[dict], day: date):
    for o in reversed(obs):
        if o["date"] <= day.isoformat():
            return o["value"]
    return None


def macro_brief(macro: dict) -> dict:
    """Latest value of each FRED series plus where it stood 1, 3 and 12 months earlier."""
    out = {}
    for sid, s in macro.items():
        if not isinstance(s, dict):
            continue
        obs = s.get("observations") or []
        if not obs:
            out[sid] = {"label": s.get("label"), "error": s.get("error", "no data")}
            continue
        last = obs[-1]
        d = datetime.strptime(last["date"], "%Y-%m-%d").date()
        row = {
            "label": s.get("label"),
            "latest": _r(last["value"], 3),
            "date": last["date"],
            "1m_ago": _r(_value_on_or_before(obs, d - timedelta(days=31)), 3),
            "3m_ago": _r(_value_on_or_before(obs, d - timedelta(days=92)), 3),
            "12m_ago": _r(_value_on_or_before(obs, d - timedelta(days=365)), 3),
        }
        if s.get("stale"):
            row["stale"] = True
        if sid == "CPIAUCSL" and row["12m_ago"]:
            row["inflation_yoy_pct"] = _r((last["value"] / row["12m_ago"] - 1) * 100, 2)
            if row["3m_ago"]:
                row["inflation_3m_annualised_pct"] = _r(((last["value"] / row["3m_ago"]) ** 4 - 1) * 100, 2)
        out[sid] = row
    return out


def build_context(analysis: dict, macro: dict, news: dict) -> dict:
    """Everything the agents (and the chat backend) read, in one small file."""
    m = analysis.get("market") or {}
    return {
        "data_as_of": analysis.get("data_as_of") or analysis.get("generated_at"),
        "market": {
            "spy_price": m.get("spy_price"), "spy_above_200d": m.get("spy_above_200"),
            "vix": m.get("vix"), "score_adjustment": m.get("adjustment"),
            "notes": [n["text"] for n in m.get("notes") or []],
        },
        "macro": macro_brief(macro),
        "stocks": {k: instrument_brief(v) for k, v in (analysis.get("stocks") or {}).items()},
        "forex": {k: instrument_brief(v) for k, v in (analysis.get("forex") or {}).items()},
        "news": news,
        "scoring_rules": SCORING_RULES,
    }


SCORING_RULES = (
    "Technical score 0-100: trend 35 (price vs 50/200-day averages, 20-day slope), momentum 25 (RSI 50-70 zone, "
    "MACD vs signal, histogram rising), relative strength vs S&P 500 15 (forex: ADX trend strength), volume flow 10 "
    "(OBV; forex neutral 5), drawdown 15 (closeness to 52-week high). Fundamental score 0-100 for stocks: valuation 30 "
    "(P/E, PEG), growth 30, profitability 25, balance sheet 15. Stock final score = 60% technical + 40% fundamental, "
    "minus a market adjustment (-5 if S&P 500 below its 200-day average, -2/-5 if VIX above 22/30). Forex uses the "
    "technical score only. Verdicts: stocks STRONG>=70, LEAN LONG>=60, NEUTRAL>=45, WEAK>=30, else AVOID; forex "
    "BULLISH>=65, NEUTRAL>=40, else BEARISH."
)
