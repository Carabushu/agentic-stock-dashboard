"""Download prices, fundamentals and macro data, and write JSON snapshots.

Writes:
    data/snapshot.json  stocks + forex: daily OHLCV history, latest quote, fundamentals
    data/macro.json     FRED series + VIX

Run:  python -m pipeline.fetch
No API keys needed: prices come from Yahoo Finance (yfinance) and macro
data from FRED's public CSV download.
"""
from __future__ import annotations

import io
import json
import logging
import math
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import requests

from pipeline.watchlist import load as load_watchlist

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
HISTORY_PERIOD = "2y"

FRED_SERIES = {
    "CPIAUCSL": "CPI (all items)",
    "FEDFUNDS": "Fed funds rate",
    "UNRATE": "Unemployment rate",
    "T10Y2Y": "10Y-2Y Treasury spread",
    "BAMLH0A0HYM2": "High-yield credit spread",
    "DGS10": "10-year Treasury yield",
}
FUNDAMENTAL_FIELDS = {
    "shortName": "name",
    "sector": "sector",
    "industry": "industry",
    "marketCap": "market_cap",
    "trailingPE": "pe",
    "forwardPE": "forward_pe",
    "pegRatio": "peg",
    "trailingPegRatio": "peg_trailing",
    "priceToSalesTrailing12Months": "ps",
    "priceToBook": "pb",
    "dividendYield": "dividend_yield",
    "earningsGrowth": "eps_growth",
    "revenueGrowth": "revenue_growth",
    "profitMargins": "profit_margin",
    "returnOnEquity": "roe",
    "debtToEquity": "debt_to_equity",
    "freeCashflow": "free_cash_flow",
    "fiftyTwoWeekHigh": "high_52w",
    "fiftyTwoWeekLow": "low_52w",
    "beta": "beta",
}

log = logging.getLogger("fetch")


def yahoo_symbol(section: str, symbol: str) -> str:
    return f"{symbol}=X" if section == "forex" else symbol


def _clean(v):
    if v is None:
        return None
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    return v


def history_to_records(df: pd.DataFrame) -> list[dict]:
    """Turn a yfinance history frame into compact JSON-friendly rows."""
    if df is None or df.empty:
        return []
    df = df.dropna(subset=["Close"])
    rows = []
    for ts, r in df.iterrows():
        rows.append({
            "date": pd.Timestamp(ts).strftime("%Y-%m-%d"),
            "open": round(float(r["Open"]), 6),
            "high": round(float(r["High"]), 6),
            "low": round(float(r["Low"]), 6),
            "close": round(float(r["Close"]), 6),
            "volume": int(r["Volume"]) if "Volume" in r and not pd.isna(r["Volume"]) else 0,
        })
    return rows


def quote_from_history(rows: list[dict]) -> dict | None:
    if len(rows) < 2:
        return None
    last, prev = rows[-1], rows[-2]
    change = last["close"] - prev["close"]
    return {
        "date": last["date"],
        "price": last["close"],
        "prev_close": prev["close"],
        "change": round(change, 6),
        "change_pct": round(change / prev["close"] * 100, 4) if prev["close"] else None,
    }


def fetch_instrument(section: str, symbol: str, retries: int = 3) -> dict:
    import yfinance as yf

    ysym = yahoo_symbol(section, symbol)
    last_err = None
    for attempt in range(retries):
        try:
            t = yf.Ticker(ysym)
            rows = history_to_records(t.history(period=HISTORY_PERIOD, interval="1d", auto_adjust=False))
            if not rows:
                raise RuntimeError("no price history returned")
            entry = {"symbol": symbol, "yahoo": ysym, "history": rows, "quote": quote_from_history(rows)}
            if section == "stocks":
                info = {}
                try:
                    info = t.info or {}
                except Exception as e:  # fundamentals are optional
                    log.warning("%s: fundamentals unavailable (%s)", symbol, e)
                entry["fundamentals"] = {
                    out: _clean(info.get(src)) for src, out in FUNDAMENTAL_FIELDS.items()
                }
            return entry
        except Exception as e:
            last_err = e
            time.sleep(2 * (attempt + 1))
    return {"symbol": symbol, "yahoo": ysym, "error": str(last_err)}


_csv_blocked = False


