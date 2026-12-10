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
    specific = (
        "Phases are not caused by Earth's shadow; they come from viewing geometry."
    )
    detected, phrase = dual.rubric_detect(specific, item)
    assert detected and phrase


def test_mock_judge_agrees_with_rubric_on_specific_answer() -> None:
    item = dual.load_items()[1]  # seasons / axial tilt
    verdict = dual.judge(
        dual.MockBackend(),
        item,
        "Seasons come from axial tilt, not distance from the Sun. Actually check the tilt explanation.",
    )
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


def test_wilson_ci_and_wrong_flaw_proxy() -> None:
    lo, hi = dual.wilson_ci(60, 120)
    assert 0.40 < lo < 0.50 < hi < 0.60
    assert dual.wilson_ci(0, 0) is None
    rows = [
        {"condition": "single", "detected": True, "claims_flaw": True, "usefulness": 3},
        {
            "condition": "single",
            "detected": False,
            "claims_flaw": True,
            "usefulness": 0,
        },
        {
            "condition": "single",
            "detected": False,
            "claims_flaw": False,
            "usefulness": 0,
        },
    ]
    summary = dual.condition_summary(rows)["single"]
    assert summary["detection_rate"] == round(1 / 3, 4)
    assert summary["false_positive_proxy"] == 1
    assert summary["mean_usefulness"] == 1.0


def test_spend_math_and_cap_pricing() -> None:
    neurons = dual.neurons_for(dual.CONTROL_MODEL, 1_000_000, 1_000_000)
    assert neurons == 31_818 + 68_182
    assert dual.usd_for_neurons(1000) == pytest.approx(0.011)


class _StubBackend:
    """Offline stand-in that returns canned texts and finish reasons in order."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.last_meta = {}

    def complete(self, model, role, system, user):
        text, finish = self.replies.pop(0)
        self.last_meta = {"finish_reason": finish, "truncated": finish == "length"}
        return text


def test_v11_payload_pins_seed_one_and_thinking_settings() -> None:
    assert dual.SEED >= 1
    gpt = dual.build_payload(dual.CONTROL_MODEL, "answer", "s", "u")
    assert gpt["seed"] == 1 and gpt["reasoning_effort"] == "low"
    assert gpt["max_tokens"] == 1024
    assert dual.build_payload(dual.JUDGE_MODEL, "judge", "s", "u")["max_tokens"] == 512
    for host in (dual.HOST_A_MODEL, dual.HOST_B_MODEL):
        p = dual.build_payload(host, "answer", "s", "u")
        assert p["chat_template_kwargs"] == {"enable_thinking": False}
        assert p["seed"] == 1
    assert (
        dual.build_payload(dual.HOST_B_MODEL, "answer", "s", "u")["max_tokens"] == 384
    )
    assert (
        dual.build_payload(dual.HOST_A_MODEL, "answer", "s", "u")["max_tokens"] == 512
    )


def test_empty_model_answer_is_flagged_and_counted_not_silently_scored() -> None:
    item = dual.load_items()[0]
    backend = _StubBackend([("", "length"), ("", "length")])
    calls: list = []
    final, transcript = dual.run_condition(backend, "single", item, calls)
    verdict = dual.judge(backend, item, final, calls, "single")
    assert final == ""
    assert verdict["answer_empty"] is True
    assert verdict["judge_parsed"] is False
    assert verdict["detected"] is False
    rows = [
        {
            "item": item["id"],
            "category": item["category"],
            "condition": "single",
            "claims_flaw": False,
            **verdict,
        }
    ]
    health = dual.call_health(calls, rows)
    assert health["empty_calls_total"] == 2
    assert health["truncated_calls_total"] == 2
    assert health["final_answers_empty_by_condition"] == {"single": 1}
    assert health["judge_unparsable"] == 1


def test_judge_json_parser_tolerates_fences_and_rejects_garbage() -> None:
    fence = chr(96) * 3
    nl = chr(10)
    fenced = (
        fence
        + "json"
        + nl
        + '{"detected": true, "usefulness": 2, "reason": "x"}'
        + nl
        + fence
    )
    assert dual.parse_judge_json(fenced)["detected"] is True
    assert dual.parse_judge_json("") is None
    assert dual.parse_judge_json("no json here") is None
