"""Owner dashboard: What's changed gating, view-as-user preview, panels."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import src.workspace.routes as routes_module
from src.accounts.changes import clear_changes_cache, summarise_pulls
from src.api import app, load_model
from src.workspace.runtime import runtime
from src.workspace.store import open_workspace
from tests.owner_session import owner_headers

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"

PULLS = [
    {
        "number": 301,
        "title": "Pending thing",
        "html_url": "https://github.com/AndrewGrayYouNeeK/Henad/pull/301",
        "draft": False,
        "created_at": "2026-12-01T10:00:00Z",
        "updated_at": "2026-12-02T10:00:00Z",
        "merged_at": None,
    },
    {
        "number": 300,
        "title": "Merged thing",
        "html_url": "https://github.com/AndrewGrayYouNeeK/Henad/pull/300",
        "draft": False,
        "created_at": "2026-11-28T10:00:00Z",
        "updated_at": "2026-12-03T10:00:00Z",
        "merged_at": "2026-12-03T09:00:00Z",
    },
]


@pytest.fixture()
def dashboard_client(tmp_path, monkeypatch):
    updates = {
        "NEURAL_FORGE_API_TOKEN": "owner-secret",
        "NEURAL_FORGE_WORKSPACE_DIR": str(tmp_path / "ws"),
        "NEURAL_FORGE_STORAGE": "local",
    }
    previous = {key: os.environ.get(key) for key in updates}
    os.environ.update(updates)
    store, error = open_workspace(str(tmp_path / "ws"))
    assert store is not None, error
    monkeypatch.setattr(runtime, "store", store)
    load_model("config/config.yaml")
    clear_changes_cache()
    monkeypatch.setattr(
        routes_module,
        "changes_summary",
        lambda: {
            "repo": "AndrewGrayYouNeeK/Henad",
            "fetched_at": "2026-12-10T00:00:00+00:00",
            "open": [PULLS[0]],
            "merged": [PULLS[1]],
            "error": None,
        },
    )
    try:
        with TestClient(app) as client:
            yield client, store
    finally:
        clear_changes_cache()
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def _signup_member(client: TestClient) -> None:
    client.cookies.clear()
    response = client.post(
        "/auth/signup",
        json={"email": "member@example.com", "password": "password-a-ok"},
    )
    assert response.status_code == 201, response.text


class TestOwnerChangesGating:
    def test_visitor_member_and_unverified_owner_cannot_see_changes(
        self, dashboard_client
    ) -> None:
        client, store = dashboard_client
        client.cookies.clear()
        assert client.get("/owner/changes").status_code == 401

        _signup_member(client)
        member = client.get("/owner/changes")
        assert member.status_code == 404

        client.cookies.clear()
        unverified = client.get(
            "/owner/changes", headers=owner_headers(store, mfa=False)
        )
        # The Python app refuses an owner session without a second
        # factor outright (403); either way the feed never leaks.
        assert unverified.status_code in (403, 404)
        assert "Pending thing" not in unverified.text

    def test_verified_owner_sees_pending_and_merged(self, dashboard_client) -> None:
        client, store = dashboard_client
        client.cookies.clear()
        response = client.get("/owner/changes", headers=owner_headers(store))
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["repo"] == "AndrewGrayYouNeeK/Henad"
        assert [item["number"] for item in body["open"]] == [301]
        assert [item["number"] for item in body["merged"]] == [300]
        assert body["merged"][0]["merged_at"] == "2026-12-03T09:00:00Z"

    def test_summarise_pulls_filters_unmerged_and_bad_rows(self) -> None:
        rows = [
            *PULLS,
            {"number": "x"},
            None,
            {**PULLS[0], "number": 299, "merged_at": None},
        ]
        assert [
            p["number"] for p in summarise_pulls(rows, merged_only=True, limit=15)
        ] == [300]
        assert [
            p["number"] for p in summarise_pulls(rows, merged_only=False, limit=1)
        ] == [301]


class TestViewAsUserPreviewGating:
    def test_preview_is_owner_only_in_the_frontend(self) -> None:
        js = (FRONTEND / "app.js").read_text(encoding="utf-8")
        # Entry refuses anyone who is not the verified owner, reusing
        # the same owner_powers flag /auth/me returns for the owner.
        assert "function enterPreview(as)" in js
        assert "if (!isVerifiedOwner()) return false;" in js
        assert 'state.account.owner_powers === "yes"' in js
        # Preview swaps in a synthetic account and never touches the
        # owner's real one (held only in memory for exit).
        assert "PREVIEW_ACCOUNT" in js
        assert 'owner_powers: "no"' in js
        assert "realAccount: state.account" in js
        # Owner surfaces hide while previewing.
        assert "if (state.preview) return false;" in js
        # The dashboard buttons call the same gated entry point.
        extras = (FRONTEND / "account-extras.js").read_text(encoding="utf-8")
        assert "window.henadPreview.enter(as)" in extras
        assert "Preview as member" in extras
        assert "Preview as guest" in extras

    def test_preview_banner_and_exit_are_in_the_page(self) -> None:
        html = (FRONTEND / "index.html").read_text(encoding="utf-8")
        assert 'id="preview-banner"' in html
        assert 'id="preview-exit"' in html
        assert "Exit preview" in html
        js = (FRONTEND / "app.js").read_text(encoding="utf-8")
        assert "Previewing as a signed-in member" in js
        assert "Previewing as a guest" in js
        assert "Your owner account is unchanged" in js
        # Exiting restores the real account instead of signing out.
        assert "state.account = real.realAccount;" in js
        # Sending in preview never runs as the owner underneath.
        assert "This is a preview" in js


class TestCollapsiblePanels:
    def test_left_and_right_panels_toggle_persist_and_have_shortcuts(self) -> None:
        html = (FRONTEND / "index.html").read_text(encoding="utf-8")
        assert 'id="sidebar-toggle"' in html
        assert 'aria-controls="sidebar"' in html
        assert 'id="panel-right"' in html
        assert 'id="panel-right-toggle"' in html
        assert 'aria-controls="panel-right"' in html
        assert 'id="panel-right-close"' in html

        js = (FRONTEND / "app.js").read_text(encoding="utf-8")
        assert "henadPanelLeftCollapsed" in js
        assert "henadPanelRightCollapsed" in js
        assert "localStorage.setItem" in js
        assert 'event.key === "["' in js
        assert 'event.key === "]"' in js
        # Typing in the composer must not toggle panels.
        assert "isContentEditable" in js

        css = (FRONTEND / "styles.css").read_text(encoding="utf-8")
        assert "body.panel-right-collapsed .panel-right" in css
        assert "body.panel-right-open .panel-right" in css
        assert ".preview-banner" in css

    def test_whats_changed_panel_is_owner_gated_in_the_frontend(self) -> None:
        extras = (FRONTEND / "account-extras.js").read_text(encoding="utf-8")
        # The Owner section only renders after /owner/usage succeeds,
        # which the server reserves for the verified owner.
        assert 'await call("/owner/usage?days=30")' in extras
        assert "if (!probe.ok) return null;" in extras
        assert 'call("/owner/changes")' in extras
        assert "Pending — not live yet" in extras
        assert "Recently merged" in extras
