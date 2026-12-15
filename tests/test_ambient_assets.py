"""Bundled ambient room sounds and how the page wires them in."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
AMBIENT = FRONTEND / "ambient"
FORBIDDEN = [
    "matching patterns",
    "from the database",
    "by design",
    "generating tokens",
    "rule-based boundary",
]


def _manifest() -> list[tuple[str, str, int]]:
    script = (FRONTEND / "ambient-sounds.js").read_text(encoding="utf-8")
    return [
        (m.group(1), m.group(2), int(m.group(3)))
        for m in re.finditer(
            r'\{ id: "([a-z-]+)", file: "([a-z-]+\.mp3)", ms: (\d+) \}', script
        )
    ]


def test_every_listed_sound_exists_is_small_and_short():
    sounds = _manifest()
    assert 8 <= len(sounds) <= 12
    for _sound_id, file, ms in sounds:
        clip = AMBIENT / file
        assert clip.exists(), file
        assert 500 < clip.stat().st_size < 12_000, file
        assert ms <= 1500, file
    on_disk = sorted(p.name for p in AMBIENT.glob("*.mp3"))
    assert on_disk == sorted(file for _i, file, _m in sounds)


def test_every_sound_has_a_source_and_a_free_license():
    sources = (AMBIENT / "SOURCES.md").read_text(encoding="utf-8")
    assert "CC0" in sources and "opengameart.org" in sources
    for _sound_id, file, _ms in _manifest():
        assert file in sources, file


def test_page_loads_the_ambient_script_before_the_app_and_gates_it_on_real_voice():
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    assert "/assets/ambient-sounds.js?v=ambient-1" in html
    assert html.index("/assets/ambient-sounds.js") < html.index("/assets/app.js")
    app = (FRONTEND / "app.js").read_text(encoding="utf-8")
    # The room sound is only requested on the real-voice paths, never in the bark / skit path.
    assert "ambientBeforeTurn(unit, mine)" in app
    degraded = app[
        app.index("async function playDegradedChunk") : app.index(
            "async function speakVoiceChunkNow"
        )
    ]
    assert "ambient" not in degraded
    assert (
        "isGuest()"
        in app[
            app.index("async function ambientBeforeTurn") : app.index(
                "async function ambientBeforeTurn"
            )
            + 600
        ]
    )


def test_no_forbidden_phrases_in_the_new_files():
    files = [
        FRONTEND / "ambient-sounds.js",
        AMBIENT / "SOURCES.md",
        ROOT / "deploy" / "cloudflare" / "test" / "ambientSounds.test.ts",
    ]
    for path in files:
        text = path.read_text(encoding="utf-8").lower()
        for phrase in FORBIDDEN:
            assert phrase not in text, (path.name, phrase)
