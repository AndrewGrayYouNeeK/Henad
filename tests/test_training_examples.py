"""The Henad and Henad + Nous example sets must pass their own validators."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _run(script: str) -> str:
    done = subprocess.run(
        [sys.executable, str(ROOT / "training" / "tools" / script)],
        capture_output=True,
        text=True,
        cwd=ROOT,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    return done.stdout


def test_henad_examples_validate() -> None:
    assert "OK" in _run("validate_dataset.py")


def test_joint_examples_validate() -> None:
    out = _run("validate_joint.py")
    assert "OK" in out
    assert "Henad" in out and "Nous" in out
