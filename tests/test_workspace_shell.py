"""Accessible Nous wordmark, chat-mode menu, and the tabbed workspace."""

from pathlib import Path

from fastapi.testclient import TestClient

from src.api import app

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


def test_hn_monogram_is_the_visible_brand_mark() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    docs = (FRONTEND / "docs.html").read_text(encoding="utf-8")
    for page in (html, docs):
        assert "/assets/brand/hn-monogram-header.webp" in page
        assert 'class="hn-names' in page
        assert "Henad™" in page
        assert "Nous" in page
        assert 'class="duo-lockup"' not in page
        assert 'class="nous-wordmark-visual"' not in page
        assert '<span class="sr-only">Nous</span>' not in page
    assert "/assets/brand/hn-monogram.webp" in html
    # Landing and sign-in keep the hero mark; the empty chat has no picture.
    assert html.count('class="hn-mark hn-mark-hero"') == 2
    greeting = html.split('id="empty-greeting"', 1)[1].split('id="chat-log"', 1)[0]
    assert "hn-mark-hero" not in greeting
    assert html.count('class="hn-names') >= 3
    assert 'id="landing-title"' in html
    assert 'id="empty-greeting"' in html


def test_wordmark_letters_are_css_content_not_dom_text() -> None:
    css = (FRONTEND / "styles.css").read_text(encoding="utf-8")
    assert '.nous-wordmark .nou-n::before { content: "N"; }' in css
    assert '.nous-wordmark .nou-u::before { content: "U"; }' in css
    assert ".visually-hidden,\n.sr-only" in css


def test_unhinged_and_host_picker_live_in_chat_mode_menu() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    assert 'id="chat-mode-btn"' in html
    assert 'aria-controls="chat-mode-menu"' in html
    start = html.find('id="chat-mode-menu"')
    toggle = html.find('id="unhinged-toggle"', start)
    assert start != -1 and toggle != -1
    menu = html[start : toggle + 200]
    assert 'id="host-picker"' in menu
    assert 'id="unhinged-toggle"' in menu
    assert html.find('id="host-picker"') > start
    toggle = html.split('id="unhinged-toggle"', 1)[1].split("</button>", 1)[0]
    assert 'role="switch"' in toggle
    assert 'aria-checked="false"' in toggle
    assert "Unhinged off" in toggle


def test_workspace_has_four_accessible_tabs_and_keeps_tool_ids() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    assert 'id="workspace-board"' in html
    assert 'role="tablist"' in html
    for tab in ("forecast", "simulate", "analyze", "train"):
        assert f'id="ws-tab-{tab}"' in html
        assert 'role="tab"' in html
        assert f'id="ws-panel-{tab}"' in html
        assert 'role="tabpanel"' in html
    for view in (
        "forecast",
        "diffusion",
        "why",
        "evaluation",
        "simulator",
        "what-if",
        "regimes",
        "pca",
        "train",
        "jepa",
        "world-encoder",
        "workspace",
        "alerts",
        "reports",
        "synthetic",
        "about",
        "multimodal",
    ):
        assert f'data-tool-view="{view}"' in html
    assert 'id="load-sample-csv-btn"' in html
    assert "Load sample CSV" in html
    assert 'id="synthetic-advanced"' in html
    assert "this Simulate tab can be dropped" not in html
    assert "Andrew’s request" not in html
    assert "Preview only:" not in html
    js = (FRONTEND / "app.js").read_text(encoding="utf-8")
    assert "function openWorkspaceTab" in js
    assert "WORKSPACE_TABS" in js
    assert "applySimPreset" in js


def test_workspace_shell_is_served() -> None:
    client = TestClient(app)
    html = client.get("/assets/index.html").text
    assert 'id="workspace-board"' in html
    assert 'class="hn-names' in html
    assert "Henad™" in html
    assert "/assets/brand/hn-monogram.webp" in html
    assert "/assets/brand/hn-monogram-header.webp" in html
    css = client.get("/assets/styles.css").text
    assert ".workspace-tablist" in css
    assert ".chat-mode-menu" in css
    assert '#main-stage[data-view="chat"] .workspace-board .tool-view' in css


