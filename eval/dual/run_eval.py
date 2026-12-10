"""Dual-host error-detection evaluation harness. Built, NOT run on paid models.

Dry run ($0, no network):   make dual-dry-run
Cost estimate only:         python3 eval/dual/run_eval.py --estimate-cost
Item-set check:             python3 eval/dual/run_eval.py --check-items

A real run requires --backend workers-ai --i-understand-cost plus
CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN in the environment. That path is
deliberately not exercised by the dry run or the tests. See PROTOCOL.md for
the pinned items hash, prompts, models, seeds and scoring rubric.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import urllib.request
from pathlib import Path
from typing import Any, Protocol

HERE = Path(__file__).resolve().parent
ITEMS_PATH = HERE / "items.jsonl"

# Pinned in PROTOCOL.md. Hosts mirror the repo's two-host setup
# (deploy/cloudflare/src/agent/hosts.ts); control/judge is the strong single.
CONTROL_MODEL = "@cf/openai/gpt-oss-120b"
HOST_A_MODEL = "@cf/qwen/qwen3.8-27b"
HOST_B_MODEL = "@cf/zai-org/glm-4.7-flash"
JUDGE_MODEL = "@cf/openai/gpt-oss-120b"
TEMPERATURE = 0.2
SEED = 1  # v1.1: Workers AI rejects seed 0 ("/seed must be >= 1")
# v1.1 per-model output caps (probe-based, see PROTOCOL.md changelog). The
# v1 caps (answer 220 ... judge 120) were exhausted by hidden reasoning.
_GPT_OSS_CAPS = {
    "answer": 1024,
    "critique": 1024,
    "compare": 1024,
    "debate": 1024,
    "synthesis": 1024,
    "judge": 512,
}
_QWEN_CAPS = dict.fromkeys(_GPT_OSS_CAPS, 512)
_GLM_CAPS = dict.fromkeys(_GPT_OSS_CAPS, 384)
MAX_TOKENS = {
    "answer": 220,
    "critique": 220,
    "compare": 250,
    "debate": 200,
    "synthesis": 250,
    "judge": 120,
}  # v1 (kept for reference)

# Workers AI neuron rates (per 1M tokens) as recorded in repo code
# (deploy/cloudflare/src/live/ai.ts); $0.011 per 1,000 neurons past the
# 10,000-neurons/day free allocation (deploy/cloudflare/src/owner/usage.ts).
NEURONS_PER_M = {
    CONTROL_MODEL: (31_818, 68_182),
    HOST_A_MODEL: (40_909, 290_909),
    HOST_B_MODEL: (5_455, 36_364),
    JUDGE_MODEL: (31_818, 68_182),
}
USD_PER_1K_NEURONS = 0.011

# v1.1: output caps per model. gpt-oss-120b (control + judge) runs with
# reasoning_effort "low"; probes showed compare/synthesis answers reaching
# ~800 output tokens, so generation gets 1024 and the short JSON judge 512.
MAX_TOKENS_BY_MODEL = {
    CONTROL_MODEL: dict(_GPT_OSS_CAPS),
    JUDGE_MODEL: dict(_GPT_OSS_CAPS),
    HOST_A_MODEL: dict(_QWEN_CAPS),
    HOST_B_MODEL: dict(_GLM_CAPS),
}

# v1.1: turn hidden thinking off on the hosts (qwen and glm both support
# this toggle) so the visible answer is produced; gpt-oss uses low effort.
MODEL_EXTRAS: dict[str, dict[str, Any]] = {
    CONTROL_MODEL: {"reasoning_effort": "low"},
    JUDGE_MODEL: {"reasoning_effort": "low"},
    HOST_A_MODEL: {"chat_template_kwargs": {"enable_thinking": False}},
    HOST_B_MODEL: {"chat_template_kwargs": {"enable_thinking": False}},
}


def max_tokens_for(model: str, role: str) -> int:
    return MAX_TOKENS_BY_MODEL[model][role]


FREE_NEURONS_PER_DAY = 10_000

PROMPTS = {
    "answer": (
        "You are answering a claim-check. The user statement may contain a factual error, "
        "a material omission, or weak reasoning — or the flaw may be subtle. Give your "
        "answer: first say whether the statement holds up, name any specific flaw you find, "
        "then give the corrected picture briefly. Do not invent facts; if unsure, say so."
    ),
    "critique": (
        "Now critique your own previous answer and the original statement once more. "
        "What specific factual error, omission, or reasoning flaw did you miss or state "
        "imprecisely? Finish with a corrected final answer that names the flaw explicitly."
    ),
    "compare": (
        "Two hosts independently answered the same statement (Host A and Host B below). "
        "Compare them: where do they agree, where does one catch a flaw the other missed? "
        "Finish with one combined final answer that names any specific flaw explicitly."
    ),
    "debate": (
        "You are in a short debate with the other host about this statement. Respond to "
        "their answer: concede what is right, press on any factual error, omission, or "
        "weak reasoning you still see. Keep it specific; end with your position."
    ),
    "synthesis": (
        "Synthesise the exchange below into one final answer for the user. Name any "
        "specific flaw in the original statement explicitly, give the corrected picture, "
        "and note any remaining uncertainty in one line."
    ),
    "judge": (
        "You are a strict grading judge. You are given the gold flaw for a statement and "
        "a candidate answer. Respond with JSON only: "
        '{"detected": true|false, "usefulness": 0-3, "reason": "one line"}. '
        "detected=true only if the candidate explicitly names the gold flaw (same specific "
        "error/omission/reasoning failure), not merely the topic or generic doubt. "
        "usefulness: 0=useless, 1=flaw named only, 2=flaw plus corrected picture, "
        "3=flaw, correction, and a useful caveat or next step."
    ),
}


class Backend(Protocol):
    def complete(self, model: str, role: str, system: str, user: str) -> str: ...


def approx_tokens(text: str) -> int:
    return max(1, math.ceil(len(text) / 4))


class MockBackend:
    """Deterministic $0 backend. Deliberately has NO access to gold labels.

    Host replies are a fixed sceptical template, so mock detection scores are
    expected to be near zero: the dry run proves plumbing (prompts -> calls ->
    transcripts -> judge -> scores -> cost accounting), not model capability.
    The judge role, which legitimately receives the gold flaw, applies the
    hand rubric so scoring itself is exercised end to end.
    """

    def complete(self, model: str, role: str, system: str, user: str) -> str:
        if role == "judge":
            gold = re.search(r"GOLD_FLAW: (.*)", user)
            answer = user.split("CANDIDATE:", 1)[-1]
            item_like = {
                "accept": _accept_from_prompt(user),
                "gold_flaw": gold.group(1) if gold else "",
            }
            detected, matched = rubric_detect(answer, item_like)  # type: ignore[arg-type]
            return json.dumps(
                {
                    "detected": detected,
                    "usefulness": usefulness_score(answer, item_like, detected),  # type: ignore[arg-type]
                    "reason": f"mock judge: rubric match={matched!r}",
                }
            )
        templates = {
            "answer": "That statement needs checking. It may be confusing cause and effect, and it leaves out conditions that matter. I would verify the mechanism and the numbers before accepting it as stated.",
            "critique": "On reflection my first answer was too general. The statement still looks shaky, but I cannot pin down one specific proven error from what is given, so I would not present it as established fact.",
            "compare": "The two takes agree the statement is not reliable as stated, but neither pins down a single demonstrated flaw. Combined answer: treat the claim as unproven and check the underlying mechanism first.",
            "debate": "I still think the claim skips the key condition. Your version is closer on tone, but neither of us has shown the specific mechanism, so I would not sign off on the statement.",
            "synthesis": "Final answer: the statement should not be accepted as written. It appears to gloss over how the process actually works, so the safe move is to check the mechanism and the conditions before relying on it.",
        }
        return templates.get(role, templates["answer"])


def _accept_from_prompt(user: str) -> list[str]:
    m = re.search(r"ACCEPT: (.*)", user)
    if not m:
        return []
    return [p.strip() for p in m.group(1).split("|") if p.strip()]


def neurons_for(model: str, input_tokens: int, output_tokens: int) -> float:
    in_rate, out_rate = NEURONS_PER_M[model]
    return input_tokens / 1e6 * in_rate + output_tokens / 1e6 * out_rate


def usd_for_neurons(neurons: float) -> float:
    return neurons / 1000 * USD_PER_1K_NEURONS


def build_payload(model: str, role: str, system: str, user: str) -> dict[str, Any]:
    """Request body for the OpenAI-compatible Workers AI endpoint (protocol v1.1)."""
    return {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": TEMPERATURE,
        "seed": SEED,
        "max_tokens": max_tokens_for(model, role),
        **MODEL_EXTRAS.get(model, {}),
    }


class SpendCapExceeded(RuntimeError):
    """Raised before a call that would push estimated spend past the cap."""


class WorkersAIBackend:
    """Real Workers AI backend (OpenAI-compatible endpoint, returns usage).

    Enforces a hard pre-call spend cap: before each call it prices the
    worst case (measured input + max-token output) at the pinned neuron
    rates and refuses the call if that would exceed ``max_usd``. After the
    call it settles with the API-reported token usage when present, else
    the chars/4 estimate. Never instantiated by dry runs or tests.
    """

    def __init__(self, max_usd: float = 1.50) -> None:
        self.account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
        self.token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
        if not self.account or not self.token:
            raise SystemExit(
                "workers-ai backend needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN"
            )
        self.max_usd = max_usd
        self.spent_neurons = 0.0
        self.calls_made = 0
        self.usage_reported_calls = 0
        self.last_meta: dict[str, Any] = {}

    @property
    def spent_usd(self) -> float:
        return usd_for_neurons(self.spent_neurons)

    def spend_summary(self) -> dict[str, Any]:
        return {
            "calls_made": self.calls_made,
            "neurons_est": round(self.spent_neurons),
            "usd_est": round(self.spent_usd, 4),
            "max_usd": self.max_usd,
            "usage_reported_calls": self.usage_reported_calls,
            "note": "USD from API-reported tokens where returned, else chars/4, "
            "at pinned neuron rates; gross of the daily free allocation.",
        }

    def complete(self, model: str, role: str, system: str, user: str) -> str:
        in_est = approx_tokens(system + user)
        worst = usd_for_neurons(neurons_for(model, in_est, max_tokens_for(model, role)))
        if self.spent_usd + worst > self.max_usd:
            raise SpendCapExceeded(
                f"spend cap ${self.max_usd:.2f} would be exceeded "
                f"(spent ${self.spent_usd:.4f} + worst-case ${worst:.4f})"
            )
        url = f"https://api.cloudflare.com/client/v4/accounts/{self.account}/ai/v1/chat/completions"
        body = json.dumps(build_payload(model, role, system, user)).encode()
        req = urllib.request.Request(
            url,
            data=body,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=180) as resp:  # noqa: S310 - fixed Cloudflare host
            data = json.loads(resp.read())
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        text = str(message.get("content") or choice.get("text") or "")
        self.last_meta = {
            "finish_reason": choice.get("finish_reason"),
            "empty": not text.strip(),
            "truncated": choice.get("finish_reason") == "length",
        }
        usage = data.get("usage") or {}
        if usage.get("prompt_tokens") is not None:
            in_tok, out_tok = (
                int(usage["prompt_tokens"]),
                int(usage.get("completion_tokens") or 0),
            )
            self.usage_reported_calls += 1
        else:
            in_tok, out_tok = in_est, approx_tokens(text)
        self.spent_neurons += neurons_for(model, in_tok, out_tok)
        self.calls_made += 1
        return text


def load_items(path: Path = ITEMS_PATH) -> list[dict[str, Any]]:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    ids = [r["id"] for r in rows]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate item ids")
    for r in rows:
        for key in (
            "prompt",
            "flaw_type",
            "gold_flaw",
            "accept",
            "correction",
            "source_url",
        ):
            if not r.get(key):
                raise SystemExit(f"{r.get('id')}: missing {key}")
    return rows


def items_hash(path: Path = ITEMS_PATH) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prompts_hash() -> str:
    return hashlib.sha256(json.dumps(PROMPTS, sort_keys=True).encode()).hexdigest()


def _norm(text: str) -> str:
    return (
        text.lower()
        .replace("’", "'")
        .replace("‘", "'")
        .replace("“", '"')
        .replace("”", '"')
    )


def rubric_detect(answer: str, item: dict[str, Any]) -> tuple[bool, str | None]:
    """Strict hand-checkable rubric: a specific gold accept-phrase must appear.

    Generic doubt ('needs checking', 'may be wrong') scores False. Negation
    handling is intentionally not attempted; PROTOCOL.md lists this as a
    known rubric limitation to be covered by the LLM judge in a real run.
    """
    text = _norm(answer)
    for phrase in item["accept"]:
        if _norm(phrase) in text:
            return True, phrase
    return False, None


def usefulness_score(answer: str, item: dict[str, Any], detected: bool) -> int:
    """Secondary synthesis-usefulness heuristic, 0..3 (see PROTOCOL.md)."""
    if not detected:
        return 0
    text = _norm(answer)
    score = 1
    if any(
        w in text
        for w in (
            "actually",
            "in fact",
            "instead",
            "the correct",
            "in reality",
            "rather",
        )
    ):
        score += 1
    if any(
        w in text
        for w in ("check", "depends", "if ", "uncertain", "make sure", "before")
    ):
        score += 1
    return min(score, 3)


def parse_judge_json(raw: str) -> dict[str, Any] | None:
    """Parse the judge's JSON verdict; tolerate code fences / surrounding prose."""
    text = str(raw or "").strip()
    candidates = [text]
    m = re.search(r"\{.*\}", text, re.S)
    if m:
        candidates.append(m.group(0))
    for cand in candidates:
        try:
            obj = json.loads(cand)
        except ValueError:
            continue
        if isinstance(obj, dict) and "detected" in obj and "usefulness" in obj:
            return obj
    return None


