"""Character alignment parsing/merging for spoken-word highlighting."""

from __future__ import annotations

from src.voice.alignment import merge_alignments, parse_alignment


def _alignment(text: str, step: float = 0.1) -> dict:
    return {
        "characters": list(text),
        "character_start_times_seconds": [i * step for i in range(len(text))],
        "character_end_times_seconds": [(i + 1) * step for i in range(len(text))],
    }


def test_parse_prefers_normalized_alignment() -> None:
    payload = {
        "alignment": _alignment("raw"),
        "normalized_alignment": _alignment("spoken words"),
    }
    parsed = parse_alignment(payload)
    assert parsed is not None
    assert "".join(parsed["characters"]) == "spoken words"


def test_parse_rejects_malformed_alignment() -> None:
    assert parse_alignment({}) is None
    assert parse_alignment({"alignment": {"characters": ["a"]}}) is None
    bad = _alignment("ab")
    bad["character_end_times_seconds"] = [0.1]
    assert parse_alignment({"alignment": bad}) is None
    negative = _alignment("ab")
    negative["character_start_times_seconds"] = [-1.0, 0.0]
    assert parse_alignment({"alignment": negative}) is None


def test_merge_offsets_later_chunks_and_keeps_words_separate() -> None:
    merged = merge_alignments([_alignment("Hi."), _alignment("Yo")])
    assert merged is not None
    assert "".join(merged["characters"]) == "Hi. Yo"
    # The second chunk starts where the first chunk's audio ended (0.3s).
    assert merged["character_start_times_seconds"][4] == 0.30000000000000004 or (
        abs(merged["character_start_times_seconds"][4] - 0.3) < 1e-9
    )
    assert merged["character_end_times_seconds"][-1] > 0.49


def test_merge_reports_none_when_any_chunk_is_untimed() -> None:
    assert merge_alignments([_alignment("Hi."), None]) is None
    assert merge_alignments([]) is None
