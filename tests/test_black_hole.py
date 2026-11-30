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
    # Every lockup, including the app greeting, uses the layered black hole in the O.
    assert html.count("nous-o-core") >= 6
    assert html.count("nous-o-wrap") == html.count("nous-o-core")
    assert 'class="duo-lockup greeting-wordmark"' in html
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
        ".landing-top .duo-lockup .henad-name,\n"
        ".sidebar-logo .duo-lockup .henad-name"
    )
    idx = css.find(needle)
    assert idx != -1
    assert "padding-right: 0.65em" in css[idx : idx + 220]