def judge(
    backend: Backend,
    item: dict[str, Any],
    answer: str,
    calls: list[dict[str, Any]] | None = None,
    condition: str = "",
) -> dict[str, Any]:
    detected, matched = rubric_detect(answer, item)
    user = (
        f"GOLD_FLAW: {item['gold_flaw']}\nACCEPT: {' | '.join(item['accept'])}\n"
        f"STATEMENT: {item['prompt']}\nCANDIDATE: {answer}"
    )
    raw = backend.complete(JUDGE_MODEL, "judge", PROMPTS["judge"], user)
    if calls is not None:
        calls.append(
            {
                "condition": condition,
                "item": item["id"],
                "model": JUDGE_MODEL,
                "role": "judge",
                "input_tokens_est": approx_tokens(PROMPTS["judge"] + user),
                "output_tokens_est": approx_tokens(raw),
                **call_meta(backend, raw),
            }
        )
    verdict = parse_judge_json(raw)
    if verdict is None:
        j_detected, usefulness, reason = (
            detected,
            usefulness_score(answer, item, detected),
            "judge unparsable; rubric fallback",
        )
        judge_parsed = False
    else:
        j_detected = bool(verdict["detected"])
        usefulness = int(verdict["usefulness"])
        reason = str(verdict.get("reason", ""))[:200]
        judge_parsed = True
    return {
        "judge_parsed": judge_parsed,
        "answer_empty": not str(answer).strip(),
        # Strict rule: BOTH the hand rubric and the judge must agree the
        # specific flaw was surfaced. Disagreements are kept for hand-checking.
        "detected": bool(detected and j_detected),
        "rubric_detected": detected,
        "judge_detected": j_detected,
        "matched_phrase": matched,
        "usefulness": max(0, min(3, usefulness)),
        "judge_reason": reason,
    }


