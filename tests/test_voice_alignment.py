"""Character alignment parsing/merging for spoken-word highlighting."""

from __future__ import annotations

from src.voice.alignment import (
    merge_alignments,
    merge_dialogue_alignments,
    parse_alignment,
    parse_dialogue_alignment,
)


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


def test_parse_dialogue_alignment_converts_millisecond_chunks() -> None:
    parsed = parse_dialogue_alignment(
        {
            "chars": ["H", "i"],
            "char_start_times_ms": [0, 80],
            "char_durations_ms": [80, 90],
        }
    )
    assert parsed is not None
    assert parsed["characters"] == ["H", "i"]
    assert parsed["character_start_times_seconds"][0] == 0.0
    assert abs(parsed["character_start_times_seconds"][1] - 0.08) < 1e-9
    assert abs(parsed["character_end_times_seconds"][0] - 0.08) < 1e-9
    assert abs(parsed["character_end_times_seconds"][1] - 0.17) < 1e-9


def test_merge_dialogue_chunks_without_inserting_spaces() -> None:
    first = _alignment("Hi")
    second = _alignment(".")
    merged = merge_dialogue_alignments([first, second])
    assert merged is not None
    assert "".join(merged["characters"]) == "Hi."
    assert abs(merged["character_start_times_seconds"][2] - 0.2) < 1e-9
    continuing = {
        "characters": ["!"],
        "character_start_times_seconds": [0.3],
        "character_end_times_seconds": [0.4],
    }
    joined = merge_dialogue_alignments([merged, continuing])
    assert joined is not None
    assert "".join(joined["characters"]) == "Hi.!"
    assert joined["character_start_times_seconds"][-1] == 0.3
    assert merge_dialogue_alignments([first, None]) is None
