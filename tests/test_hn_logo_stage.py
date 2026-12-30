"""The /app stage uses the regular HN lockup, keyed onto the app background."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
NODE = shutil.which("node")


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def test_stage_uses_the_regular_keyed_logo_not_lettered_balls():
    orbs = _read("orbs.js")
    css = _read("orbs.css")
    html = _read("index.html")
    assert "hn-logo.webp" in orbs
    assert "hn-mask.webp" in orbs
    assert "henad-ball.webp" not in orbs
    assert "nous-ball.webp" not in orbs
    assert "stage-arms.webp" not in orbs
    assert "background: transparent" in css
    assert "background: #000" not in css
    assert 'id="orb-canvas"' in html
    assert (FRONTEND / "brand" / "orbs" / "hn-logo.webp").is_file()
    assert (FRONTEND / "brand" / "orbs" / "hn-mask.webp").is_file()
    assert (FRONTEND / "brand" / "hn-monogram.webp").is_file()


def test_voice_analysis_reads_amplitude_and_frequency():
    orbs = _read("orbs.js")
    player = _read("overlap-player.js")
    app = _read("app.js")
    assert "getByteTimeDomainData" in orbs
    assert "getByteFrequencyData" in orbs
    assert "pitchFromTimeDomain" in orbs
    assert "bandsFromFrequency" in orbs
    assert "uHenadBass" in orbs and "uHenadTreble" in orbs
    assert "uNousBass" in orbs and "uNousTreble" in orbs
    assert "fftSize = 2048" in player
    assert "__orbDebugVoice" in app
    # Guest and signed-in init from the previous stage fix stays in place.
    assert "function enterSharedApp()" in app
    assert "bindOrbStage()" in app


def test_keyed_logo_keeps_a_dark_hole_and_clears_the_plate():
    image_mod = pytest.importorskip("PIL.Image")
    logo = image_mod.open(FRONTEND / "brand" / "orbs" / "hn-logo.webp").convert("RGBA")
    pixels = logo.load()
    width, height = logo.size
    assert (width, height) == (822, 651)
    # Corners are the old black plate: they must be transparent.
    for x, y in ((2, 2), (width - 3, 2), (2, height - 3), (width - 3, height - 3)):
        assert pixels[x, y][3] < 8
    # The event horizon stays dark and opaque so the hole still reads as a hole.
    core = pixels[410, 327]
    assert core[3] > 240
    assert max(core[0], core[1], core[2]) < 20


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_voice_feature_helpers_run_in_node():
    script = r"""
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync(process.env.ORBS_JS, "utf8");
const sandbox = { console, module: { exports: {} }, self: {} };
sandbox.exports = sandbox.module.exports;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);
const api = sandbox.module.exports;
const silent = new Uint8Array(256).fill(128);
const loud = new Uint8Array(256);
for (let i = 0; i < loud.length; i += 1) loud[i] = 128 + Math.round(Math.sin(i / 4) * 90);
const freq = new Uint8Array(128);
for (let i = 1; i < 3; i += 1) freq[i] = 200;
const bands = api.bandsFromFrequency(freq, 48000, 256);
console.log(JSON.stringify({
  silent: api.rmsFromTimeDomain(silent),
  loud: api.rmsFromTimeDomain(loud),
  pitch: api.pitchFromTimeDomain(loud, 48000),
  bands,
  urls: api.LAYER_URLS,
}));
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
    assert data["silent"] == 0
    assert data["loud"] > 0.3
    assert data["bands"]["bass"] > 0
    assert "hn-logo.webp" in data["urls"]["logo"]
    assert "hn-mask.webp" in data["urls"]["mask"]
