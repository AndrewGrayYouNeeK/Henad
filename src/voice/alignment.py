"""Character-level speech timing returned with a synthesis call.

The timestamps variant of the synthesis endpoint returns, alongside the
audio, the start and end time of every character it spoke. That data rides
along on the one call the site already makes — no second call and no extra
characters billed — and lets the page highlight each word as it is spoken.
When it is missing (an older cached clip, an upstream reply without it) the
page falls back to estimating word timing from the clip length.
"""

from __future__ import annotations

import math
from typing import Any


def parse_dialogue_alignment(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """Convert a Text to Dialogue alignment chunk into the TTS timing shape.

    Dialogue WebSocket chunks use ``chars``, ``char_start_times_ms``, and
    ``char_durations_ms``. The page and cache already speak the
    with-timestamps field names, in seconds.
    """
    if not isinstance(raw, dict):
        return None
    if raw.get("characters") and raw.get("character_start_times_seconds"):
        return parse_alignment({"alignment": raw})
    characters = raw.get("chars")
    starts_ms = raw.get("char_start_times_ms")
    durations_ms = raw.get("char_durations_ms")
    if not (
        isinstance(characters, list)
        and isinstance(starts_ms, list)
        and isinstance(durations_ms, list)
    ):
        return None
    if not characters or not (len(characters) == len(starts_ms) == len(durations_ms)):
        return None
    starts: list[float] = []
    ends: list[float] = []
    chars: list[str] = []
    for char, start_ms, duration_ms in zip(
        characters, starts_ms, durations_ms, strict=True
    ):
        if (
            not isinstance(char, str)
            or isinstance(start_ms, bool)
            or isinstance(duration_ms, bool)
            or not isinstance(start_ms, int | float)
            or not isinstance(duration_ms, int | float)
        ):
            return None
        start_f = float(start_ms) / 1000.0
        duration_f = float(duration_ms) / 1000.0
        if not (math.isfinite(start_f) and math.isfinite(duration_f)):
            return None
        if start_f < 0 or duration_f < 0:
            return None
        chars.append(char)
        starts.append(start_f)
        ends.append(start_f + duration_f)
    return {
        "characters": chars,
        "character_start_times_seconds": starts,
        "character_end_times_seconds": ends,
    }


def parse_alignment(payload: dict[str, Any]) -> dict[str, Any] | None:
    """One chunk's alignment from a with-timestamps reply, or None.

    The normalized alignment is preferred: it follows the words actually
    spoken after text normalization (numbers read out, names respelled),
    which is what the listener hears.
    """
    raw = payload.get("normalized_alignment") or payload.get("alignment")
    if not isinstance(raw, dict):
        return None
    characters = raw.get("characters")
    starts = raw.get("character_start_times_seconds")
    ends = raw.get("character_end_times_seconds")
    if not (
        isinstance(characters, list)
        and isinstance(starts, list)
        and isinstance(ends, list)
    ):
        return None
    if not characters or not (len(characters) == len(starts) == len(ends)):
        return None
    chars: list[str] = []
    start_times: list[float] = []
    end_times: list[float] = []
    for char, start, end in zip(characters, starts, ends, strict=True):
        if (
            not isinstance(char, str)
            or isinstance(start, bool)
            or isinstance(end, bool)
            or not isinstance(start, int | float)
            or not isinstance(end, int | float)
        ):
            return None
        start_f, end_f = float(start), float(end)
        if not (math.isfinite(start_f) and math.isfinite(end_f)):
            return None
        if start_f < 0 or end_f < start_f:
            return None
        chars.append(char)
        start_times.append(start_f)
        end_times.append(end_f)
    return {
        "characters": chars,
        "character_start_times_seconds": start_times,
        "character_end_times_seconds": end_times,
    }


def alignment_duration(alignment: dict[str, Any]) -> float:
    ends = alignment.get("character_end_times_seconds") or []
    return float(ends[-1]) if ends else 0.0


def merge_dialogue_alignments(
    parts: list[dict[str, Any] | None],
) -> dict[str, Any] | None:
    """Join Text to Dialogue websocket chunks onto one timeline.

    Dialogue chunks are consecutive pieces of one spoken reply, so later
    chunks are concatenated without inserting a space. Chunk times may
    restart at zero; when a later chunk starts before the running end, its
    times are shifted forward. If any chunk came back without timing, the
    whole clip reports none.
    """
    if not parts or any(part is None for part in parts):
        return None
    characters: list[str] = []
    starts: list[float] = []
    ends: list[float] = []
    offset = 0.0
    for part in parts:
        assert part is not None
        part_starts = [float(value) for value in part["character_start_times_seconds"]]
        part_ends = [float(value) for value in part["character_end_times_seconds"]]
        shift = (
            offset if starts and part_starts and part_starts[0] + 1e-9 < offset else 0.0
        )
        for char, start, end in zip(
            part["characters"],
            part_starts,
            part_ends,
            strict=True,
        ):
            characters.append(char)
            starts.append(start + shift)
            ends.append(end + shift)
        if ends:
            offset = ends[-1]
    if not characters:
        return None
    return {
        "characters": characters,
        "character_start_times_seconds": starts,
        "character_end_times_seconds": ends,
    }


def merge_alignments(
    parts: list[dict[str, Any] | None],
) -> dict[str, Any] | None:
    """Join per-chunk alignments onto one timeline for the joined clip.

    Each later chunk starts where the previous chunk's audio ended. A
    zero-length space is kept between chunks so words split across a chunk
    boundary stay separate words. If any chunk came back without timing,
    the whole clip reports none and the page estimates instead of showing
    timing that is only right for part of the reply.
    """
    if not parts or any(part is None for part in parts):
        return None
    characters: list[str] = []
    starts: list[float] = []
    ends: list[float] = []
    offset = 0.0
    for index, part in enumerate(parts):
        assert part is not None
        if index:
            characters.append(" ")
            starts.append(offset)
            ends.append(offset)
        for char, start, end in zip(
            part["characters"],
            part["character_start_times_seconds"],
            part["character_end_times_seconds"],
            strict=True,
        ):
            characters.append(char)
            starts.append(float(start) + offset)
            ends.append(float(end) + offset)
        offset += alignment_duration(part)
    if not characters:
        return None
    return {
        "characters": characters,
        "character_start_times_seconds": starts,
        "character_end_times_seconds": ends,
    }
