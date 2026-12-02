"""Turn data/snapshot.json + data/macro.json into data/analysis.json.

Each instrument gets indicators, a 0-100 score built from named parts,
a verdict, trade-setup signals, an ATR-based stop/target, and a plain-English
list of reasons ("why this score").

Run:  python -m pipeline.analyze
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from pipeline import indicators as ind

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CHART_DAYS = 260
log = logging.getLogger("analyze")


# ---------------------------------------------------------------- helpers
def _r(v, n=2):
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    return round(float(v), n)


def _last(s: pd.Series):
    s = s.dropna()
    return float(s.iloc[-1]) if len(s) else None


class Reasons:
    def __init__(self):
        self.items: list[dict] = []

    def add(self, tone: str, text: str):
        """tone: '+' supportive, '-' negative, '!' caution."""
        self.items.append({"tone": tone, "text": text})


# ---------------------------------------------------------------- indicators
def compute_indicators(df: pd.DataFrame, bench: pd.DataFrame | None) -> dict:
    c = df["close"]
    e20, e50, e200 = ind.ema(c, 20), ind.ema(c, 50), ind.ema(c, 200)
    m = ind.macd(c)
    bb = ind.bollinger(c)
    a = ind.atr(df)
    o = ind.obv(df)
    year = df.tail(252)
    price = float(c.iloc[-1])
    hi52, lo52 = float(year["high"].max()), float(year["low"].min())
    vol_avg = float(df["volume"].tail(20).mean()) if df["volume"].sum() else 0
    bbw = bb["width"].dropna().tail(120)

    out = {
        "price": price,
        "ema20": _last(e20), "ema50": _last(e50), "ema200": _last(e200),
        "ema20_slope": float(e20.iloc[-1] / e20.iloc[-6] - 1) * 100 if len(e20) > 6 else None,
        "rsi": _last(ind.rsi(c)),
        "macd": _last(m["macd"]), "macd_signal": _last(m["signal"]), "macd_hist": _last(m["hist"]),
        "macd_hist_prev": float(m["hist"].iloc[-2]) if len(m) > 2 else None,
        "adx": _last(ind.adx(df)),
        "atr": _last(a), "atr_pct": _last(a) / price * 100 if _last(a) else None,
        "bb_pos": _last(bb["pos"]),
        "bb_squeeze": bool(len(bbw) > 20 and bbw.iloc[-1] <= bbw.quantile(0.2)),
        "obv_rising": bool(o.iloc[-1] > o.tail(20).mean()) if df["volume"].sum() else None,
        "volume_ratio": float(df["volume"].iloc[-1] / vol_avg) if vol_avg else None,
        "high_52w": hi52, "low_52w": lo52,
        "from_high_pct": (price / hi52 - 1) * 100,
        "roc_20": ind.pct_change(c, 20), "roc_60": ind.pct_change(c, 60),
        **ind.swing_levels(df),
    }
    if bench is not None and not bench.empty:
        bc = bench["close"].reindex(df.index).ffill()
        for days, key in ((21, "rs_1m"), (63, "rs_3m")):
            mine, theirs = ind.pct_change(c, days), ind.pct_change(bc, days)
            out[key] = mine - theirs if mine is not None and theirs is not None else None
    return out


# ---------------------------------------------------------------- scoring
def technical_score(x: dict, is_fx: bool, why: Reasons) -> dict:
    parts = {}
    p = x["price"]

    # Trend (35)
    t = 0
    if x["ema50"] and p > x["ema50"]:
        t += 10
    else:
        why.add("-", f"Below the 50-day average ({_pct(p, x['ema50'])}) — medium-term trend is weak.")
    if x["ema200"] and p > x["ema200"]:
        t += 10
    else:
        why.add("-", f"Below the 200-day average ({_pct(p, x['ema200'])}) — long-term trend is down.")
    if x["ema50"] and x["ema200"] and x["ema50"] > x["ema200"]:
        t += 10
        if p > x["ema50"]:
            why.add("+", "Price above rising 50- and 200-day averages — a healthy uptrend.")
    if x["ema20_slope"] and x["ema20_slope"] > 0:
        t += 5
    parts["trend"] = (t, 35)

    # Momentum (25)
    mo, r = 0, x["rsi"]
    if r is not None:
        if 50 <= r <= 70:
            mo += 10
        elif 40 <= r < 50:
            mo += 5
        elif r > 70:
            mo += 4
            why.add("!", f"RSI {r:.0f} — overbought, a pause or pullback is common from here.")
        elif r < 30:
            mo += 5
            why.add("!", f"RSI {r:.0f} — oversold, a bounce is possible but the trend is weak.")
    if x["macd"] is not None and x["macd"] > x["macd_signal"]:
        mo += 8
        why.add("+", "MACD above its signal line — momentum is positive.")
    if x["macd_hist"] is not None and x["macd_hist_prev"] is not None and x["macd_hist"] > x["macd_hist_prev"]:
        mo += 7
    parts["momentum"] = (mo, 25)

    # Relative strength vs SPY for stocks, trend strength (ADX) for forex (15)
    if is_fx:
        a = x.get("adx") or 0
        up = x["ema50"] and x["ema200"] and x["ema50"] > x["ema200"]
        s = 15 if a >= 25 and up else 8 if a >= 20 else 4
        if a >= 25:
            why.add("+" if up else "-", f"ADX {a:.0f} — a strong {'up' if up else 'down'}trend is in place.")
        parts["trend_strength"] = (s, 15)
    else:
        rs = x.get("rs_3m")
        s = 0 if rs is None else 15 if rs > 5 else 10 if rs > 0 else 5 if rs > -5 else 0
        if rs is not None:
            why.add("+" if rs > 0 else "-", f"{'Beating' if rs > 0 else 'Lagging'} the S&P 500 by {abs(rs):.1f}% over 3 months.")
        parts["relative_strength"] = (s, 15)

    # Volume flow (10) — forex has no volume, so give neutral credit
    if x["obv_rising"] is None:
        parts["volume"] = (5, 10)
    else:
        parts["volume"] = (10 if x["obv_rising"] else 0, 10)
        if not x["obv_rising"]:
            why.add("-", "On-balance volume falling — more selling than buying lately.")

    # Drawdown (15)
    d = x["from_high_pct"]
    parts["drawdown"] = (15 if d > -10 else 10 if d > -20 else 5 if d > -35 else 0, 15)
    if d <= -20:
        why.add("-", f"{d:.0f}% below the 52-week high.")

    return _total(parts)


def fundamental_score(f: dict, why: Reasons) -> dict | None:
    if not f:
        return None
    parts = {}

    pe, peg = f.get("pe") or f.get("forward_pe"), f.get("peg") or f.get("peg_trailing")
    if pe is not None or peg is not None:
        v = 0
        if pe is not None:
            v += 15 if 0 < pe < 20 else 10 if pe < 30 else 5 if pe < 45 else 0
        if peg is not None:
            v += 15 if 0 < peg < 1 else 10 if peg < 2 else 3
            if 0 < peg < 1:
                why.add("+", f"PEG {peg:.2f} — growth looks cheap relative to price.")
        elif pe is not None:
            v *= 2
        if pe is not None and pe > 45:
            why.add("!", f"P/E {pe:.0f} — expensive; needs strong growth to justify.")
        parts["valuation"] = (v, 30)

    eg, rg = f.get("eps_growth"), f.get("revenue_growth")
    if eg is not None or rg is not None:
        v = 0
        for g in (eg, rg):
            if g is not None:
                v += 15 if g > 0.15 else 10 if g > 0.05 else 5 if g > 0 else 0
        if eg is None or rg is None:
            v *= 2
        if eg is not None and eg > 0.2:
            why.add("+", f"Earnings growing {eg * 100:.0f}% year on year.")
        if rg is not None and rg < 0:
            why.add("-", f"Revenue shrinking {abs(rg) * 100:.0f}% year on year.")
        parts["growth"] = (v, 30)

    pm, roe = f.get("profit_margin"), f.get("roe")
    if pm is not None or roe is not None:
        v = 0
        if pm is not None:
            v += 12 if pm > 0.2 else 8 if pm > 0.1 else 4 if pm > 0 else 0
        if roe is not None:
            v += 13 if roe > 0.2 else 8 if roe > 0.1 else 3 if roe > 0 else 0
        if pm is None or roe is None:
            v = round(v * 25 / (12 if roe is None else 13))
        parts["profitability"] = (min(v, 25), 25)

    de = f.get("debt_to_equity")
    if de is not None:
        parts["balance_sheet"] = (15 if de < 50 else 10 if de < 100 else 5 if de < 200 else 0, 15)
        if de >= 200:
            why.add("-", f"Debt/equity {de:.0f}% — heavily indebted.")

    return _total(parts) if parts else None


def _total(parts: dict) -> dict:
    got = sum(v for v, _ in parts.values())
    mx = sum(m for _, m in parts.values())
    return {"score": round(got / mx * 100) if mx else None,
            "parts": {k: {"points": v, "max": m} for k, (v, m) in parts.items()}}


def _pct(a, b):
    return f"{(a / b - 1) * 100:+.1f}%" if a and b else "n/a"


# ---------------------------------------------------------------- market context
def market_context(snapshot: dict, macro: dict) -> dict:
    ctx = {"adjustment": 0, "notes": []}
    bench = snapshot.get("benchmark") or {}
    if bench.get("history"):
        b = ind.to_frame(bench["history"])
        e200 = float(ind.ema(b["close"], 200).iloc[-1])
        p = float(b["close"].iloc[-1])
        ctx["spy_price"], ctx["spy_above_200"] = p, p > e200
        if p < e200:
            ctx["adjustment"] -= 5
            ctx["notes"].append({"tone": "-", "text": "S&P 500 below its 200-day average — market headwind, scores reduced by 5."})
        else:
            ctx["notes"].append({"tone": "+", "text": "S&P 500 above its 200-day average — supportive market."})
    vix_obs = (macro.get("VIX") or {}).get("observations") or []
    if vix_obs:
        v = vix_obs[-1]["value"]
        ctx["vix"] = v
        if v >= 30:
            ctx["adjustment"] -= 5
            ctx["notes"].append({"tone": "-", "text": f"VIX {v:.0f} — high fear, scores reduced by 5."})
        elif v >= 22:
            ctx["adjustment"] -= 2
            ctx["notes"].append({"tone": "!", "text": f"VIX {v:.0f} — elevated volatility, scores reduced by 2."})
        else:
            ctx["notes"].append({"tone": "+", "text": f"VIX {v:.0f} — calm market."})
    latest = {}
    for sid, s in macro.items():
        if isinstance(s, dict) and s.get("observations"):
            obs = s["observations"]
            latest[sid] = {"label": s.get("label", sid), "value": obs[-1]["value"], "date": obs[-1]["date"],
                           "prev": obs[-2]["value"] if len(obs) > 1 else None, "stale": s.get("stale", False)}
    ctx["macro"] = latest
    return ctx


# ---------------------------------------------------------------- signals & risk
def signals(x: dict) -> list[dict]:
    out = []
    p, r = x["price"], x["rsi"] or 50
    up = x["ema50"] and x["ema200"] and x["ema50"] > x["ema200"]
    if p > (x["ema200"] or 0) and r < 40 and -25 < x["from_high_pct"] < -5:
        out.append({"type": "DIP", "text": "Pulled back in a long-term uptrend with RSI low — possible dip buy."})
    if up and x["ema50"] and abs(p / x["ema50"] - 1) < 0.02 and 40 <= r <= 55:
        out.append({"type": "PULLBACK", "text": "Uptrend resting on its 50-day average — classic pullback entry zone."})
    if x["from_high_pct"] > -3 and (x["bb_squeeze"] or (x["volume_ratio"] or 0) > 1.5):
        out.append({"type": "BREAKOUT", "text": "Near the 52-week high with a volatility squeeze or volume surge."})
    if r > 75:
        out.append({"type": "OVERBOUGHT", "text": "RSI above 75 — stretched; avoid chasing."})
    if not up and p < (x["ema200"] or p + 1):
        out.append({"type": "BROKEN", "text": "Below a falling 200-day average — trend broken."})
    return out


def risk_plan(x: dict) -> dict | None:
    p, a = x["price"], x["atr"]
    if not a:
        return None
    stop = p - 2 * a
    near = [s for s in x["supports"] if p - 3 * a < s < p]
    if near:
        stop = min(stop, near[0] - 0.25 * a)
    res = [v for v in x["resistances"] if v > p + 1.5 * a]
    target = res[0] if res else max(x["high_52w"], p + 3 * a)
    if target <= p:
        target = p + 3 * a
    rr = (target - p) / (p - stop) if p > stop else None
    return {"entry": p, "stop": stop, "target": target, "rr": rr,
            "stop_pct": (stop / p - 1) * 100, "target_pct": (target / p - 1) * 100}


def fx_verdict(score: int) -> str:
    return "BULLISH" if score >= 65 else "NEUTRAL" if score >= 40 else "BEARISH"


def verdict(score: int) -> str:
    return ("STRONG" if score >= 70 else "LEAN LONG" if score >= 60 else
            "NEUTRAL" if score >= 45 else "WEAK" if score >= 30 else "AVOID")


# ---------------------------------------------------------------- per instrument
def analyze_instrument(entry: dict, section: str, bench: pd.DataFrame | None, ctx: dict) -> dict:
    if "error" in entry or not entry.get("history"):
        return {"symbol": entry.get("symbol"), "error": entry.get("error", "no data")}
    df = ind.to_frame(entry["history"])
    if len(df) < 60:
        return {"symbol": entry["symbol"], "error": "not enough history (need 60+ days)"}
    is_fx = section == "forex"
    x = compute_indicators(df, None if is_fx else bench)
    why = Reasons()
    tech = technical_score(x, is_fx, why)
    fund = None if is_fx else fundamental_score(entry.get("fundamentals") or {}, why)

    if fund and fund["score"] is not None:
        base, weights = 0.6 * tech["score"] + 0.4 * fund["score"], {"technical": 60, "fundamental": 40}
    else:
        base, weights = tech["score"], {"technical": 100}
    adj = 0 if is_fx else ctx.get("adjustment", 0)
    score = max(0, min(100, round(base + adj)))

    close = df["close"]
    chart = df.tail(CHART_DAYS)
    e = {n: ind.ema(close, n).tail(CHART_DAYS) for n in (20, 50, 200)}
    q = entry.get("quote") or {}
    out = {
        "symbol": entry["symbol"],
        "name": (entry.get("fundamentals") or {}).get("name"),
        "sector": (entry.get("fundamentals") or {}).get("sector"),
        "price": _r(x["price"], 6 if is_fx else 2),
        "change_pct": _r(q.get("change_pct")),
        "date": q.get("date"),
        "score": score, "verdict": fx_verdict(score) if is_fx else verdict(score),
        "technical": tech, "fundamental": fund, "weights": weights, "market_adjustment": adj,
        "signals": signals(x),
        "risk": {k: _r(v, 6 if is_fx else 2) for k, v in (risk_plan(x) or {}).items()} or None,
        "indicators": {k: (_r(v, 6 if is_fx and k in ("ema20", "ema50", "ema200", "atr", "high_52w", "low_52w") else 2)
                           if isinstance(v, float) else v) for k, v in x.items()},
        "fundamentals": entry.get("fundamentals"),
        "reasons": why.items,
        "chart": {
            "date": [d.strftime("%Y-%m-%d") for d in chart.index],
            "open": [_r(v, 6) for v in chart["open"]], "high": [_r(v, 6) for v in chart["high"]],
            "low": [_r(v, 6) for v in chart["low"]], "close": [_r(v, 6) for v in chart["close"]],
            "volume": [int(v) for v in chart["volume"]],
            **{f"ema{n}": [_r(v, 6) for v in s] for n, s in e.items()},
        },
    }
    return out


def analyze(snapshot: dict, macro: dict) -> dict:
    ctx = market_context(snapshot, macro)
    bench_rows = (snapshot.get("benchmark") or {}).get("history")
    bench = ind.to_frame(bench_rows) if bench_rows else None
    result = {"market": ctx, "stocks": {}, "forex": {}}
    for section in ("stocks", "forex"):
        for sym, entry in snapshot.get(section, {}).items():
            try:
                result[section][sym] = analyze_instrument(entry, section, bench, ctx)
            except Exception as e:  # one bad instrument must not sink the rest
                log.exception("%s failed", sym)
                result[section][sym] = {"symbol": sym, "error": f"analysis failed: {e}"}
    return result


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    snap = json.loads((DATA / "snapshot.json").read_text())
    macro_path = DATA / "macro.json"
    macro = json.loads(macro_path.read_text()) if macro_path.exists() else {}
    res = analyze(snap, macro)
    res["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    res["data_as_of"] = snap.get("generated_at")
    tmp = DATA / "analysis.tmp"
    tmp.write_text(json.dumps(res, separators=(",", ":"), allow_nan=False))
    tmp.replace(DATA / "analysis.json")
    for section in ("stocks", "forex"):
        for sym, a in res[section].items():
            log.info("%-7s %s", sym, a.get("error") or f"{a['score']:>3} {a['verdict']:<9} {[s['type'] for s in a['signals']]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
