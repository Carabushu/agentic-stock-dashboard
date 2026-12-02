"""Recent headlines per stock, from Yahoo Finance (free, no key)."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

log = logging.getLogger("agents")


def _parse_time(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v, tz=timezone.utc)
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None


def normalise(item: dict) -> dict | None:
    """yfinance has returned two shapes over time; accept both."""
    c = item.get("content") if isinstance(item.get("content"), dict) else item
    title = c.get("title")
    if not title:
        return None
    when = _parse_time(c.get("pubDate") or c.get("displayTime") or c.get("providerPublishTime"))
    provider = c.get("provider")
    publisher = provider.get("displayName") if isinstance(provider, dict) else c.get("publisher")
    url = None
    for key in ("canonicalUrl", "clickThroughUrl"):
        if isinstance(c.get(key), dict) and c[key].get("url"):
            url = c[key]["url"]
            break
    url = url or c.get("link")
    summary = (c.get("summary") or c.get("description") or "").strip()
    return {
        "title": title.strip(),
        "publisher": publisher,
        "published": when.isoformat(timespec="minutes") if when else None,
        "summary": summary[:600],
        "url": url if isinstance(url, str) and url.startswith("http") else None,
    }


def fetch_news(symbols: list[str], per_symbol: int = 8, max_age_days: int = 7, getter=None) -> dict:
    if getter is None:
        import yfinance as yf

        def getter(sym):
            return yf.Ticker(sym).get_news(count=per_symbol * 2)

    cutoff = datetime.now(timezone.utc) - timedelta(days=max_age_days)
    out = {}
    for sym in symbols:
        try:
            raw = getter(sym) or []
        except Exception as e:  # network or parsing trouble for one ticker shouldn't stop the rest
            log.warning("news for %s failed: %s", sym, e)
            out[sym] = []
            continue
        items, seen = [], set()
        for it in raw:
            n = normalise(it) if isinstance(it, dict) else None
            if not n or n["title"] in seen:
                continue
            when = _parse_time(n["published"])
            if when and when < cutoff:
                continue
            seen.add(n["title"])
            items.append(n)
        items.sort(key=lambda n: n["published"] or "", reverse=True)
        out[sym] = items[:per_symbol]
        log.info("news %s: %d items", sym, len(out[sym]))
    return out
