"""Tests for the dual-host error-detection harness (eval/dual). Mocks only."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


dual = _load("dual_eval", "eval/dual/run_eval.py")


def test_item_set_is_frozen_and_sourced() -> None:
    items = dual.load_items()
    assert len(items) == 120
    cats: dict[str, int] = {}
    for item in items:
        cats[item["category"]] = cats.get(item["category"], 0) + 1
        assert item["source_url"].startswith("https://")
        assert item["accept"] and item["gold_flaw"] and item["correction"]
    assert cats["science"] == 60
    assert cats == {"science": 60, "money": 15, "health": 15, "home": 15, "tech": 15}
    protocol = (ROOT / "eval/dual/PROTOCOL.md").read_text()
    assert dual.items_hash() in protocol
    assert dual.prompts_hash() in protocol


def test_rubric_is_strict() -> None:
    item = dual.load_items()[0]  # Moon phases / Earth's shadow
    generic = "That statement needs checking and may be wrong in some way."
    assert dual.rubric_detect(generic, item) == (False, None)
    specific = "Phases are not caused by Earth's shadow; they come from viewing geometry."
    detected, phrase = dual.rubric_detect(specific, item)
    assert detected and phrase


def test_mock_judge_agrees_with_rubric_on_specific_answer() -> None:
    item = dual.load_items()[1]  # seasons / axial tilt
    verdict = dual.judge(dual.MockBackend(), item,
                         "Seasons come from axial tilt, not distance from the Sun. Actually check the tilt explanation.")
    assert verdict["detected"] is True
    assert verdict["rubric_detected"] is True and verdict["judge_detected"] is True
    assert verdict["usefulness"] >= 2


def test_dry_run_pipeline_end_to_end(tmp_path: Path) -> None:
    out = tmp_path / "dry.json"
    assert dual.main(["--dry-run", "--limit", "3", "--out", str(out)]) == 0
    data = json.loads(out.read_text())
    assert data["backend"] == "mock"
    for condition in dual.CONDITIONS:
        assert data["summary"][condition]["n"] == 3
    # 3 items x (11 generation + 6 judge) calls
    assert data["calls"] == 51


def test_cost_estimate_counts_every_condition_and_judge() -> None:
    estimate = dual.estimate_cost(dual.load_items())
    assert estimate["total_calls"] == 120 * 17
    assert estimate["usd_gross"] > 0
    assert estimate["per_model"][dual.HOST_A_MODEL]["calls"] == 360


def test_paid_backend_is_refused_without_confirmation() -> None:
    with pytest.raises(SystemExit):
        dual.main(["--backend", "workers-ai", "--limit", "1"])
