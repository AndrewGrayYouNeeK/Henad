"""Owner-only "What's changed" feed (local/FastAPI twin of the Worker route).

Reads the public GitHub repo through the unauthenticated public API — no
token, no secret for the owner to set. Results are cached in memory for
ten minutes. Open PRs are pending (not live); merged PRs are listed
separately because merged is not the same as deployed.
"""

from __future__ import annotations

import json
import urllib.request
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

GITHUB_REPO = "AndrewGrayYouNeeK/Henad"
CHANGES_CACHE_SECONDS = 600
_API = f"https://api.github.com/repos/{GITHUB_REPO}/pulls"

_cache: dict[str, Any] = {"at": 0.0, "data": None}


def clear_changes_cache() -> None:
    _cache["at"] = 0.0
    _cache["data"] = None


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def summarise_pull(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    number = raw.get("number")
    title = raw.get("title")
    if (
        not isinstance(number, int)
        or isinstance(number, bool)
        or not isinstance(title, str)
    ):
        return None
    return {
        "number": number,
        "title": title,
        "url": _text(raw.get("html_url"))
        or f"https://github.com/{GITHUB_REPO}/pull/{number}",
        "draft": raw.get("draft") is True,
        "created_at": _text(raw.get("created_at")),
        "updated_at": _text(raw.get("updated_at")),
        "merged_at": _text(raw.get("merged_at")),
    }


def summarise_pulls(raw: Any, *, merged_only: bool, limit: int) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw:
        pull = summarise_pull(item)
        if pull is None:
            continue
        if merged_only and not pull["merged_at"]:
            continue
        out.append(pull)
        if len(out) >= limit:
            break
    return out


def _default_fetch(state: str) -> Any:
    url = f"{_API}?state={state}&sort=updated&direction=desc&per_page=30"
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "henad-owner-dashboard",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=5) as response:  # noqa: S310 - fixed https GitHub API URL
        return json.loads(response.read().decode("utf-8"))


def changes_summary(
    fetch: Callable[[str], Any] = _default_fetch,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    moment = now or datetime.now(timezone.utc)
    stamp = moment.timestamp()
    cached = _cache["data"]
    if isinstance(cached, dict) and stamp - float(_cache["at"]) < CHANGES_CACHE_SECONDS:
        result: dict[str, Any] = cached
        return result
    base: dict[str, Any] = {
        "repo": GITHUB_REPO,
        "fetched_at": moment.isoformat(),
        "open": [],
        "merged": [],
        "error": None,
    }
    try:
        open_raw = fetch("open")
        closed_raw = fetch("closed")
    except Exception:  # GitHub down/rate-limited must not break the dashboard.
        return {
            **base,
            "error": "GitHub is unavailable right now. Try again in a few minutes.",
        }
    data = {
        **base,
        "open": summarise_pulls(open_raw, merged_only=False, limit=20),
        "merged": summarise_pulls(closed_raw, merged_only=True, limit=15),
    }
    _cache["at"] = stamp
    _cache["data"] = data
    return data
