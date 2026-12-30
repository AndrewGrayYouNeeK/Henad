"""Source contracts for the guest-experience fixes (counter, voice panel, anchors, mode label)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
NODE = shutil.which("node")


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


def test_guest_app_binds_the_orb_stage_and_history():
    app = _read("app.js")
    guest = _body(app, "function enterGuestApp()", "\n}\n")
    signed = _body(app, "function enterApp()", "\n}\n")
    shared = _body(app, "function enterSharedApp()", "\n}\n")
    bind = _body(app, "function bindOrbStage()", "\n}\n")
    orbs = _read("orbs.js")
    html = _read("index.html")
    # Guests and signed-in users share one orb-stage setup path.
    assert "enterSharedApp()" in guest
    assert "enterSharedApp()" in signed
    assert "bindOrbStage()" in shared
    # bindOrbStage is safe to call twice: mount once, then only resize.
    assert "if (orbStageBound) return;" in bind
    assert "if (!window.henadOrbView && canvas" in bind
    assert "sizeOrbCanvas()" in bind
    # History on the orb stage opens the overlay that holds the saved conversation.
    assert 'getElementById("orb-history")' in bind
    assert 'getElementById("history-overlay")' in bind
    assert "slot.append(log)" in bind
    assert 'id="orb-history"' in html
    assert 'id="history-overlay"' in html
    assert 'id="orb-canvas"' in html
    # Canvas bitmap follows the stage on init and on later resizes.
    assert "function sizeOrbCanvas()" in app
    assert "resize()" in orbs
    assert 'addEventListener("resize", resize)' in orbs
    assert "requestAnimationFrame(resize)" in orbs


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_guest_orb_canvas_sizes_to_the_stage_on_init_and_resize():
    script = r"""
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync(process.env.ORBS_JS, "utf8");
function makeCanvas(cssW, cssH) {
  return {
    width: 300,
    height: 150,
    parentElement: null,
    getBoundingClientRect() { return { width: cssW, height: cssH }; },
    closest(sel) { return sel === "#orb-stage" ? this.parentElement : null; },
    getContext() {
      return {
        setTransform() {}, fillRect() {}, drawImage() {}, save() {}, restore() {},
        translate() {}, rotate() {},
        createRadialGradient() { return { addColorStop() {} }; },
      };
    },
  };
}
const listeners = {};
const sandbox = {
  console, module: { exports: {} }, self: {},
  Image: function () {},
  document: { createElement() { return makeCanvas(32, 32); } },
  devicePixelRatio: 1,
  matchMedia() { return { matches: true }; },
  addEventListener(name, fn) { listeners[name] = fn; },
  removeEventListener() {},
  requestAnimationFrame() { return 1; },
  cancelAnimationFrame() {},
  ResizeObserver: function () { this.observe = () => {}; this.disconnect = () => {}; },
};
sandbox.exports = sandbox.module.exports;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);
const canvas = makeCanvas(390, 280);
canvas.parentElement = { getBoundingClientRect() { return { width: 390, height: 360 }; } };
const view = sandbox.module.exports.mount(canvas, { reducedMotion: true });
const init = { width: canvas.width, height: canvas.height };
canvas.getBoundingClientRect = () => ({ width: 1280, height: 560 });
listeners.resize();
const resized = { width: canvas.width, height: canvas.height };
view.stop();
console.log(JSON.stringify({ init, resized }));
"""
    env = os.environ.copy()
    env["ORBS_JS"] = str(FRONTEND / "orbs.js")
    result = subprocess.run(
        [NODE, "-e", script],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
        env=env,
    )
    data = json.loads(result.stdout.strip().splitlines()[-1])
    assert data["init"] == {"width": 390, "height": 280}
    assert data["resized"] == {"width": 1280, "height": 560}
    assert data["init"] != {"width": 300, "height": 150}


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
        "app.js?v=hn-logo-2",
        "dual.js?v=guest-1",
        "landing-home.css?v=home-7",
    ):
        assert asset in html
    assert "duo.css?v=order-1" in html
    assert "orbs.js?v=hn-logo-1" in html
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
