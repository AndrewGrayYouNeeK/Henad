#!/usr/bin/env python3
"""Check training/henad_nous_joint.jsonl (Henad + Nous together) before you use it.

Run from the repo root:  python3 training/tools/validate_joint.py

Same chat format as henad_chat.jsonl. Each conversation is stored as two (or, for the combined
summary, one) lines: Henad's line first, then Nous's. It checks the JSON and role order, that
Henad lines start with training/system_prompt.txt and Nous lines with training/system_prompt_nous.txt,
that nobody talks about training, datasets or model/provider names, that nobody declares a winner,
that no humor is labeled as a joke, and that nothing looks like a secret. Exit code 0 means good.
"""

import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
DATA = HERE / "henad_nous_joint.jsonl"
HENAD = (HERE / "system_prompt.txt").read_text(encoding="utf-8").strip()
NOUS = (HERE / "system_prompt_nous.txt").read_text(encoding="utf-8").strip()
SYNTH_START = "You write the final summary of a discussion between two hosts"

BANNED = re.compile(
    r"\b(trained|training data|fine-?tun\w*|dataset|pre-?train\w*|knowledge cut-?off|language model|llm|"
    r"qwen|glm|gemma|gpt\S*|llama|deepseek|openai|anthropic|claude|gemini|zhipu|alibaba)\b",
    re.I,
)
WINNER = re.compile(
    r"\b(i win|you win|winner|nous is right and i was wrong|henad is right and i was wrong|case closed)\b",
    re.I,
)
JOKE_LABEL = re.compile(r"here'?s a joke|joke:|just kidding|\(joke\)", re.I)
SECRET = re.compile(
    r"sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{20,}|\b[a-f0-9]{40,}\b"
)

errors = []
counts = {"henad": 0, "nous": 0, "summary": 0}
lines = DATA.read_text(encoding="utf-8").splitlines()
for n, line in enumerate(lines, 1):
    try:
        msgs = json.loads(line)["messages"]
    except Exception as exc:  # noqa: BLE001
        errors.append(f"line {n}: bad JSON ({exc})")
        continue
    if [m["role"] for m in msgs] != ["system", "user", "assistant"]:
        errors.append(f"line {n}: roles must be system, user, assistant")
        continue
    system, user, answer = (m["content"].strip() for m in msgs)
    if system.startswith(HENAD):
        counts["henad"] += 1
    elif system.startswith(NOUS):
        counts["nous"] += 1
    elif system.startswith(SYNTH_START):
        counts["summary"] += 1
    else:
        errors.append(f"line {n}: system message must start with a known system prompt")
    if not user or not answer:
        errors.append(f"line {n}: empty message")
    if BANNED.search(answer):
        errors.append(
            f"line {n}: answer mentions training or a model/provider name: {BANNED.search(answer).group(0)!r}"
        )
    if WINNER.search(answer):
        errors.append(f"line {n}: answer declares a winner")
    if JOKE_LABEL.search(answer):
        errors.append(f"line {n}: labeled joke")
    if SECRET.search(line):
        errors.append(f"line {n}: looks like a secret")
    if len(answer) > 700:
        errors.append(f"line {n}: answer is too long for spoken use")

if counts["henad"] != counts["nous"]:
    errors.append(
        f"Henad lines ({counts['henad']}) and Nous lines ({counts['nous']}) must match one to one"
    )

print(
    f"{len(lines)} examples: {counts['henad']} Henad, {counts['nous']} Nous, {counts['summary']} combined summaries"
)
if errors:
    print("\n".join(errors))
    sys.exit(1)
print("OK")