def test_grok_style_shell_fits_one_screen_with_tools_in_a_drawer() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    css = (FRONTEND / "layout-grok.css").read_text(encoding="utf-8")
    js = (FRONTEND / "app.js").read_text(encoding="utf-8")
    lab = (FRONTEND / "dual-lab.js").read_text(encoding="utf-8")
    # The layout sheet loads last, after every other stylesheet.
    links = [
        line
        for line in html.splitlines()
        if 'rel="stylesheet"' in line and "/assets/" in line
    ]
    assert "/assets/orbs.css" in links[-1]
    assert any("/assets/layout-grok.css" in line for line in links)
    # The workspace board lives in the Tools drawer, not beside the chat.
    panel = html.split('id="panel-right"', 1)[1].split("</aside>", 1)[0]
    assert 'id="workspace-board"' in panel
    main = html.split('id="main-stage"', 1)[1].split("</main>", 1)[0]
    assert 'id="workspace-board"' not in main
    # Picking a workspace tool opens the drawer; Esc closes it.
    assert "function openToolsDrawer" in js
    assert (
        js.split("function openWorkspaceTab", 1)[1]
        .split("\n}", 1)[0]
        .count("openToolsDrawer()")
        == 1
    )
    assert 'event.key !== "Escape"' in js
    # One viewport, pinned composer, safe-area padding, no page scroll.
    assert "100dvh" in css
    assert "body.auth-in {" in css and "overflow: hidden;" in css
    assert "env(safe-area-inset-bottom" in css
    assert "body.panel-right-collapsed .panel-right" in css
    assert "translateY(105%)" in css  # phone bottom sheet
    # Mode, hosts and Fast/Expert sit in a compact row above the input.
    form = html.split('id="chat-form"', 1)[1].split("</form>", 1)[0]
    meta = form.split('id="composer-meta"', 1)[1].split('class="composer-row"', 1)[0]
    assert 'id="chat-mode-btn"' in meta
    assert 'id="reply-mode-fast"' in meta
    assert 'id="reply-mode-expert"' in meta
    # Slim, dismissible guest bar; legal line lives in the left menu.
    assert 'id="guest-banner-dismiss"' in html
    assert "henadGuestBannerDismissed" in js
    sidebar = html.split('id="sidebar"', 1)[1].split("</aside>", 1)[0]
    assert 'class="site-legal app-legal"' in sidebar
    # The Dual Thinking demo card goes to the Tools drawer, not the empty chat.
    assert 'getElementById("panel-right-labs")' in lab
    assert 'id="panel-right-labs"' in panel


def test_clean_two_host_layout_contracts() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    duo = (FRONTEND / "duo.css").read_text(encoding="utf-8")
    dual_css = (FRONTEND / "dual.css").read_text(encoding="utf-8")
    dual_js = (FRONTEND / "dual.js").read_text(encoding="utf-8")
    app_js = (FRONTEND / "app.js").read_text(encoding="utf-8")
    layout_css = (FRONTEND / "layout-grok.css").read_text(encoding="utf-8")

    # Thin top bar: Logo/Home left, Tools / History / Account right.
    assert 'id="app-topbar"' in html
    assert 'id="topbar-history-btn"' in html
    assert 'id="topbar-account-btn"' in html
    assert ".app-topbar" in layout_css

    # Elevated color-coded current-mode banner above the conversation area.
    assert 'id="mode-banner"' in html
    assert "function updateModeBanner" in app_js
    assert '.mode-banner[data-mode="debate"]' in layout_css

    # Prominent 3-mode segmented pill + tucked Presets popover in the composer.
    assert 'id="primary-mode-bar"' in html
    assert 'data-dual-mode="independent"' in html
    assert 'data-dual-mode="debate"' in html
    assert 'data-dual-mode="synthesis"' in html
    assert 'id="presets-menu-btn"' in html
    assert 'id="presets-popover"' in html

    # Strict two-column desktop grid + center divider; mobile arrival-order stack.
    assert ".message.duo:not(.solo) .duo-row::before" in duo
    assert ".message.duo:not(.solo) .duo-row > .host-card.host-henad" in duo
    assert ".message.duo:not(.solo) .duo-row > .host-card.host-cohost" in duo
    assert "box.append(card);" in dual_js
    assert "box.prepend(card);" not in dual_js

    # Challenge progression stepper: First takes -> Challenge rounds -> Final positions.
    assert "dt-progression" in dual_js
    assert "dt-progression" in dual_css
    assert "First takes" in dual_js
    assert "Challenge rounds" in dual_js
    assert "Final positions" in dual_js
