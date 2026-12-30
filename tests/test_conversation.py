"""Human conversation cues: cached sound library, assets, and UI contracts.

The little sounds (breaths, fillers, listener sounds, laughs, skeptical
reactions) are one-time cached clips, the bracket audio tags the current
voice model cannot do are never sent to it, and overlapping playback
keeps the karaoke cut-off state visible. No provider names in the UI.
"""

from __future__ import annotations

from src.utils.paths import REPO_ROOT
from src.voice.sounds import (
    SKEPTICAL_KINDS,
    SOUND_LIBRARY,
    library_catalog,
    model_supports_audio_tags,
    one_time_char_cost,
    sound_text,
)

FRONTEND = REPO_ROOT / "frontend"


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def test_sound_library_covers_the_full_human_range() -> None:
    for kind in (
        "breath",
        "sigh",
        "uh",
        "um",
        "hmm",
        "mmhm",
        "right",
        "oh",
        "huh",
        "ahh",
        "whoa",
        "chuckle",
        "laugh",
        "scoff",
        "tsk",
        "yeah",
        "thinking",
        "well",
        "gasp",
        # Playful-skeptical reactions, only on real disagreement.
        "mm",
        "nah",
        "ugh",
        "exhale",
        "comeon",
        "eh",
        "waitwhat",
        "nonono",
        "okaay",
    ):
        assert kind in SOUND_LIBRARY, kind
        assert len(SOUND_LIBRARY[kind]["texts"]) >= 3, kind
    for kind in SKEPTICAL_KINDS:
        assert kind in SOUND_LIBRARY


def test_flash_model_never_gets_bracket_audio_tags() -> None:
    # The model in use (Flash v2.5) has no audio-tag support and would
    # read "[laughs]" aloud, so every sound stays a plain vocalization.
    assert not model_supports_audio_tags("eleven_flash_v2_5")
    for kind in SOUND_LIBRARY:
        text = sound_text(kind, 0, "eleven_flash_v2_5")
        assert "[" not in text and "]" not in text, (kind, text)


def test_tag_aware_model_would_use_tags_without_other_changes() -> None:
    assert model_supports_audio_tags("eleven_v3")
    assert sound_text("laugh", 0, "eleven_v3").startswith("[laughs]")
    assert sound_text("hmm", 0, "eleven_v3") == "Hmm."


def test_library_is_a_one_time_cost_of_a_few_hundred_characters() -> None:
    # Both voices, every variant, once: cached forever after that.
    assert one_time_char_cost("eleven_flash_v2_5", hosts=2) < 1500
    catalog = library_catalog("eleven_flash_v2_5")
    assert set(catalog["kinds"]) == set(SOUND_LIBRARY)
    assert catalog["kinds"]["mm"]["skeptical"] is True
    assert catalog["kinds"]["mmhm"]["skeptical"] is False


def test_conversation_assets_load_before_the_app() -> None:
    html = _read("index.html")
    assert "/assets/conversation.js" in html
    assert "/assets/overlap-player.js" in html
    assert html.index("/assets/karaoke.js") < html.index("/assets/conversation.js")
    assert html.index("/assets/conversation.js") < html.index("/assets/app.js")
    assert html.index("/assets/overlap-player.js") < html.index("/assets/app.js")


def test_app_wires_overlapping_playback_with_sequential_fallback() -> None:
    app = _read("app.js")
    assert "speakConversationTurn" in app
    assert "conversationPlayer.unlock()" in app  # unlocked on a real tap (iOS)
    assert "conversationPlayer.stop()" in app
    assert "HenadConversation.planConversation" in app
    assert "mergeServerCues" in app
    assert "soundBlobCache" in app  # little clips fetched once per session
    # The old one-clip-at-a-time path stays as the fallback.
    assert "speakTalkSegment(item.text" in app
    assert "debateStreamStillLive" in app
    assert "abortDuoStream" in app
    html = _read("index.html")
    assert "conversation.js?v=debate-8" in html
    assert "app.js?v=hn-logo-2" in html


def test_karaoke_marks_the_cut_off_point_visibly() -> None:
    js = _read("karaoke.js")
    css = _read("karaoke.css")
    assert "markInterrupted" in js
    assert "startTrack" in js  # overlapping lines can both highlight
    assert "is-unspoken" in js
    assert ".karaoke-word.is-unspoken" in css
    assert ".karaoke-interrupted::after" in css
    assert "cut off" in css


def test_conversation_ui_names_no_model_or_provider() -> None:
    for name in ("conversation.js", "overlap-player.js"):
        text = _read(name)
        assert "ElevenLabs" not in text
        assert "elevenlabs" not in text.lower().replace("no model or provider", "")
