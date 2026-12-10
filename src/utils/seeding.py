"""Deterministic seeding for training and retraining."""

from __future__ import annotations

import random
from typing import Any

import numpy as np
import torch


def seed_all(seed: int) -> None:
    """Seed the Python, NumPy, and PyTorch global generators."""
    value = int(seed)
    random.seed(value)
    np.random.seed(value % (2**32))
    torch.manual_seed(value)


def effective_seed(cfg: dict[str, Any]) -> int | None:
    """Return the configured run seed: ``training.seed``, else ``data.seed``."""
    for section in ("training", "data"):
        block = cfg.get(section)
        if isinstance(block, dict) and block.get("seed") is not None:
            return int(block["seed"])
    return None
