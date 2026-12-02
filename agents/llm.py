"""Small wrapper around the Anthropic SDK shared by all agents.

Every agent asks for JSON that matches a schema (structured outputs), so the
dashboard can show the answer without guessing at its shape. Token usage is
added up so each run can report what it cost.
"""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field

import anthropic

from .settings import SETTINGS

log = logging.getLogger("agents")

# USD per million tokens (input, output, cache read, 5-minute cache write).
# Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-02).
PRICES = {
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00),
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
}


class AgentError(RuntimeError):
    pass


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    calls: int = 0
    by_model: dict = field(default_factory=dict)

    def add(self, model: str, u) -> None:
        get = (lambda k: getattr(u, k, 0) or 0)
        row = self.by_model.setdefault(model, [0, 0, 0, 0])
        vals = [get("input_tokens"), get("output_tokens"), get("cache_read_input_tokens"), get("cache_creation_input_tokens")]
        for i, v in enumerate(vals):
            row[i] += v
        self.input_tokens += vals[0]
        self.output_tokens += vals[1]
        self.cache_read_tokens += vals[2]
        self.cache_write_tokens += vals[3]
        self.calls += 1

    def cost_usd(self) -> float | None:
        total = 0.0
        for model, (i, o, cr, cw) in self.by_model.items():
            p = PRICES.get(model)
            if p is None:
                return None
            total += (i * p[0] + o * p[1] + cr * p[2] + cw * p[3]) / 1e6
        return round(total, 4)

    def as_dict(self) -> dict:
        return {
            "calls": self.calls,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "cache_read_tokens": self.cache_read_tokens,
            "cache_write_tokens": self.cache_write_tokens,
            "estimated_cost_usd": self.cost_usd(),
        }


USAGE = Usage()
_client: anthropic.Anthropic | None = None


def client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        if not os.environ.get("ANTHROPIC_API_KEY"):
            raise AgentError("ANTHROPIC_API_KEY is not set (add it as a repository secret).")
        _client = anthropic.Anthropic(max_retries=4, timeout=300.0)
    return _client


def ask_json(system: str, user: str, schema: dict, *, effort: str | None = None, max_tokens: int = 16000) -> dict:
    """One Claude call that must return JSON matching `schema`."""
    model = SETTINGS.model
    extra = {}
    if not model.startswith("claude-haiku"):
        # If a safety filter declines (rare for market analysis), the API retries on a suitable model.
        extra = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    try:
        resp = client().beta.messages.create(
            model=model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": "user", "content": user}],
            output_config={"effort": effort or SETTINGS.effort, "format": {"type": "json_schema", "schema": schema}},
            **extra,
        )
    except anthropic.AuthenticationError as e:
        raise AgentError("The Anthropic API key was rejected. Check the ANTHROPIC_API_KEY secret.") from e
    except anthropic.APIStatusError as e:
        raise AgentError(f"Claude API error {e.status_code}: {e.message}") from e
    except anthropic.APIConnectionError as e:
        raise AgentError(f"Could not reach the Claude API: {e}") from e

    USAGE.add(resp.model or model, resp.usage)
    if resp.stop_reason == "refusal":
        raise AgentError("Claude declined this request.")
    if resp.stop_reason == "max_tokens":
        raise AgentError("The answer was cut off (max_tokens).")
    text = next((b.text for b in resp.content if b.type == "text"), "")
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise AgentError(f"Claude returned invalid JSON: {e}") from e
