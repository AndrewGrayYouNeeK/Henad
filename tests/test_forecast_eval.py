"""Tests for the frozen forecast evaluation (eval/forecast)."""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fc = _load("forecast_eval", "eval/forecast/run_forecast.py")


def test_snapshot_matches_manifest() -> None:
    manifest = json.loads((ROOT / "eval/forecast/snapshot_manifest.json").read_text())
    csv_path = ROOT / "eval/forecast/data/weather_central_park.csv"
    assert hashlib.sha256(csv_path.read_bytes()).hexdigest() == manifest["sha256"]
    assert manifest["station"] == "USW00094728"
    assert manifest["windows"] == {
        "validation": ["2009-10-31", "2017-01-06"],
        "test": ["2017-01-07", "2025-12-31"],
    }


def test_crps_of_point_forecast_is_absolute_error() -> None:
    y = np.array([10.0, 20.0])
    point = np.array([[9.0, 9.0, 9.0], [22.0, 22.0, 22.0]])
    assert abs(fc.crps_from_quantiles(y, point, (0.1, 0.5, 0.9)) - 1.5) < 1e-9


def test_persistence_and_seasonal_naive() -> None:
    values = np.arange(800, dtype=float)
    dates = np.arange("2020-01-01", "2022-03-10", dtype="datetime64[D]")
    values = values[: len(dates)]
    rows = np.array([400, 401])
    assert fc.persistence(values, rows).tolist() == [399.0, 400.0]
    seasonal = fc.seasonal_naive(values, dates, rows)
    # Row 400 is 2021-02-04; same day in leap year 2020 is row 34.
    assert seasonal.tolist() == [34.0, 35.0]


def test_bootstrap_identical_forecasts_have_zero_improvement() -> None:
    rng = np.random.default_rng(0)
    y = rng.normal(size=60)
    pred = y + rng.normal(scale=0.1, size=60)
    out = fc.bootstrap_improvement(y, pred, pred)
    assert out["mae"]["improvement"] == 0.0
    assert out["rmse"]["ci95"][0] <= 0.0 <= out["rmse"]["ci95"][1]


def test_results_file_windows_and_methods() -> None:
    results = json.loads((ROOT / "eval/forecast/results.json").read_text())
    assert results["validation"]["n"] == 2625
    assert results["test"]["n"] == 3281
    expected = {
        "persistence",
        "seasonal_naive",
        "climatology",
        "anomaly_ar",
        "ridge",
        "gradient_boosting",
    }
    assert expected <= set(results["test"]["methods"])
    for method in expected:
        assert set(results["test"]["methods"][method]) == {"mae", "rmse", "mase"}