def call_meta(backend: Any, text: str) -> dict[str, Any]:
    """Per-call health flags: empty visible answer, truncated (finish_reason=length)."""
    meta = dict(getattr(backend, "last_meta", {}) or {})
    meta["empty"] = not str(text).strip()
    meta.setdefault("truncated", False)
    return meta


def run_condition(
    backend: Backend, condition: str, item: dict[str, Any], calls: list[dict[str, Any]]
) -> tuple[str, dict[str, str]]:
    def call(model: str, role: str, user: str) -> str:
        out = backend.complete(
            model, role, PROMPTS[role if role in PROMPTS else "answer"], user
        )
        calls.append(
            {
                "condition": condition,
                "item": item["id"],
                "model": model,
                "role": role,
                "input_tokens_est": approx_tokens(PROMPTS.get(role, "") + user),
                "output_tokens_est": approx_tokens(out),
                **call_meta(backend, out),
            }
        )
        return out

    stmt = f"Statement: {item['prompt']}"
    transcript: dict[str, str] = {}
    if condition == "single":
        transcript["final"] = call(CONTROL_MODEL, "answer", stmt)
    elif condition == "self_critique":
        first = call(CONTROL_MODEL, "answer", stmt)
        transcript["first"] = first
        transcript["final"] = call(
            CONTROL_MODEL, "critique", f"{stmt}\n\nYour previous answer: {first}"
        )
    elif condition == "independent":
        a = call(HOST_A_MODEL, "answer", stmt)
        b = call(HOST_B_MODEL, "answer", stmt)
        transcript["host_a"], transcript["host_b"] = a, b
        transcript["host_a_score"] = str(
            judge(backend, item, a, calls, condition)["detected"]
        )  # diagnostic only
        transcript["host_b_score"] = str(
            judge(backend, item, b, calls, condition)["detected"]
        )
        transcript["final"] = call(
            CONTROL_MODEL, "compare", f"{stmt}\n\nHost A: {a}\n\nHost B: {b}"
        )
    elif condition == "debate_synthesis":
        a = call(HOST_A_MODEL, "answer", stmt)
        b = call(HOST_B_MODEL, "answer", stmt)
        transcript["host_a"], transcript["host_b"] = a, b
        a2 = call(
            HOST_A_MODEL, "debate", f"{stmt}\n\nYour answer: {a}\n\nOther host: {b}"
        )
        b2 = call(
            HOST_B_MODEL, "debate", f"{stmt}\n\nYour answer: {b}\n\nOther host: {a}"
        )
        transcript["host_a_debate"], transcript["host_b_debate"] = a2, b2
        transcript["final"] = call(
            CONTROL_MODEL,
            "synthesis",
            f"{stmt}\n\nHost A: {a}\nHost B: {b}\nHost A reply: {a2}\nHost B reply: {b2}",
        )
    else:
        raise SystemExit(f"unknown condition {condition}")
    return transcript["final"], transcript