def fetch_fred(series_id: str, start: str = "2015-01-01", retries: int = 3) -> list[dict]:
    """Use the FRED API when FRED_API_KEY is set (reliable), else the public CSV.

    The public CSV often times out from cloud servers such as GitHub Actions, so
    after its first timeout we stop trying it for the rest of the run.
    """
    global _csv_blocked
    key = os.environ.get("FRED_API_KEY")
    if not key and _csv_blocked:
        raise RuntimeError("FRED CSV unreachable; set FRED_API_KEY")
    if not key:
        retries = 1
    last_err = None
    for attempt in range(retries):
        try:
            if key:
                resp = requests.get(
                    "https://api.stlouisfed.org/fred/series/observations",
                    params={"series_id": series_id, "api_key": key, "file_type": "json",
                            "observation_start": start},
                    timeout=30,
                )
                resp.raise_for_status()
                return parse_fred_json(resp.json())
            resp = requests.get(
                "https://fred.stlouisfed.org/graph/fredgraph.csv",
                params={"id": series_id, "cosd": start},
                timeout=(10, 30),
                headers={"User-Agent": "Mozilla/5.0 (stock-dashboard)"},
            )
            resp.raise_for_status()
            return parse_fred_csv(resp.text)
        except requests.Timeout as e:
            last_err = e
            if not key:
                _csv_blocked = True
                break
            time.sleep(3 * (attempt + 1))
        except Exception as e:
            last_err = e
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"{series_id}: {last_err}")


def parse_fred_json(payload: dict) -> list[dict]:
    out = []
    for o in payload.get("observations", []):
        try:
            out.append({"date": o["date"], "value": float(o["value"])})
        except (KeyError, ValueError):
            continue
    return out


def parse_fred_csv(text: str) -> list[dict]:
    df = pd.read_csv(io.StringIO(text))
    date_col, val_col = df.columns[0], df.columns[1]
    vals = pd.to_numeric(df[val_col], errors="coerce")
    return [
        {"date": str(d)[:10], "value": float(v)}
        for d, v in zip(df[date_col], vals)
        if not pd.isna(v)
    ]


def load_previous(path: Path) -> dict:
    try:
        return json.loads(path.read_text())
    except Exception:
        return {}


def build_macro(previous: dict | None = None) -> dict:
    previous = previous or {}
    macro = {}
    for sid, label in FRED_SERIES.items():
        try:
            macro[sid] = {"label": label, "observations": fetch_fred(sid)}
        except Exception as e:
            log.warning("FRED %s failed: %s", sid, e)
            old = previous.get(sid, {})
            if old.get("observations"):
                macro[sid] = {**old, "stale": True, "error": str(e)}
            else:
                macro[sid] = {"label": label, "error": str(e)}
    vix = fetch_instrument("index", "^VIX")
    macro["VIX"] = {
        "label": "CBOE Volatility Index",
        "observations": [{"date": r["date"], "value": r["close"]} for r in vix.get("history", [])],
        **({"error": vix["error"]} if "error" in vix else {}),
    }
    return macro


def build_snapshot(watchlist: dict, fetcher=fetch_instrument) -> dict:
    snap = {"stocks": {}, "forex": {}, "benchmark": None}
    for section in ("stocks", "forex"):
        for sym in watchlist.get(section, []):
            log.info("fetching %s %s", section, sym)
            snap[section][sym] = fetcher(section, sym)
    bench = watchlist.get("benchmark")
    if bench:
        snap["benchmark"] = fetcher("stocks", bench)
    return snap


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")))
    tmp.replace(path)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    generated = datetime.now(timezone.utc).isoformat(timespec="seconds")
    wl = load_watchlist()
    snap = build_snapshot(wl)
    snap["generated_at"] = generated
    write_json(DATA / "snapshot.json", snap)
    macro = build_macro(load_previous(DATA / "macro.json"))
    macro["generated_at"] = generated
    write_json(DATA / "macro.json", macro)

    failed = [f"{s}:{k}" for s in ("stocks", "forex") for k, v in snap[s].items() if "error" in v]
    ok = sum(len(snap[s]) for s in ("stocks", "forex")) - len(failed)
    log.info("done: %d instruments ok, %d failed %s", ok, len(failed), failed or "")
    return 1 if ok == 0 else 0


if __name__ == "__main__":
    sys.exit(main())
