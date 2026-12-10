"""Karaoke voice highlighting: frontend contracts.

While a host speaks, the current word is highlighted in that host's colour,
the view follows the voice, and a manual scroll pauses following behind a
Follow voice button. Timing is requested on the same synthesis call.
"""

from __future__ import annotations

from src.utils.paths import REPO_ROOT

FRONTEND = REPO_ROOT / "frontend"


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def test_karaoke_assets_are_loaded_for_the_app() -> None:
    html = _read("index.html")
    assert "/assets/karaoke.css" in html
    assert "/assets/karaoke.js" in html
    # karaoke.js must load before app.js uses window.HenadKaraoke.
    assert html.index("/assets/karaoke.js") < html.index("/assets/app.js")


def test_speech_requests_timing_on_the_same_call() -> None:
    app = _read("app.js")
    assert "timestamps: true" in app
    assert "audio_base64" in app
    assert "startVoiceHighlight" in app
    assert "clearVoiceHighlight" in app
    # Stopping clears; highlighting wraps the one shared playback path.
    assert "clearVoiceHighlight();\n  const audio = talk.audio;" in app


def test_karaoke_highlights_both_hosts_in_their_own_colours() -> None:
    css = _read("karaoke.css")
    js = _read("karaoke.js")
    assert ".karaoke-host-henad .karaoke-word.is-current" in css
    assert ".karaoke-host-cohost .karaoke-word.is-current" in css
    assert ".karaoke-word.is-read" in css
    assert "255, 176, 84" in css  # Henad amber
    assert "255, 122, 192" in css  # Nous rose
    assert 'voice === "female" ? "cohost" : "henad"' in _read("app.js")
    assert "wordsFromAlignment" in js
    assert "estimatedWordTimings" in js


def test_voice_following_scroll_pauses_for_manual_scroll() -> None:
    js = _read("karaoke.js")
    assert "Follow voice" in js
    assert "karaoke-follow-voice" in js
    assert '"wheel"' in js and '"touchmove"' in js
    assert "prefers-reduced-motion: reduce" in js
    assert "scrollIntoView" in js
    assert 'reducedMotion() ? "auto" : "smooth"' in js
    css = _read("karaoke.css")
    assert "prefers-reduced-motion: reduce" in css
    assert ".karaoke-follow-btn" in css


def test_pause_keeps_highlight_and_end_clears_it() -> None:
    js = _read("karaoke.js")
    # The pause branch freezes the loop without unwrapping the words.
    pause_branch = js[js.index("state.onPause = () =>") :]
    assert "cancelLoop(state)" in pause_branch[:400]
    assert "unwrap" not in pause_branch[:400]
    assert 'addEventListener("ended", state.onEnded)' in js
    assert "if (active === state) clear();" in js


def test_karaoke_ui_names_no_model_or_provider() -> None:
    for name in ("karaoke.js", "karaoke.css"):
        text = _read(name)
        assert "ElevenLabs" not in text
        assert "elevenlabs" not in text.lower().replace("no model or provider", "")