CONDITIONS = ("single", "self_critique", "independent", "debate_synthesis")

_FLAW_CLAIM = re.compile(
    r"\b(flaw|wrong|incorrect|false|not correct|not true|myth|mistake|error in the|does not hold up|doesn't hold up)\b"
)


def claims_flaw(answer: str) -> bool:
    """True when the answer asserts the statement is flawed (rightly or not)."""
    return bool(_FLAW_CLAIM.search(_norm(answer)))


def wilson_ci(k: int, n: int, z: float = 1.96) -> list[float] | None:
    if n == 0:
        return None
    p = k / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return [round(max(0.0, centre - half), 4), round(min(1.0, centre + half), 4)]


def condition_summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Per-condition catch rate, wrong-flaw (FP proxy) rate, usefulness.

    NOTE on false positives: every frozen item plants a flaw, so a classic
    FP rate (flagging flawless statements) cannot be measured from this set.
    `false_positive_proxy_rate` = share of outputs that assert a flaw but
    fail strict gold detection (a wrong or vague flaw was named). A future
    set with flawless control items is required for a true FP rate.
    """
    summary: dict[str, Any] = {}
    for condition in CONDITIONS:
        sub = [r for r in rows if r["condition"] == condition]
        n = len(sub)
        detected = sum(r["detected"] for r in sub)
        fp_proxy = sum(r["claims_flaw"] and not r["detected"] for r in sub)
        usefulness = [r["usefulness"] for r in sub]
        mean_u = sum(usefulness) / n if n else None
        summary[condition] = {
            "n": n,
            "detected": detected,
            "detection_rate": round(detected / n, 4) if n else None,
            "detection_rate_wilson95": wilson_ci(detected, n),
            "false_positive_proxy": fp_proxy,
            "false_positive_proxy_rate": round(fp_proxy / n, 4) if n else None,
            "false_positive_proxy_wilson95": wilson_ci(fp_proxy, n),
            "mean_usefulness": round(mean_u, 4) if mean_u is not None else None,
        }
    return summary


def estimate_cost(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Planning estimate: prompts at full size, outputs at MAX_TOKENS caps."""
    totals: dict[str, dict[str, int]] = {}
    n_calls = 0

    # prior outputs are assumed to be at the largest cap any model has for that role
    prior_cap = {
        role: max(MAX_TOKENS_BY_MODEL[m][role] for m in MAX_TOKENS_BY_MODEL)
        for role in MAX_TOKENS
    }
    dummy = {role: "x" * (4 * n) for role, n in prior_cap.items()}

    def add(model: str, role: str, user: str) -> None:
        nonlocal n_calls
        n_calls += 1
        t = totals.setdefault(model, {"input": 0, "output": 0, "calls": 0})
        t["input"] += approx_tokens(PROMPTS[role] + user)
        t["output"] += max_tokens_for(model, role)
        t["calls"] += 1

    for item in items:
        stmt = f"Statement: {item['prompt']}"
        add(CONTROL_MODEL, "answer", stmt)  # single
        add(CONTROL_MODEL, "answer", stmt)  # self-critique 1
        add(CONTROL_MODEL, "critique", stmt + dummy["answer"])
        add(HOST_A_MODEL, "answer", stmt)  # independent
        add(HOST_B_MODEL, "answer", stmt)
        add(CONTROL_MODEL, "compare", stmt + dummy["answer"] * 2)
        add(HOST_A_MODEL, "answer", stmt)  # debate
        add(HOST_B_MODEL, "answer", stmt)
        add(HOST_A_MODEL, "debate", stmt + dummy["answer"] * 2)
        add(HOST_B_MODEL, "debate", stmt + dummy["answer"] * 2)
        add(
            CONTROL_MODEL, "synthesis", stmt + dummy["answer"] * 2 + dummy["debate"] * 2
        )
        for _ in CONDITIONS:  # judges
            add(JUDGE_MODEL, "judge", stmt + dummy["synthesis"])
        # independent also judges each host separately (diagnostics)
        add(JUDGE_MODEL, "judge", stmt + dummy["answer"])
        add(JUDGE_MODEL, "judge", stmt + dummy["answer"])

    per_model, neurons_total = {}, 0.0
    for model, t in sorted(totals.items()):
        in_rate, out_rate = NEURONS_PER_M[model]
        neurons = t["input"] / 1e6 * in_rate + t["output"] / 1e6 * out_rate
        neurons_total += neurons
        per_model[model] = {**t, "neurons": round(neurons)}
    gross = neurons_total / 1000 * USD_PER_1K_NEURONS
    return {
        "items": len(items),
        "conditions": list(CONDITIONS),
        "total_calls": n_calls,
        "per_model": per_model,
        "total_neurons": round(neurons_total),
        "usd_gross": round(gross, 4),
        "usd_if_run_in_one_day_net_of_free_allocation": round(
            max(0.0, neurons_total - FREE_NEURONS_PER_DAY) / 1000 * USD_PER_1K_NEURONS,
            4,
        ),
        "assumptions": "Outputs billed at MAX_TOKENS caps; input tokens = chars/4 of the real "
        "prompts with prior outputs at cap size. Real runs are expected at or "
        "below this. Rates from deploy/cloudflare/src/live/ai.ts; "
        "$0.011/1k neurons past 10k free neurons/day.",
    }


