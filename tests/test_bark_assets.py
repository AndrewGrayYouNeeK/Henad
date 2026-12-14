"""Bundled out-of-allowance bark clips and skits, and how the page wires them in."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"


def test_bark_clips_are_small_and_each_host_has_a_set():
    clips = sorted((FRONTEND / "barks").glob("*.mp3"))
    names = [clip.name for clip in clips]
    assert [n for n in names if n.startswith("henad-")] == [
        f"henad-{i}.mp3" for i in range(1, 6)
    ]
    assert [n for n in names if n.startswith("nous-")] == [
        f"nous-{i}.mp3" for i in range(1, 6)
    ]
    for clip in clips:
        assert 500 < clip.stat().st_size < 30_000, clip.name
    sources = (FRONTEND / "barks" / "SOURCES.md").read_text(encoding="utf-8")
    assert "CC0" in sources and "opengameart.org" in sources


def test_skits_are_bundled_and_match_the_page_manifest():
    script = (FRONTEND / "bark-voice.js").read_text(encoding="utf-8")
    files = sorted((FRONTEND / "skits").glob("skit-*.mp3"))
    assert [f.name for f in files] == [f"skit-{i}.mp3" for i in range(1, 5)]
    for skit in files:
        assert skit.stat().st_size < 60_000, skit.name
        assert f'file: "{skit.name}"' in script


def test_page_loads_bark_voice_before_the_app_and_never_voices_barks_with_tts():
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    assert "/assets/bark-voice.js?v=bark-1" in html
    assert html.index("/assets/bark-voice.js") < html.index("/assets/app.js")
    assert html.index("/assets/overlap-player.js") < html.index("/assets/bark-voice.js")
    script = (FRONTEND / "bark-voice.js").read_text(encoding="utf-8")
    assert "/voice/speak" not in script
    app = (FRONTEND / "app.js").read_text(encoding="utf-8")
    assert '"/voice/degraded"' in app
    assert "playDegradedChunk" in app
    assert "finishVoiceChunk" in app


def test_degraded_migration_matches_the_schema():
    schema = (ROOT / "src" / "voice" / "degraded_schema.sql").read_text(
        encoding="utf-8"
    )
    migration = (
        ROOT / "deploy" / "cloudflare" / "migrations" / "0035_voice_degraded.sql"
    ).read_text(encoding="utf-8")
    assert schema == migration
    assert "voice_degraded_units" in schema
