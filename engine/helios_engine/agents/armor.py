"""Safety screening of the planner's message with Google Cloud Model Armor.

The message is screened against a Model Armor template before any agent sees it. The template
decides which filters run (prompt injection and jailbreak, harmful content, sensitive data).

Configuration:
    MODEL_ARMOR_TEMPLATE   template id; screening is off when unset
    MODEL_ARMOR_LOCATION   template region (default asia-southeast1)
    GOOGLE_CLOUD_PROJECT   project that owns the template

Calls are made as the service account through the metadata server, so there is no key to manage.
`screen` never raises: an outage or timeout comes back as state "skipped" with the reason, and the
run continues. Only a positive match stops a run.
"""
from __future__ import annotations

import os
import time

import requests

TIMEOUT_S = 1.5
MIN_WORDS = 3  # Model Armor returns no match for shorter prompts
MIN_CHARS_UNSPACED = 12  # Thai, Chinese and Japanese are written without spaces
METADATA_TOKEN = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"

FILTER_NAMES = {
    "pi_and_jailbreak": "prompt_injection",
    "rai": "harmful_content",
    "sdp": "sensitive_data",
    "malicious_uris": "malicious_link",
    "csam": "harmful_content",
}
FILTER_WORDS = {
    "prompt_injection": "an attempt to override the assistant's instructions",
    "harmful_content": "harmful content",
    "sensitive_data": "sensitive personal or financial data",
    "malicious_link": "a link flagged as unsafe",
    "other": "a safety rule",
}
ORDER = list(FILTER_WORDS)

_token: tuple[str, float] | None = None


def config(env=os.environ) -> dict | None:
    template = (env.get("MODEL_ARMOR_TEMPLATE") or "").strip()
    project = (env.get("GOOGLE_CLOUD_PROJECT") or "").strip()
    if not template or not project:
        return None
    return {"project": project, "template": template, "location": (env.get("MODEL_ARMOR_LOCATION") or "asia-southeast1").strip() or "asia-southeast1"}


def url(c: dict) -> str:
    return f"https://modelarmor.{c['location']}.rep.googleapis.com/v1/projects/{c['project']}/locations/{c['location']}/templates/{c['template']}:sanitizeUserPrompt"


def _access_token() -> str:
    global _token
    if _token and _token[1] > time.time() + 60:
        return _token[0]
    r = requests.get(METADATA_TOKEN, headers={"Metadata-Flavor": "Google"}, timeout=2)
    r.raise_for_status()
    j = r.json()
    _token = (j["access_token"], time.time() + float(j.get("expires_in", 300)))
    return _token[0]


def _states(entry) -> tuple[str | None, str | None]:
    """A filter's result can sit one or two levels down (raiFilterResult, sdpFilterResult.inspectResult)."""
    if not isinstance(entry, dict):
        return None, None
    if "matchState" in entry or "executionState" in entry:
        return entry.get("matchState"), entry.get("executionState")
    for v in entry.values():
        m, e = _states(v)
        if m or e:
            return m, e
    return None, None


def read_response(body) -> dict:
    """Reads a Model Armor sanitize response into {state, matched, not_run}."""
    result = (body or {}).get("sanitizationResult") or {}
    filters = result.get("filterResults") if isinstance(result.get("filterResults"), dict) else {}
    matched, not_run = set(), set()
    for key, entry in filters.items():
        name = FILTER_NAMES.get(key, "other")
        m, e = _states(entry)
        if m == "MATCH_FOUND":
            matched.add(name)
        if e and e != "EXECUTION_SUCCESS":
            not_run.add(name)
    if result.get("filterMatchState") == "MATCH_FOUND" and not matched:
        matched.add("other")
    return {"state": "blocked" if matched else "clear", "matched": [f for f in ORDER if f in matched], "not_run": [f for f in ORDER if f in not_run]}


def screen(text: str, *, cfg: dict | None = None, post=None, token=None) -> dict:
    """Screens one piece of text. Never raises."""
    c = cfg if cfg is not None else config()
    skipped = lambda reason: {"state": "skipped", "matched": [], "not_run": [], "reason": reason}  # noqa: E731
    if not c:
        return skipped("not_configured")
    clean = (text or "").strip()
    if len(clean.split()) < MIN_WORDS and len(clean) < MIN_CHARS_UNSPACED:
        return skipped("too_short")
    try:
        r = (post or requests.post)(
            url(c),
            json={"userPromptData": {"text": clean}},
            headers={"Authorization": f"Bearer {(token or _access_token)()}"},
            timeout=TIMEOUT_S,
        )
        if r.status_code != 200:
            return skipped("unavailable")
        return read_response(r.json())
    except requests.Timeout:
        return skipped("timeout")
    except Exception:  # noqa: BLE001
        return skipped("unavailable")


def blocked_message(result: dict) -> str:
    what = [FILTER_WORDS[f] for f in result.get("matched", [])] or [FILTER_WORDS["other"]]
    listed = what[0] if len(what) == 1 else f"{', '.join(what[:-1])} and {what[-1]}"
    return f"This message was not sent to the agents: the safety screen found {listed}."
