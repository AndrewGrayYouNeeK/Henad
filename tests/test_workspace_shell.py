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
    assert html.count('class="hn-mark hn-mark-hero"') == 3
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
