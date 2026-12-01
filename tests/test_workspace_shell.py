"""Accessible Nous wordmark, chat-mode menu, and the tabbed workspace."""

from pathlib import Path

from fastapi.testclient import TestClient

from src.api import app

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


def test_nous_wordmark_is_real_text_not_images_for_letters() -> None:
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    docs = (FRONTEND / "docs.html").read_text(encoding="utf-8")
    for page in (html, docs):
        assert page.count('<span class="sr-only">Nous</span>') >= 1
        assert 'role="img"' not in page
        assert 'class="nous-wordmark-visual" aria-hidden="true"' in page
        assert "nou-n" in page and "nou-u" in page
        assert "nous-o-core" in page and "nous-s.webp" in page
    # Every lockup on the main page, including the greeting, is accessible text.
    assert html.count('<span class="sr-only">Nous</span>') >= 6
    assert 'class="duo-lockup greeting-wordmark"' in html
    assert html.count('<span class="lockup-space"> </span>') >= 12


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
    assert '<span class="sr-only">Nous</span>' in html
    css = client.get("/assets/styles.css").text
    assert ".workspace-tablist" in css
    assert ".chat-mode-menu" in css
    assert '#main-stage[data-view="chat"] .workspace-board .tool-view' in css
