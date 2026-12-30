"""Source contracts for the guest-experience fixes (counter, voice panel, anchors, mode label)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def _body(source: str, start: str, end: str) -> str:
    return source.split(start, 1)[1].split(end, 1)[0]


def test_guest_counter_ignores_stale_status_and_reads_reply_header():
    app = _read("app.js")
    refresh = _body(app, "async function refreshGuestStatus()", "\n}\n")
    # Skipped during owner preview; a status read that began before a send is dropped.
    assert "if (state.preview) return;" in refresh
    assert "const sentBefore = guestSendCount;" in refresh
    assert "guestSendCount === sentBefore" in refresh
    # Every guest send is counted, and the server count is re-read after each reply.
    assert re.search(r"guestSendCount \+= 1;\s+if \(guest\.remaining != null\)", app)
    assert "if (isGuest() && !state.preview) refreshGuestStatus()" in app
    # The streamed reply's X-Henad-Guest-Remaining header updates the banner at once.
    assert 'response.headers.get("X-Henad-Guest-Remaining")' in app
    ask = app.split("async function askLive(", 1)[1]
    assert ask.index("applyGuestRemainingHeader(response);") < ask.index(
        "consumeDuoStream(response)"
    )
    helper = _body(app, "function applyGuestRemainingHeader(", "\n}\n")
    assert "state.preview" in helper


def test_guest_app_loads_the_voice_panel():
    app = _read("app.js")
    enter = _body(app, "function enterGuestApp()", "\n}\n")
    assert "refreshVoiceStatus()" in enter
    # The signed-out status carries the "create a free account" note and the plans.
    assert "Create a free account to hear Henad." in app


def test_pricing_anchor_clears_the_sticky_header():
    css = _read("landing-home.css")
    assert re.search(r"\.home-section\[id\]\s*\{\s*scroll-margin-top:\s*\d+px;", css)
    assert 'id="home-pricing"' in _read("index.html")


def test_mode_pick_updates_the_trigger_label_immediately():
    dual = _read("dual.js")
    render = _body(dual, "function renderPicker()", "function linked(")
    assert "updateComposerModeChip();" in render
    # The picked key is what goes in the request body.
    assert (
        'if (current === "collaborative" || current === "debate" || current === "synthesis") return { dual: current };'
        in dual
    )
    assert "window.henadDual.payload()" in _read("app.js")


def test_changed_assets_are_cache_busted():
    html = _read("index.html")
    for asset in (
        "app.js?v=debate-8",
        "dual.js?v=guest-1",
        "landing-home.css?v=home-7",
    ):
        assert asset in html
    assert "duo.css?v=order-1" in html
    assert "orbs.js?v=orbs-18" in html
    assert "dual.js?v=guest-1-voice" in html


def test_dual_first_takes_stay_in_arrival_order():
    dual = _read("dual.js")
    add_initial = _body(dual, "const addInitial = (m) => {", "const addRoundMessage")
    assert "spoken.push(entry);" in add_initial
    assert "spoken.unshift" not in add_initial
    assert "box.append(card);" in add_initial
    assert "box.prepend(card)" not in add_initial
    add_round = _body(
        dual, "const addRoundMessage = (m) => {", "const notice = (text) => {"
    )
    assert "spoken.push(spokenEntry);" in add_round
    assert "r.body.append(row);" in add_round
