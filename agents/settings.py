"""Agent settings from config/agents.json (model, effort, report language)."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CONFIG = ROOT / "config" / "agents.json"


@dataclass
class Settings:
    model: str = "claude-sonnet-5-5"
    effort: str = "medium"
    chat_effort: str = "low"
    language: str = "Romanian"
    news_per_stock: int = 8
    daily_ai: bool = False  # run the AI analysts on the daily schedule


def load() -> Settings:
    raw = json.loads(CONFIG.read_text()) if CONFIG.exists() else {}
    s = Settings(**{k: v for k, v in raw.items() if k in Settings.__dataclass_fields__})
    s.model = os.environ.get("CLAUDE_MODEL") or s.model
    return s


SETTINGS = load()