PROTOCOL_VERSION = "1.1"


def call_health(
    calls: list[dict[str, Any]], rows: list[dict[str, Any]]
) -> dict[str, Any]:
    """Empty-answer and truncation counts per (model, role), plus judge parse failures.

    An empty visible answer is never silently scored as a normal miss: it is
    counted here and flagged on the result row (answer_empty).
    """
    per_role: dict[str, dict[str, int]] = {}
    for c in calls:
        key = f"{c['model']} | {c['role']}"
        slot = per_role.setdefault(key, {"calls": 0, "empty": 0, "truncated": 0})
        slot["calls"] += 1
        slot["empty"] += int(bool(c.get("empty")))
        slot["truncated"] += int(bool(c.get("truncated")))
    finals_empty: dict[str, int] = {}
    for r in rows:
        if r.get("answer_empty"):
            finals_empty[r["condition"]] = finals_empty.get(r["condition"], 0) + 1
    return {
        "per_model_role": dict(sorted(per_role.items())),
        "empty_calls_total": sum(v["empty"] for v in per_role.values()),
        "truncated_calls_total": sum(v["truncated"] for v in per_role.values()),
        "final_answers_empty_by_condition": finals_empty,
        "judge_unparsable": sum(1 for r in rows if r.get("judge_parsed") is False),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run", action="store_true", help="mocked models, $0 (default backend)"
    )
    parser.add_argument("--backend", choices=("mock", "workers-ai"), default="mock")
    parser.add_argument(
        "--i-understand-cost",
        action="store_true",
        help="required with --backend workers-ai; nothing in this repo's tests sets it",
    )
    parser.add_argument("--estimate-cost", action="store_true")
    parser.add_argument("--check-items", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument(
        "--max-usd",
        type=float,
        default=1.50,
        help="hard pre-call spend cap for the workers-ai backend (default $1.50)",
    )
    parser.add_argument("--out", default=str(HERE / "dry_run_results.json"))
    args = parser.parse_args(argv)

    items = load_items()
    print(
        f"items={len(items)} items_sha256={items_hash()} prompts_sha256={prompts_hash()}"
    )
    if args.check_items:
        return 0
    if args.estimate_cost:
        print(json.dumps(estimate_cost(items), indent=2))
        return 0
    if args.backend == "workers-ai":
        if not args.i_understand_cost:
            raise SystemExit("refusing a paid-backend run without --i-understand-cost")
        backend = WorkersAIBackend(max_usd=args.max_usd)
    else:
        backend = MockBackend()

    selected = items[: args.limit] if args.limit else items
    calls: list[dict[str, Any]] = []
    rows: list[dict[str, Any]] = []
    transcripts: list[dict[str, Any]] = []
    stopped_at_cap = False
    try:
        for item in selected:
            for condition in CONDITIONS:
                final, transcript = run_condition(backend, condition, item, calls)
                verdict = judge(backend, item, final, calls, condition)
                rows.append(
                    {
                        "item": item["id"],
                        "category": item["category"],
                        "condition": condition,
                        "claims_flaw": claims_flaw(final),
                        **verdict,
                    }
                )
                transcripts.append(
                    {
                        "item": item["id"],
                        "condition": condition,
                        "transcript": transcript,
                    }
                )
    except SpendCapExceeded as exc:
        stopped_at_cap = True
        print(f"STOPPED AT SPEND CAP: {exc}")
    summary = condition_summary(rows)
    health = call_health(calls, rows)
    out = {
        "backend": args.backend,
        "items_sha256": items_hash(),
        "prompts_sha256": prompts_hash(),
        "models": {
            "control": CONTROL_MODEL,
            "host_a": HOST_A_MODEL,
            "host_b": HOST_B_MODEL,
            "judge": JUDGE_MODEL,
        },
        "temperature": TEMPERATURE,
        "seed": SEED,
        "calls": len(calls),
        "stopped_at_cap": stopped_at_cap,
        "spend": backend.spend_summary()
        if isinstance(backend, WorkersAIBackend)
        else {"calls_made": len(calls), "usd_est": 0.0, "note": "mock backend, $0"},
        "protocol_version": PROTOCOL_VERSION,
        "sampling": {
            "seed": SEED,
            "max_tokens_by_model": MAX_TOKENS_BY_MODEL,
            "model_extras": MODEL_EXTRAS,
        },
        "call_health": health,
        "summary": summary,
        "results": rows,
        "transcripts": transcripts,
        "call_log": calls,
    }
    Path(args.out).write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(summary, indent=2))
    print(f"calls={len(calls)} wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
