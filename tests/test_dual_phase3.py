"""Dual Thinking Phase 3: side by side, Third Opinion, labs, history, memory sharing."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api import app

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND = REPO_ROOT / "frontend"
WORKER = REPO_ROOT / "deploy" / "cloudflare"

PROVIDER_OR_MODEL_NAMES = (
    "elevenlabs",
    "openai",
    "anthropic",
    "gpt-oss",
    "llama",
    "gemma",
    "deepseek",
    "qwen",
    "glm-",
    "claude",
    "mistral",
    "workers ai",
    "@cf/",
)

PHASE3_FILES = (
    FRONTEND / "dual-lab.js",
    FRONTEND / "dual-lab.css",
    WORKER / "src" / "dual" / "evaluator.ts",
    WORKER / "src" / "dual" / "history.ts",
    WORKER / "src" / "dual" / "lab.ts",
    WORKER / "src" / "dual" / "profiles.ts",
    WORKER / "src" / "agent" / "memorySharing.ts",
)


@pytest.fixture(scope="module")
def client():
    return TestClient(app)


def test_new_assets_are_linked_and_served(client):
    html = client.get("/").text
    assert "/assets/dual-lab.js?v=" in html
    assert "/assets/dual-lab.css?v=" in html
    for asset in ("/assets/dual-lab.js", "/assets/dual-lab.css"):
        response = client.get(asset)
        assert response.status_code == 200, asset
        assert len(response.text) > 1000


def test_phase3_code_never_names_a_model_or_provider():
    for path in PHASE3_FILES:
        text = path.read_text(encoding="utf-8").lower()
        for name in PROVIDER_OR_MODEL_NAMES:
            assert name not in text, f"{name} in {path.name}"


def test_side_by_side_makes_one_vs_two_answers_obvious_and_declares_no_winner():
    js = (FRONTEND / "dual-lab.js").read_text(encoding="utf-8")
    assert "Two independent answers" in js
    assert "One answer (synthesis)" in js
    assert "Sources & evidence" in js
    assert "Confidence" in js and "Uncertainty" in js
    assert "Get a Third Opinion" in js
    assert "never picks a winner" in js
    assert "Save to disagreements" in js
    assert "/agent/dual/evaluate" in js
    assert "/agent/dual/history" in js
    assert "/agent/memory-sharing" in js
    # Meters are coarse levels, never percentages.
    assert "%" not in js.split("function meter(")[1].split("function renderMeters")[0]
    # Server text is never injected as HTML.
    assert "innerHTML" not in js


def test_three_mode_framing_and_labs():
    dual = (FRONTEND / "dual.js").read_text(encoding="utf-8")
    assert 'label: "Challenge"' in dual
    assert 'key: "debate", label: "Challenge"' in dual
    js = (FRONTEND / "dual-lab.js").read_text(encoding="utf-8")
    assert '"live_research"' in js and '"investigation"' in js
    assert "Live research" in js and "Investigation" in js
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    assert "<h3>Challenge</h3>" in html


def test_first_visit_demo_is_static_and_labelled():
    js = (FRONTEND / "dual-lab.js").read_text(encoding="utf-8")
    first = js.split("function firstVisit()")[1].split("function addMenu()")[0]
    assert "fetch(" not in first
    assert "written in advance" in first
    assert "no live call" in first


def test_migrations_are_additive_and_numbered_after_canvases():
    names = sorted(p.name for p in (WORKER / "migrations").glob("*.sql"))
    assert "0031_canvases.sql" in names
    assert "0032_dual_disagreements.sql" in names
    assert "0033_memory_sharing.sql" in names
    for name in ("0032_dual_disagreements.sql", "0033_memory_sharing.sql"):
        sql = (WORKER / "migrations" / name).read_text(encoding="utf-8").upper()
        for word in ("DROP ", "ALTER TABLE", "DELETE ", "UPDATE "):
            assert word not in sql, f"{word} in {name}"


def test_backup_takeover_is_explained_plainly():
    app_js = (FRONTEND / "app.js").read_text(encoding="utf-8")
    assert "function showBackupNote" in app_js
    profiles = (WORKER / "src" / "dual" / "profiles.ts").read_text(encoding="utf-8")
    assert "backup engine answered this one" in profiles


def test_no_after_dark_in_phase3_features():
    for path in PHASE3_FILES:
        text = path.read_text(encoding="utf-8").lower()
        assert "after dark" not in text and "after_dark" not in text, path.name
