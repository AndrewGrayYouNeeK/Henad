"""Hidden bong Easter egg: procedural sound, frontend hooks, command-only wiring."""

from __future__ import annotations

import wave

from src.utils.paths import REPO_ROOT

FRONTEND = REPO_ROOT / "frontend"
APP_JS = FRONTEND / "app.js"
BONG_JS = FRONTEND / "bong.js"
WAV = FRONTEND / "bong-hit.wav"
INDEX = FRONTEND / "index.html"


def test_bong_hit_wav_is_layered_pcm() -> None:
    assert WAV.is_file()
    with wave.open(str(WAV), "rb") as handle:
        assert handle.getnchannels() == 1
        assert handle.getsampwidth() == 2
        assert handle.getframerate() == 22050
        frames = handle.getnframes()
        duration = frames / handle.getframerate()
        assert 2.0 <= duration <= 3.5
        raw = handle.readframes(frames)
    # Not silence: the gurgle, inhale, and cough layers leave real energy.
    samples = memoryview(raw).cast("h")
    peak = max(abs(int(sample)) for sample in samples)
    assert peak > 4000


def test_frontend_plays_sound_and_rasps_only_from_server_state() -> None:
    html = INDEX.read_text(encoding="utf-8")
    app = APP_JS.read_text(encoding="utf-8")
    bong = BONG_JS.read_text(encoding="utf-8")
    assert "/assets/bong.js" in html
    assert "HenadBong.noteState" in app
    assert "HenadBong.playHit" in app
    assert "HenadBong.prepareClip" in app
    assert "playbackRateFor" in app
    talk_stream = app.split("async function consumeTalkStream", 1)[1].split(
        "async function ", 1
    )[0]
    assert "HenadBong.noteState" in talk_stream
    assert "HenadBong.playHit" in talk_stream
    assert 'entry.stage === "bong_hit"' in talk_stream
    assert "bong-hit.wav" in bong
    assert "createWaveShaper" in bong
    assert "OfflineAudioContext" in bong
    # Default talk pace stays natural; the slower rate is applied only after a hit.
    assert "const TALK_PLAYBACK_RATE = 1.0;" in app
