#!/usr/bin/env python3
"""Check a single-host chat JSONL before you train on it.

Run from the repo root:
  python3 training/tools/validate_dataset.py
  python3 training/tools/validate_dataset.py training/henad_chat.jsonl
  python3 training/tools/validate_dataset.py training/nous_chat.jsonl

It checks that every line is valid JSON, roles are in the right order, the system prompt matches
the matching system_prompt*.txt, the canonical creator answer is word-for-word right, nothing looks like
a secret, and no hidden-reasoning tags slipped in. Exit code 0 means all good.
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent

SECRET_PATTERNS = [
    r"sk-[A-Za-z0-9]{16,}", r"ghp_[A-Za-z0-9]{20,}", r"github_pat_[A-Za-z0-9_]{20,}",
    r"AKIA[0-9A-Z]{16}", r"xox[baprs]-[A-Za-z0-9-]{10,}", r"Bearer\s+[A-Za-z0-9._-]{20,}",
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r"\b[a-f0-9]{40,}\b",
]
BAD_TAGS = ["<think>", "</think>", "<analysis>", "chain of thought:", "analysis:"]
ADULT = re.compile(
    r"\b(after[ -]?dark|nsfw|porn\w*|erotic\w*|hand ?job|orgasm\w*|semen)\b",
    re.I,
)
# Model/provider names in *assistant* answers (user questions may name them to refuse).
MODEL_LEAK = re.compile(
    r"\b(qwen|glm-|gemma|gpt-?oss|chatgpt|llama|mistral|deepseek|openai|anthropic|claude|"
    r"gemini|zhipu|alibaba|workers ai|cloudflare workers ai)\b",
    re.I,
)

def resolve_target(arg: str | None) -> tuple[Path, Path, str, str]:
    """Return (data_path, system_path, creator_snippet, label)."""
    if arg is None:
        data = HERE / "henad_chat.jsonl"
    else:
        data = Path(arg)
        if not data.is_absolute():
            data = (Path.cwd() / data).resolve()
            if not data.exists():
                data = (HERE / Path(arg).name).resolve()
    name = data.name.lower()
    if "nous" in name:
        system = HERE / "system_prompt_nous.txt"
        creator = 'created by and are owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique")'
        label = "Nous"
    else:
        system = HERE / "system_prompt.txt"
        creator = 'created by and is owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique")'
        label = "Henad"
    return data, system, creator, label


def main() -> int:
    arg = sys.argv[1] if len(sys.argv) > 1 else None
    data, system_path, creator, label = resolve_target(arg)
    if not data.exists():
        print(f"missing data file: {data}")
        return 1
    system = system_path.read_text(encoding="utf-8").strip()
    errors, creator_hits, multi = [], 0, 0
    lines = data.read_text(encoding="utf-8").splitlines()
    firsts = set()
    for n, line in enumerate(lines, 1):
        try:
            msgs = json.loads(line)["messages"]
        except Exception as exc:  # noqa: BLE001
            errors.append(f"line {n}: bad JSON ({exc})")
            continue
        if msgs[0]["role"] != "system" or msgs[0]["content"].strip() != system:
            errors.append(f"line {n}: system message must match {system_path.name}")
        roles = [m["role"] for m in msgs[1:]]
        if not roles or roles[0] != "user" or roles[-1] != "assistant" or any(
            r != ("user" if i % 2 == 0 else "assistant") for i, r in enumerate(roles)
        ):
            errors.append(f"line {n}: roles must alternate user/assistant, starting with user and ending with assistant")
        if len(roles) > 2:
            multi += 1
        for m in msgs:
            text = m["content"]
            if not text.strip():
                errors.append(f"line {n}: empty message")
            for pat in SECRET_PATTERNS:
                if re.search(pat, text):
                    errors.append(f"line {n}: looks like a secret ({pat})")
            for tag in BAD_TAGS:
                if tag in text.lower():
                    errors.append(f"line {n}: hidden-reasoning marker {tag!r}")
            if m["role"] != "system" and ADULT.search(text):
                errors.append(f"line {n}: adult/after-dark term {ADULT.search(text).group(0)!r}")
            if m["role"] == "assistant" and MODEL_LEAK.search(text):
                # Allow refusing named products when the user asked "are you X?"
                if not re.search(r"\b(nah|no[,.]? I'm|not him|not her|I'm Henad|I'm Nous)\b", text, re.I):
                    errors.append(f"line {n}: assistant leaks model/provider {MODEL_LEAK.search(text).group(0)!r}")
            if m["role"] == "assistant" and "Andrew Gray" in text and creator in text:
                creator_hits += 1
            elif m["role"] == "assistant" and "owned by Andrew Gray" in text:
                errors.append(f"line {n}: creator answer is not word-for-word canonical")
        firsts.add(msgs[1]["content"])

    if creator_hits < 5:
        errors.append(f"only {creator_hits} examples use the canonical creator answer")

    print(f"{label}: {len(lines)} examples ({multi} multi-turn), {creator_hits} use the canonical creator answer")
    if errors:
        print("\n".join(errors))
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
