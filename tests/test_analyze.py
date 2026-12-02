import math

import numpy as np
import pandas as pd

from pipeline import analyze, indicators as ind


def _rows(n=300, drift=0.001, seed=1, start=100.0, volume=True):
    rng = np.random.default_rng(seed)
    closes = start * np.cumprod(1 + drift + rng.normal(0, 0.01, n))
    dates = pd.bdate_range("2025-01-01", periods=n)
    return [{"date": d.strftime("%Y-%m-%d"), "open": c * 0.999, "high": c * 1.01, "low": c * 0.99,
             "close": c, "volume": int(1e6) if volume else 0} for d, c in zip(dates, closes)]


def test_rsi_bounds_and_trend():
    up = ind.to_frame(_rows(drift=0.004))
    r = ind.rsi(up["close"]).dropna()
    assert r.between(0, 100).all() and r.iloc[-1] > 55


def test_uptrend_scores_higher_than_downtrend():
    snap = {"stocks": {"UP": {"symbol": "UP", "history": _rows(drift=0.003)},
                       "DOWN": {"symbol": "DOWN", "history": _rows(drift=-0.003)}},
            "forex": {}, "benchmark": {"history": _rows(drift=0.0005, seed=7)}}
    res = analyze.analyze(snap, {})
    up, down = res["stocks"]["UP"], res["stocks"]["DOWN"]
    assert up["score"] > down["score"]
    assert any(s["type"] == "BROKEN" for s in down["signals"])
    assert up["reasons"] and down["reasons"]
    r = up["risk"]
    assert r["stop"] < r["entry"] < r["target"]


def test_forex_has_no_volume_and_own_verdict():
    snap = {"stocks": {}, "forex": {"EURUSD": {"symbol": "EURUSD", "history": _rows(volume=False, start=1.1)}}}
    fx = analyze.analyze(snap, {})["forex"]["EURUSD"]
    assert fx["verdict"] in ("BULLISH", "NEUTRAL", "BEARISH")
    assert fx["fundamental"] is None and fx["weights"] == {"technical": 100}


def test_fundamentals_blend_and_market_penalty():
    f = {"pe": 15, "peg": 0.8, "eps_growth": 0.3, "revenue_growth": 0.2,
         "profit_margin": 0.25, "roe": 0.3, "debt_to_equity": 30}
    snap = {"stocks": {"Q": {"symbol": "Q", "history": _rows(drift=0.002), "fundamentals": f}}, "forex": {},
            "benchmark": {"history": _rows(drift=-0.003, seed=3)}}
    macro = {"VIX": {"observations": [{"date": "2026-12-01", "value": 35.0}]}}
    q = analyze.analyze(snap, macro)["stocks"]["Q"]
    assert q["fundamental"]["score"] == 100
    assert q["market_adjustment"] == -10


def test_errors_and_short_history_are_isolated():
    snap = {"stocks": {"BAD": {"symbol": "BAD", "error": "boom"},
                       "NEW": {"symbol": "NEW", "history": _rows(n=30)}}, "forex": {}}
    res = analyze.analyze(snap, {})
    assert res["stocks"]["BAD"]["error"] == "boom"
    assert "not enough history" in res["stocks"]["NEW"]["error"]
