"""The only black hole sits in the O of the old Nous logo; only its center moves."""

from fastapi.testclient import TestClient

from src.api import app


def test_one_wordmark_black_hole_and_no_second_hole() -> None:
    client = TestClient(app)
    html = client.get("/assets/index.html").text
    assert "/assets/black-hole.css" in html
    # The extra standalone hole above the wordmark is gone.
    assert 'class="bh"' not in html
    assert "bh-disk" not in html
    # The wordmark lockup is gone; the monogram is the on-page mark.
    # Nous's small icon is still the old-logo black hole, not a second hole.
    assert "nous-o-core" not in html
    assert 'class="duo-lockup"' not in html
    assert "/assets/brand/hn-monogram.webp" in html
    assert "/assets/brand/nous-symbol-256.webp" in html
    assert "henad-a-legs" not in html


def test_only_the_hole_center_spins_and_reduce_motion_is_static() -> None:
    client = TestClient(app)
    response = client.get("/assets/black-hole.css")
    assert response.status_code == 200
    css = response.text
    assert "bh-core-spin" in css
    assert ".nous-wordmark .nous-o-core" in css
    # Letterforms are styled in styles.css, not animated here.
    assert ".nou {" not in css
    assert "henad-a-legs" not in css
    assert "bh-shimmer" not in css
    assert "prefers-reduced-motion: reduce" in css
    # Reduce Motion is fully still (no leftover glow or spin).
    reduce_block = css.split("prefers-reduced-motion: reduce", 1)[1]
    assert "animation: none" in reduce_block


def test_compact_header_reserves_space_after_trademark() -> None:
    client = TestClient(app)
    css = client.get("/assets/styles.css").text
    # The ™ is width:0 so the stacked wordmark stays tight, but compact
    # one-line brands need room so the header reads "Henad™ and", not
    # "Henad™and".
    needle = (
        ".landing-top .duo-lockup .henad-name,\n.sidebar-logo .duo-lockup .henad-name"
    )
    idx = css.find(needle)
    assert idx != -1
    assert "padding-right: 0.65em" in css[idx : idx + 220]


def test_nous_uses_old_logo_black_hole_for_small_icons() -> None:
    """Nous's name avatar uses the old-logo black hole, not a CSS blob."""
    client = TestClient(app)
    html = client.get("/assets/index.html").text
    assert "/assets/brand/nous-symbol-256.webp" in html
    assert "nebula-core" not in html
    # Henad's coil / wordmark logo is not part of this change.
    assert "/assets/brand/henad-symbol-256.webp" not in html
    assert "henad-wordmark" not in html
    app_js = client.get("/assets/app.js").text
    assert "nebula-core" not in app_js
    # Small name glyphs are the host SVGs, not the photo avatars.
    css = client.get("/assets/duo.css").text
    assert "henad-host.svg" in css
    assert "nous-host.svg" in css
    assert "/assets/brand/henad-o.webp" not in app_js
    assert "/assets/brand/nous-symbol-256.webp" not in app_js
    assert "/assets/brand/henad-symbol-256.webp" not in app_js
    assert client.get("/assets/brand/henad-host.svg").status_code == 200
    assert client.get("/assets/brand/nous-host.svg").status_code == 200
    for size in (256, 512):
        png = client.get(f"/assets/brand/nous-symbol-{size}.png")
        webp = client.get(f"/assets/brand/nous-symbol-{size}.webp")
        assert png.status_code == 200
        assert webp.status_code == 200
        assert png.headers["content-type"].startswith("image/")
