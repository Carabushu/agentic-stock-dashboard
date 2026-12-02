"""Add, remove and list tickers in config/watchlist.json.

Usage:
    python -m pipeline.watchlist list
    python -m pipeline.watchlist add stocks TSLA META
    python -m pipeline.watchlist remove forex USDJPY
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

WATCHLIST = Path(__file__).resolve().parent.parent / "config" / "watchlist.json"
SECTIONS = ("stocks", "forex")
_STOCK_RE = re.compile(r"^[A-Z0-9.\-^]{1,12}$")
_FX_RE = re.compile(r"^[A-Z]{6}$")


def load(path: Path = WATCHLIST) -> dict:
    data = json.loads(path.read_text())
    for s in SECTIONS:
        data.setdefault(s, [])
    return data


def save(data: dict, path: Path = WATCHLIST) -> None:
    path.write_text(json.dumps(data, indent=2) + "\n")


def normalise(section: str, symbol: str) -> str:
    sym = symbol.strip().upper().replace("/", "").replace("=X", "")
    pattern = _FX_RE if section == "forex" else _STOCK_RE
    if not pattern.match(sym):
        kind = "a 6-letter pair like EURUSD" if section == "forex" else "a ticker like AAPL"
        raise ValueError(f"'{symbol}' is not {kind}")
    return sym


def add(data: dict, section: str, symbols: list[str]) -> list[str]:
    added = []
    for s in symbols:
        sym = normalise(section, s)
        if sym not in data[section]:
            data[section].append(sym)
            added.append(sym)
    return added


def remove(data: dict, section: str, symbols: list[str]) -> list[str]:
    removed = []
    for s in symbols:
        sym = normalise(section, s)
        if sym in data[section]:
            data[section].remove(sym)
            removed.append(sym)
    return removed


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("list", "add", "remove"):
        print(__doc__)
        return 1
    data = load()
    if argv[0] == "list":
        for s in SECTIONS:
            print(f"{s}: {', '.join(data[s]) or '(empty)'}")
        return 0
    if len(argv) < 3 or argv[1] not in SECTIONS:
        print(__doc__)
        return 1
    fn = add if argv[0] == "add" else remove
    changed = fn(data, argv[1], argv[2:])
    save(data)
    print(f"{argv[0]} {argv[1]}: {', '.join(changed) or 'nothing changed'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
