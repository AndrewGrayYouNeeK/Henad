"""Production transformer scoring for the frozen forecast evaluation.

This module is imported lazily by ``run_forecast.py``: the classical eval
only needs numpy/pandas/scikit-learn, while the production recipe needs the
repo's torch stack. Training follows the shipped configs exactly:

- validation window: ``config/weather.yaml`` (best checkpoint on validation
  loss, patience 5, at most 20 epochs, seed 0);
- test window: ``config/weather_refit.yaml`` (17 epochs, ``checkpoint_rule:
  last`` — 17 was the decision-validation best epoch; it is not chosen here).

In both cases windows come from ``prepare_csv_series`` (the shared builder
from ``src/data/windows.py``), so the 10-feature windows scored here are the
same windows training and serving use. The blend is the shipped fixed
0.5 * transformer + 0.5 * HistGradientBoosting average; the weight is read
from the config and never fit on the scored window.
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[2]

_CONFIGS = {
    "validation": "config/weather.yaml",
    "test": "config/weather_refit.yaml",
}


def production_forecasts(snapshot_csv: Path, window_name: str) -> dict[str, Any]:
    """Train the production recipe and return forecasts for one window.

    Returns ``{"transformer": preds, "blend_weight": w, "best_epoch": ...,
    "config": path}`` where ``preds`` are aligned with the window's label
    rows in ``prepare_csv_series`` order. The caller blends with its own
    frozen HistGradientBoosting predictions (same classical fit the shipped
    holdout scorer uses).
    """
    # Imported here because this module itself is the lazy boundary: callers
    # import it only when the torch stack is wanted.
    import torch

    from src.data.windows import prepare_csv_series
    from src.inference.predictor import Predictor
    from src.models.registry import build_model
    from src.training.trainer import TimeSeriesTrainer
    from src.utils.config import load_config, merge_config

    if window_name not in _CONFIGS:
        raise ValueError(f"Unknown window {window_name!r}.")
    config_rel = _CONFIGS[window_name]
    base_cfg = load_config(config_rel)
    with tempfile.TemporaryDirectory(prefix="henad-production-") as tmp:
        tmp_path = Path(tmp)
        overrides: dict[str, Any] = {
            "data": {"path": str(snapshot_csv)},
            "training": {"checkpoint_dir": str(tmp_path / "ckpt")},
            "storage": {"db_path": str(tmp_path / "experiments.db")},
        }
        trainer = TimeSeriesTrainer(config_rel, overrides=overrides)
        result = trainer.train(checkpoint_name="production.pt")
        cfg = merge_config(base_cfg, overrides)
        prepared = prepare_csv_series(cfg["data"])
        indexes = (
            prepared.val_index if window_name == "validation" else prepared.test_index
        )
        if len(indexes) == 0:
            raise ValueError(f"Production {window_name} split is empty.")
        checkpoint = tmp_path / "ckpt" / "production.pt"
        model = build_model(cfg)
        predictor = Predictor.from_checkpoint(model, checkpoint, device="cpu")
        inputs = prepared.inputs[indexes]
        preds: list[np.ndarray] = []
        with torch.no_grad():
            for start in range(0, len(inputs), 256):
                batch = predictor.predict(inputs[start : start + 256])
                preds.append(batch.cpu().numpy().reshape(-1))
        blend_weight = float(cfg["data"].get("blend_weight", 0.5))
        return {
            "transformer": np.concatenate(preds),
            "blend_weight": blend_weight,
            "blend_with": str(cfg["data"].get("blend_with", "gradient_boosting")),
            "best_epoch": int(result.get("best_epoch", 0) or 0),
            "config": config_rel,
            "n_train_windows": int(len(prepared.train_index)),
        }
