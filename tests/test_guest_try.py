"""Guest trial, lean homepage, and public example transcripts."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api import app

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND = REPO_ROOT / "frontend"
WORKER = REPO_ROOT / "deploy" / "cloudflare" / "src"

PROVIDER_OR_MODEL_NAMES = (
    "elevenlabs",
    "openai",
    "gpt-oss",
    "llama",
    "gemma",
    "deepseek",
    "qwen",
    "glm-",
    "claude",
    "workers ai",
)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def client():
    # The public pages are static files; no model load is needed.
    return TestClient(app)


def test_homepage_hero_is_mark_headline_sentence_and_try(client):
    html = client.get("/").text
    hero = html.split('class="landing-hero"', 1)[1].split('class="landing-body"', 1)[0]
    assert 'class="hn-mark hn-mark-hero"' in hero
    assert 'id="landing-title"' in hero
    assert "Two minds. Three ways to think." in hero
    assert "Henad™ and Nous answer the same question" in hero
    assert 'class="btn primary landing-try"' in hero
    assert ">Try it</a>" in hero
    assert 'id="landing-composer"' not in hero
    assert 'id="mode-demo"' not in hero
    assert "landing-chips" not in hero
    # The fire HN logo stays; no coil logo and no provider/model names.
    assert "/assets/brand/hn-monogram.webp" in html
    lowered = html.lower()
    for name in PROVIDER_OR_MODEL_NAMES:
        assert name not in lowered


def test_homepage_demo_makes_no_live_call(client):
    html = client.get("/").text
    demo = html.index('id="mode-demo"')
    body = html.index('class="landing-body"')
    assert demo > body, "the mode demo sits below the fold, after the lean hero"
    for mode in ("independent", "debate", "synthesis"):
        assert f'data-demo-tab="{mode}"' in html
        assert f'data-demo-panel="{mode}"' in html
    assert "6.9% car loan" in html
    assert "Henad™" in html and "Nous" in html
    assert "Fictional example" in html
    assert "no live call" in html
    assert "/assets/mode-demo.js" in html
    js = client.get("/assets/mode-demo.js").text
    assert "fetch(" not in js
    assert "/agent/chat" not in js


def test_homepage_is_lean_and_presets_and_tools_moved(client):
    html = client.get("/").text
    landing_body = html[html.index('class="landing-body"') :]
    assert 'class="preset-list"' not in landing_body
    assert (
        "Ten presets reuse that same engine, with different roles:" not in landing_body
    )
    for preset_item in (
        "<li>Debate Room</li>",
        "<li>Prediction Challenge</li>",
        "<li>The Final Verdict</li>",
    ):
        assert preset_item not in landing_body
    assert 'href="/tools"' in html
    assert 'href="/examples"' in html
    assert 'href="/questions"' in html
    assert 'href="/pricing"' in html
    # Homepage keeps two example questions; the rest moved to /questions.
    examples = landing_body.split('id="examples"', 1)[1].split('id="how"', 1)[0]
    assert examples.count("<li>") == 2
    assert "Review this function" not in examples
    assert "WordPress admin" not in examples
    # How it works is a single line; pricing shows names plus a details link.
    how = landing_body.split('id="how"', 1)[1].split('id="home-pricing"', 1)[0]
    assert "how-steps" not in how
    assert "How it works:" in how
    pricing = landing_body.split('id="home-pricing"', 1)[1].split('id="developers"', 1)[
        0
    ]
    assert "Free" in pricing and "Henad Plus" in pricing and "Henad Pro" in pricing
    assert "See details" in pricing
    assert "$9 a month" not in pricing
    assert "price-card" not in pricing
    # Guest try copy stayed on the homepage, below the fold.
    assert "3 free text messages" in html


def test_questions_and_pricing_pages_keep_the_moved_copy(client):
    questions = client.get("/questions")
    assert questions.status_code == 200
    qhtml = questions.text
    for snippet in (
        "Should I pay off a 6.9% car loan early",
        "Review this function",
        "banned cars downtown",
        "WordPress admin",
        "weather in Chicago tonight",
        "weekly sales CSV",
    ):
        assert snippet in qhtml
    pricing = client.get("/pricing")
    assert pricing.status_code == 200
    phtml = pricing.text
    assert "Free" in phtml and "Henad Plus" in phtml and "Henad Pro" in phtml
    assert "$9 a month" in phtml
    assert "$19 a month" in phtml
    assert "5,000 characters of voice" in phtml
    assert "60,000 characters" in phtml
    assert "150,000 characters" in phtml
    sitemap = client.get("/sitemap.xml").text
    assert "/questions" in sitemap
    assert "/pricing" in sitemap


def test_tools_page_keeps_presets_and_heavy_tools(client):
    page = client.get("/tools")
    assert page.status_code == 200
    html = page.text
    for preset in (
        "Debate Room",
        "Investigator vs Analyst",
        "Prediction Challenge",
        "Security Investigator",
        "Developer vs Code Reviewer",
        "Research Team",
        "What-If Engine",
        "Early Warning System",
        "Two-Person Conversation",
        "The Final Verdict",
    ):
        assert preset in html
    for tool in (
        "Forecasting",
        "CSV training",
        "Simulations and what-ifs",
        "Live data",
        "Image and chart analysis",
    ):
        assert tool in html
    assert "chat-mode menu" in html


def test_public_example_transcripts(client):
    index = client.get("/examples")
    assert index.status_code == 200
    for slug in (
        "debate-car-loan-or-invest",
        "synthesis-downtown-car-ban",
        "independent-move-for-pay",
    ):
        assert f"/examples/{slug}" in index.text

    debate = client.get("/examples/debate-car-loan-or-invest")
    assert debate.status_code == 200
    assert "Locked first takes" in debate.text
    assert "Final position" in debate.text
    assert "No winner" in debate.text or "No winner was declared" in debate.text

    synthesis = client.get("/examples/synthesis-downtown-car-ban")
    assert synthesis.status_code == 200
    assert "One combined result" in synthesis.text
    assert "Still split on" in synthesis.text

    independent = client.get("/examples/independent-move-for-pay")
    assert independent.status_code == 200
    assert "without seeing each other" in independent.text

    for page in (debate, synthesis, independent):
        assert "fictional example" in page.text.lower()
        assert 'rel="canonical"' in page.text
        assert 'name="description"' in page.text
        assert "/app" in page.text
        for name in PROVIDER_OR_MODEL_NAMES:
            assert name not in page.text.lower()
    assert client.get("/examples/nope").status_code == 404
    assert client.get("/robots.txt").status_code == 200
    sitemap = client.get("/sitemap.xml")
    assert sitemap.status_code == 200
    assert "/examples/debate-car-loan-or-invest" in sitemap.text


def test_guest_flow_is_wired_in_app_and_worker():
    app_js = _read(FRONTEND / "app.js")
    assert 'fetchJson("/agent/guest/status")' in app_js
    assert "enterGuestApp" in app_js
    assert "guest-prompt" in app_js
    assert "used your 3 free messages" in _read(FRONTEND / "index.html")
    # Guests must not bypass the count through the live fallback.
    assert "guestSignupError" in app_js
    assert "Never bypass the guest count" in app_js

    guest_ts = _read(WORKER / "agent" / "guest.ts")
    assert "GUEST_FREE_MESSAGES = 3" in guest_ts
    assert "guest-device:" in guest_ts
    assert "guest-global" in guest_ts
    assert "NEURAL_FORGE_GUEST_DAILY_MESSAGES" in guest_ts

    handle_ts = _read(WORKER / "agent" / "handle.ts")
    assert "reserveGuestMessage" in handle_ts
    assert "resolveLiteModels(env)" in handle_ts, "guests take the cheapest text lane"
    gate_ts = _read(WORKER / "auth" / "gate.ts")
    assert 'pathname === "/agent/guest/status"' in gate_ts
    # Voice routes stay account-only: nothing voice-shaped became public.
    assert '"/voice/speak"' not in gate_ts
