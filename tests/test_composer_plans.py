"""Contracts for the Grok-style composer, plans popup, My model, and meters."""

from __future__ import annotations

import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def test_composer_has_fast_expert_dictation_talk_and_plus_menu():
    html = _read("index.html")
    for marker in (
        'id="reply-mode-fast"',
        'id="reply-mode-expert"',
        'id="dictate-btn"',
        'aria-label="Dictate into the chat box"',
        'id="talk-toggle"',
        'class="talk-bars"',
        'id="plus-menu"',
        'id="get-premium-btn"',
        "Get Premium",
        'aria-label="Open more actions"',
        # The old clutter now lives inside the plus menu.
        'id="attach-image-btn"',
        'id="chat-mode-btn"',
        'id="tools-menu"',
    ):
        assert marker in html, marker
    app = _read("app.js")
    assert "reply_mode: selectedReplyMode()" in app
    assert "speechRecognitionCtor()" in app
    assert "startDictation" in app
    assert '"/assets/talk-on.wav"' in app
    assert '"/assets/talk-off.wav"' in app


def test_talk_cue_assets_are_small_wavs():
    for name in ("talk-on.wav", "talk-off.wav"):
        path = FRONTEND / name
        assert path.is_file()
        assert path.stat().st_size < 32_768
        with wave.open(str(path)) as handle:
            assert handle.getnchannels() == 1
            assert handle.getframerate() == 22050
            assert handle.getnframes() > 1000


def test_plans_popup_lists_three_tiers_from_one_config_object():
    html = _read("index.html")
    app = _read("app.js")
    assert 'id="premium-modal"' in html
    assert "HENAD_PLANS" in app
    # Owner's current numbers: Free trial, Plus $9/60k, Pro $19/150k.
    assert "voice_chars: 5000" in app
    assert "price_usd: 9, monthly_chars: 60000" in app
    assert "price_usd: 19, monthly_chars: 150000" in app
    assert 'id="plan-pro-btn"' in html
    # Checkout stays the existing /voice/checkout flow; with #290 it names
    # the plan (plan_id) so Plus and Pro each get their own checkout.
    assert "startSubscribe" in app
    assert 'fetchJson("/voice/checkout", {' in app
    assert "planId ? { plan_id: planId } : {}" in app
    assert 'startSubscribe("plus")' in app
    assert 'startSubscribe("pro")' in app
    # The popup reads the server catalogue from /voice/status when present.
    assert "function premiumPlan(id)" in app


def test_personal_model_is_badged_switchable_and_resettable():
    html = _read("index.html")
    app = _read("app.js")
    for marker in (
        'id="personal-model-bar"',
        'id="personal-model-box"',
        'id="personal-model-reset"',
        'id="reset-model-modal"',
        'id="reset-model-confirm"',
        "Back to Henad™ &amp; Nous",
    ):
        assert marker in html, marker
    assert '"/workspace/personal-model/reset"' in app
    assert "addPersonalModelReply" in app
    assert "personalModelActive()" in app
    assert "not Henad™ or Nous" in app


def test_speaking_meter_is_per_host_and_analyser_driven():
    app = _read("app.js")
    player = _read("overlap-player.js")
    css = _read("styles.css")
    assert "voice-meter-${id}" in app and "voice-meter-shape" in app
    assert "createAnalyser" in player and "analyserFor" in player
    assert "createMediaElementSource" in app
    assert "getByteTimeDomainData" in app and "getByteFrequencyData" in app
    assert "prefersReducedMotion" in app
    assert ".voice-meter-henad" in css and "#f0c27a" in css  # Henad amber diamond
    assert ".voice-meter-cohost" in css and "#e8a0b8" in css  # Nous rose ring
    assert ".is-talking .voice-meter-henad.is-synth" in css


def test_talking_shapes_always_visible_on_every_host_reply():
    import re

    app = _read("app.js")
    css = _read("styles.css")
    html = _read("index.html")
    # Shape box is visible at rest (no display: none) and bigger than the old 11-13px.
    meter_rule = css.split(".voice-meter {", 1)[1].split("}", 1)[0]
    assert "display: none" not in meter_rule
    assert "width: 28px" in meter_rule
    henad = css.split(".voice-meter-henad .voice-meter-shape {", 1)[1].split("}", 1)[0]
    assert "width: 16px" in henad
    nous = css.split(".voice-meter-cohost .voice-meter-shape {", 1)[1].split("}", 1)[0]
    assert "width: 20px" in nous
    # Plain single-host replies get the host's shape too, and can be marked talking.
    add_reply = app.split("function addReply(", 1)[1].split("\nfunction ", 1)[0]
    assert "hostMeter(host)" in add_reply and "host-reply" in add_reply
    assert ".host-reply.is-talking" in app
    # Lively motion while replying (is-speaking) or a clip plays without an analyser.
    assert ".is-speaking .voice-meter-henad .voice-meter-shape" in css
    assert ".is-speaking .voice-meter-cohost .voice-meter-dot" in css
    assert '"is-synth"' in app and "@keyframes vm-henad-pulse" in css
    # meterLevel(null) returns a level object so .toFixed() never crashes.
    assert re.search(r"if \(!analyser\) return \{ amp: 0, freq: 0 \};", app)
    assert "if (!analyser) return 0;" not in app
    # Reduced motion: animations off.
    reduced = css.split("@keyframes vm-nous-orbit", 1)[1]
    assert (
        "prefers-reduced-motion: reduce" in reduced
        and "animation: none !important" in reduced
    )
    # Cache-bust bumped for changed assets.
    assert "app.js?v=hn-shader-1" in html and "styles.css?v=shapes-1" in html


def test_train_area_is_calm_and_type_is_smaller():
    css = _read("styles.css")
    assert "html { font-size: 15px; }" in css
    assert "#chat-input" in css and "font-size: 16px" in css
    calm = css.split("Calm train-the-model area", 1)[1]
    assert "animation: none !important" in calm
    assert "#ws-panel-train" in calm
