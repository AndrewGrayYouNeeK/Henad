"""Test copy: WebGL flame (H) / plasma (N) edges on the host letters."""

from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


def _read(name: str) -> str:
    return (FRONTEND / name).read_text(encoding="utf-8")


def test_shader_script_is_loaded_before_app_js():
    html = _read("index.html")
    shader = html.index("/assets/host-shader-letters.js?v=hn-shader-1")
    app = html.index("/assets/app.js?v=hn-shader-1")
    assert shader < app
    assert "host-symbols.css?v=hn-shader-1" in html


def test_flame_and_plasma_shaders_are_original_code():
    js = _read("host-shader-letters.js")
    # One shader with a flame branch (Henad) and a plasma branch (Nous).
    assert "fireRamp" in js and "Plasma:" in js and "Flame:" in js
    # No Shadertoy or lygia code.
    lowered = js.lower()
    assert "shadertoy.com" not in lowered and "#include" not in lowered
    assert "no Shadertoy code, no lygia" in js


def test_letters_react_to_the_voice_meter_level():
    app = _read("app.js")
    js = _read("host-shader-letters.js")
    assert (
        "window.HenadShaderLetters.setLevel(hostId, level.amp, level.freq, !overlapAnalyser && !fallback)"
        in app
    )
    assert "window.HenadShaderLetters.clear()" in app
    assert "setLevel(host, amp, freq, synth)" in js
    # Idle letters settle to a low baseline; the speaking host flares.
    assert "float energy = 0.22 + uTalk * (0.25 + 0.75 * uAmp);" in js


def test_shader_letters_performance_guards():
    js = _read("host-shader-letters.js")
    assert "const MAX_DPR = 2;" in js
    assert "IntersectionObserver" in js
    assert "document.hidden" in js
    assert js.count("requestAnimationFrame(frame)") >= 1
    # One shared WebGL context for every letter.
    assert js.count('getContext("webgl"') == 1


def test_css_edges_stay_as_the_fallback():
    js = _read("host-shader-letters.js")
    css = _read("host-symbols.css")
    assert "prefers-reduced-motion: reduce" in js
    assert "webglcontextlost" in js
    # CSS edges are only switched off once a canvas is attached.
    assert ".host-symbol.has-shader-edges > .host-glyph" in css
    assert "host-fire-flicker" in css and "host-plasma-flicker" in css
    tail = css.split("host-shader-letters.js", 1)[1]
    assert "prefers-reduced-motion: reduce" in tail
    # Letter colours unchanged.
    assert "color: #ffb054;" in css and "color: #c9a6ff;" in css
