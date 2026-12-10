"""Frozen, reproducible next-day Tmax forecast evaluation.

One command (repo root):  make forecast-eval
Equivalent:               python3 eval/forecast/run_forecast.py

Data: NOAA GHCNd station USW00094728 (NY Central Park), snapshot committed at
eval/forecast/data/weather_central_park.csv and verified against
eval/forecast/snapshot_manifest.json (SHA-256 + fetch date) before any number
is produced. If the snapshot is missing, pass --fetch to download it again via
the repo fetcher (free NOAA public-domain data); a re-fetch whose bytes differ
from the manifest fails loudly rather than silently changing the numbers.

Pre-registered windows (label dates, next-day Tmax):
  validation 2009-10-31 .. 2017-01-06
  test       2017-01-07 .. 2025-12-31
Every model is fit only on rows strictly before the scored window. Seeds are
fixed (SEED=0 everywhere). The production transformer/blend (production.py)
and enriched challenger candidates are scored under the same protocol:
challengers are selected on validation MAE only, and the test window is
scored afterwards for the selected challenger alone. See REPORT.md.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SEED = 0
VAL = ("2009-10-31", "2017-01-06")
TEST = ("2017-01-07", "2025-12-31")
QUANTILES = (0.1, 0.5, 0.9)
BLOCK = 14
N_RESAMPLES = 2000
LAGS = (1, 2, 3, 7, 14, 28)
COVARIATES = ["tmin_c", "prcp_mm", "snow_mm", "snwd_mm", "awnd_ms"]


def _load_classical() -> Any:
    """Load src/evaluation/classical.py by path (avoids torch-importing package)."""
    path = ROOT / "src" / "evaluation" / "classical.py"
    spec = importlib.util.spec_from_file_location("henad_classical", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


classical = _load_classical()


def _load_production() -> Any:
    """Load eval/forecast/production.py by path (torch boundary, see there)."""
    path = HERE / "production.py"
    spec = importlib.util.spec_from_file_location("henad_production", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    # production.py resolves the repo root from its own file location.
    sys.path.insert(0, str(ROOT))
    spec.loader.exec_module(module)
    return module


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_snapshot(csv_path: Path, manifest_path: Path) -> dict[str, Any]:
    manifest = json.loads(manifest_path.read_text())
    digest = sha256_file(csv_path)
    if digest != manifest["sha256"]:
        raise SystemExit(
            f"Snapshot hash mismatch: {digest} != manifest {manifest['sha256']}. "
            "Refusing to score a different dataset than the one registered."
        )
    return manifest


def persistence(values: np.ndarray, rows: np.ndarray) -> np.ndarray:
    return values[rows - 1]


def seasonal_naive(
    values: np.ndarray, dates: np.ndarray, rows: np.ndarray
) -> np.ndarray:
    lookup = dict(zip(dates, values, strict=True))
    out = []
    for row in rows:
        stamp = pd.Timestamp(dates[row])
        try:
            prev = stamp.replace(year=stamp.year - 1)
        except ValueError:  # Feb 29 -> Feb 28
            prev = pd.Timestamp(year=stamp.year - 1, month=2, day=28)
        out.append(lookup[np.datetime64(prev.date(), "D")])
    return np.asarray(out, dtype=float)


def pinball(y: np.ndarray, q_pred: np.ndarray, q: float) -> float:
    err = y - q_pred
    return float(np.mean(np.maximum(q * err, (q - 1) * err)))


def crps_from_quantiles(
    y: np.ndarray, preds: np.ndarray, quantiles: tuple[float, ...]
) -> float:
    """CRPS approximated as 2 * integral of pinball loss over q in [0, 1].

    Endpoint quantiles are held flat (q=0 -> lowest fitted quantile, q=1 ->
    highest), which makes the estimator exact for a point forecast:
    CRPS(point) = |y - f|.
    """
    levels = np.array([0.0, *quantiles, 1.0])
    losses = []
    for i, q in enumerate(levels):
        col = preds[:, 0] if q == 0.0 else preds[:, -1] if q == 1.0 else preds[:, i - 1]
        losses.append(pinball(y, col, float(q)))
    return float(2.0 * np.trapezoid(np.asarray(losses), levels))  # type: ignore[attr-defined]


def _design(
    frame: pd.DataFrame,
    values: np.ndarray,
    dates: np.ndarray,
    clim: np.ndarray,
    fit_end: int,
    rows: np.ndarray,
) -> np.ndarray:
    anomaly = values - clim
    doy = pd.to_datetime(dates).dayofyear.to_numpy(dtype=float)
    angle = 2 * np.pi * doy / 365.25
    cols: list[np.ndarray] = [clim[rows], np.sin(angle[rows]), np.cos(angle[rows])]
    for lag in LAGS:
        cols.append(anomaly[rows - lag])
    cols.append(
        np.stack([anomaly[rows - lag] for lag in range(1, 8)], axis=1).mean(axis=1)
    )
    for name in COVARIATES:
        col = pd.to_numeric(frame[name], errors="coerce").to_numpy(dtype=float)
        fill = (
            float(np.nanmedian(col[:fit_end]))
            if np.isfinite(col[:fit_end]).any()
            else 0.0
        )
        lagged = col[rows - 1]
        cols.append(np.where(np.isfinite(lagged), lagged, fill))
        if np.isnan(col[:fit_end]).any():
            cols.append(np.isnan(lagged).astype(float))
    return np.column_stack(cols)


ENRICHED_LAGS = (1, 2, 3, 4, 5, 7, 10, 14, 21, 28, 60, 90, 365)
CANDIDATE_NAMES = (
    "enriched_gradient_boosting",
    "enriched_ridge",
    "stacked_enriched",
)


def _enriched_design(
    frame: pd.DataFrame,
    values: np.ndarray,
    dates: np.ndarray,
    clim: np.ndarray,
    fit_end: int,
    rows: np.ndarray,
) -> np.ndarray:
    """Lag/rolling/harmonic design for the challenger candidates.

    Everything is a function of rows strictly before each label row (lags
    start at 1), and covariate fills are medians of rows before ``fit_end``,
    so no scored-window information enters the features.
    """
    anomaly = values - clim
    doy = pd.to_datetime(dates).dayofyear.to_numpy(dtype=float)
    cols: list[np.ndarray] = [clim[rows], doy[rows] / 365.25]
    for k in (1, 2, 3):
        angle = 2 * np.pi * k * doy / 365.25
        cols.append(np.sin(angle[rows]))
        cols.append(np.cos(angle[rows]))
    for lag in ENRICHED_LAGS:
        cols.append(anomaly[rows - lag])
        cols.append(values[rows - lag])
    for width in (3, 7, 14, 28, 60):
        window = np.stack([anomaly[rows - lag] for lag in range(1, width + 1)], axis=1)
        cols.append(window.mean(axis=1))
        cols.append(window.std(axis=1))
        cols.append(window.max(axis=1))
        cols.append(window.min(axis=1))
        raw = np.stack([values[rows - lag] for lag in range(1, width + 1)], axis=1)
        cols.append(raw.mean(axis=1))
    cols.append(anomaly[rows - 1] - anomaly[rows - 2])
    cols.append(anomaly[rows - 1] - anomaly[rows - 7])
    cols.append(anomaly[rows - 1] - anomaly[rows - 28])
    recent = np.stack([anomaly[rows - lag] for lag in range(1, 8)], axis=1).mean(axis=1)
    prior = np.stack([anomaly[rows - lag] for lag in range(8, 29)], axis=1).mean(axis=1)
    cols.append(recent - prior)
    for name in COVARIATES:
        col = pd.to_numeric(frame[name], errors="coerce").to_numpy(dtype=float)
        fill = (
            float(np.nanmedian(col[:fit_end]))
            if np.isfinite(col[:fit_end]).any()
            else 0.0
        )
        filled = np.where(np.isfinite(col), col, fill)
        for lag in (1, 2, 7):
            cols.append(filled[rows - lag])
        rolling = np.stack([filled[rows - lag] for lag in range(1, 8)], axis=1)
        cols.append(rolling.mean(axis=1))
        if np.isnan(col[:fit_end]).any():
            cols.append(np.isnan(col[rows - 1]).astype(float))
    tmin = pd.to_numeric(frame["tmin_c"], errors="coerce").to_numpy(dtype=float)
    tmin_fill = (
        float(np.nanmedian(tmin[:fit_end]))
        if np.isfinite(tmin[:fit_end]).any()
        else 0.0
    )
    tmin_filled = np.where(np.isfinite(tmin), tmin, tmin_fill)
    cols.append(values[rows - 1] - tmin_filled[rows - 1])
    return np.column_stack(cols)


def _enriched_models() -> dict[str, Any]:
    return {
        "enriched_gradient_boosting": HistGradientBoostingRegressor(
            loss="squared_error",
            max_depth=2,
            learning_rate=0.05,
            max_iter=400,
            min_samples_leaf=30,
            l2_regularization=1.0,
            random_state=SEED,
        ),
        "enriched_ridge": make_pipeline(StandardScaler(), Ridge(alpha=10.0)),
        "_hgb_absolute": HistGradientBoostingRegressor(
            loss="absolute_error",
            max_depth=3,
            learning_rate=0.05,
            max_iter=300,
            min_samples_leaf=20,
            l2_regularization=1.0,
            random_state=SEED,
        ),
    }


def candidate_forecasts(
    frame: pd.DataFrame,
    values: np.ndarray,
    dates: np.ndarray,
    rows: np.ndarray,
    names: tuple[str, ...] = CANDIDATE_NAMES,
) -> dict[str, np.ndarray]:
    """Challenger point forecasts; the stack's meta-learner is fit on an
    inner slice (latest 20% of fitting labels), never on the scored window."""
    first = int(rows.min())
    doy = classical._day_of_year(dates)
    clim = classical._climatology(values, doy, first, half_window=7)
    origin = max(ENRICHED_LAGS)
    fit_rows = np.arange(origin, first)
    x_fit = _enriched_design(frame, values, dates, clim, first, fit_rows)
    y_fit = (values - clim)[fit_rows]
    x_out = _enriched_design(frame, values, dates, clim, first, rows)
    out: dict[str, np.ndarray] = {}
    models = _enriched_models()
    for name in ("enriched_gradient_boosting", "enriched_ridge"):
        if name not in names:
            continue
        model = models[name]
        model.fit(x_fit, y_fit)
        out[name] = clim[rows] + model.predict(x_out)
    if "stacked_enriched" in names:
        cut = int(len(fit_rows) * 0.8)
        inner_fit, inner_rows = fit_rows[:cut], fit_rows[cut:]
        x_inner_fit = _enriched_design(frame, values, dates, clim, first, inner_fit)
        x_inner = _enriched_design(frame, values, dates, clim, first, inner_rows)
        y_inner_fit = (values - clim)[inner_fit]
        y_inner = (values - clim)[inner_rows]
        base_names = ("enriched_gradient_boosting", "enriched_ridge", "_hgb_absolute")
        inner_preds, out_preds = [], []
        for base in base_names:
            inner_model = _enriched_models()[base]
            inner_model.fit(x_inner_fit, y_inner_fit)
            inner_preds.append(inner_model.predict(x_inner))
            full_model = _enriched_models()[base]
            full_model.fit(x_fit, y_fit)
            out_preds.append(full_model.predict(x_out))
        inner_matrix = np.column_stack(inner_preds)
        best_alpha, best_inner_mae = 10.0, float("inf")
        for alpha in (0.1, 1.0, 10.0, 100.0):
            meta = make_pipeline(StandardScaler(), Ridge(alpha=alpha))
            meta.fit(inner_matrix, y_inner)
            inner_mae = float(np.mean(np.abs(meta.predict(inner_matrix) - y_inner)))
            if inner_mae < best_inner_mae:
                best_alpha, best_inner_mae = alpha, inner_mae
        meta = make_pipeline(StandardScaler(), Ridge(alpha=best_alpha))
        meta.fit(inner_matrix, y_inner)
        out["stacked_enriched"] = clim[rows] + meta.predict(np.column_stack(out_preds))
    return out


def select_candidate(validation_methods: dict[str, Any]) -> str:
    """Pick the challenger champion on validation MAE only.

    This is the only place a challenger is chosen; the test window is scored
    afterwards, for the returned name alone.
    """
    scored = {
        name: float(validation_methods[name]["mae"])
        for name in CANDIDATE_NAMES
        if name in validation_methods
    }
    if not scored:
        raise ValueError("No challenger candidates were scored on validation.")
    return min(scored, key=scored.get)


def quantile_forecasts(
    frame: pd.DataFrame, values: np.ndarray, dates: np.ndarray, rows: np.ndarray
) -> np.ndarray:
    first = int(rows.min())
    doy = classical._day_of_year(dates)
    clim = classical._climatology(values, doy, first, half_window=7)
    origin = max(LAGS)
    fit_rows = np.arange(origin, first)
    x_fit = _design(frame, values, dates, clim, first, fit_rows)
    y_fit = (values - clim)[fit_rows]
    x_out = _design(frame, values, dates, clim, first, rows)
    preds = []
    for q in QUANTILES:
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=q,
            max_depth=3,
            learning_rate=0.05,
            max_iter=200,
            min_samples_leaf=20,
            l2_regularization=1.0,
            random_state=SEED,
        )
        model.fit(x_fit, y_fit)
        preds.append(clim[rows] + model.predict(x_out))
    stacked = np.column_stack(preds)
    return np.maximum.accumulate(stacked, axis=1)  # enforce q10 <= q50 <= q90


def _quantile_enriched_fit(
    frame: pd.DataFrame,
    values: np.ndarray,
    dates: np.ndarray,
    clim: np.ndarray,
    fit_end: int,
    fit_rows: np.ndarray,
    rows: np.ndarray,
) -> np.ndarray:
    x_fit = _enriched_design(frame, values, dates, clim, fit_end, fit_rows)
    y_fit = (values - clim)[fit_rows]
    x_out = _enriched_design(frame, values, dates, clim, fit_end, rows)
    preds = []
    for q in QUANTILES:
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=q,
            max_depth=2,
            learning_rate=0.05,
            max_iter=400,
            min_samples_leaf=30,
            l2_regularization=1.0,
            random_state=SEED,
        )
        model.fit(x_fit, y_fit)
        preds.append(clim[rows] + model.predict(x_out))
    return np.maximum.accumulate(np.column_stack(preds), axis=1)


def quantile_enriched_forecasts(
    frame: pd.DataFrame, values: np.ndarray, dates: np.ndarray, rows: np.ndarray
) -> np.ndarray:
    """Quantile HistGB on the enriched design, conformally widened.

    The q10-q90 interval is expanded by the split-conformal delta computed
    on the latest 20% of the fitting labels (models for that slice are fit
    on the earlier 80% only): delta is the finite-sample 80th percentile of
    ``max(q10 - y, y - q90)``, floored at zero. The scored window never
    enters the calibration.
    """
    first = int(rows.min())
    doy = classical._day_of_year(dates)
    clim = classical._climatology(values, doy, first, half_window=7)
    origin = max(ENRICHED_LAGS)
    fit_rows = np.arange(origin, first)
    cut = int(len(fit_rows) * 0.8)
    inner_rows = fit_rows[cut:]
    inner_preds = _quantile_enriched_fit(
        frame, values, dates, clim, first, fit_rows[:cut], inner_rows
    )
    inner_y = values[inner_rows]
    scores = np.maximum(inner_preds[:, 0] - inner_y, inner_y - inner_preds[:, 2])
    n = len(scores)
    rank = min(int(np.ceil((n + 1) * 0.8)), n)
    delta = max(0.0, float(np.sort(scores)[rank - 1]))
    stacked = _quantile_enriched_fit(frame, values, dates, clim, first, fit_rows, rows)
    stacked[:, 0] -= delta
    stacked[:, 2] += delta
    return stacked


def _quantile_block(
    y: np.ndarray, qpreds: np.ndarray, mase_scale: float
) -> dict[str, Any]:
    return {
        "quantiles": list(QUANTILES),
        "pinball_by_quantile": {
            str(q): pinball(y, qpreds[:, i], q) for i, q in enumerate(QUANTILES)
        },
        "pinball_mean": float(
            np.mean([pinball(y, qpreds[:, i], q) for i, q in enumerate(QUANTILES)])
        ),
        "crps_approx": crps_from_quantiles(y, qpreds, QUANTILES),
        "coverage_q10_q90": float(np.mean((y >= qpreds[:, 0]) & (y <= qpreds[:, 2]))),
        "median_metrics": metrics(y, qpreds[:, 1], mase_scale),
    }


def metrics(y: np.ndarray, pred: np.ndarray, mase_scale: float) -> dict[str, float]:
    err = pred - y
    return {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err**2))),
        "mase": float(np.mean(np.abs(err)) / mase_scale),
    }


def bootstrap_improvement(
    y: np.ndarray, reference: np.ndarray, candidate: np.ndarray
) -> dict[str, Any]:
    """Circular block-bootstrap 95% CI for candidate improvement over reference.

    Positive = candidate better. Returns MAE and RMSE improvements.
    """
    rng = np.random.default_rng(SEED)
    n = len(y)
    width = min(BLOCK, n)
    n_blocks = int(math.ceil(n / width))
    starts = rng.integers(0, n, size=(N_RESAMPLES, n_blocks))
    idx = (
        (
            (starts[:, :, None] + np.arange(width)[None, None, :]).reshape(
                N_RESAMPLES, -1
            )[:, :n]
        )
        % n
    )
    out: dict[str, Any] = {}
    for label, fn in (
        ("mae", lambda e: np.mean(np.abs(e), axis=1)),
        ("rmse", lambda e: np.sqrt(np.mean(e**2, axis=1))),
    ):
        ref_err = (reference - y)[idx]
        cand_err = (candidate - y)[idx]
        deltas = fn(ref_err) - fn(cand_err)
        point = float(fn((reference - y)[None, :])[0] - fn((candidate - y)[None, :])[0])
        out[label] = {
            "improvement": point,
            "ci95": [
                float(np.quantile(deltas, 0.025)),
                float(np.quantile(deltas, 0.975)),
            ],
            "excludes_zero": bool(
                np.quantile(deltas, 0.025) > 0 or np.quantile(deltas, 0.975) < 0
            ),
        }
    return out


def score_window(
    frame: pd.DataFrame,
    window: tuple[str, str],
    *,
    candidate_names: tuple[str, ...] = CANDIDATE_NAMES,
    production: dict[str, Any] | None = None,
) -> dict[str, Any]:
    dates = pd.to_datetime(frame["date"]).to_numpy(dtype="datetime64[D]")
    values = frame["temperature_c"].to_numpy(dtype=float)
    mask = (dates >= np.datetime64(window[0])) & (dates <= np.datetime64(window[1]))
    rows = np.flatnonzero(mask)
    y = values[rows]
    first = int(rows.min())
    mase_scale = float(np.mean(np.abs(np.diff(values[:first])))) if first > 1 else 1.0

    preds: dict[str, np.ndarray] = {
        "persistence": persistence(values, rows),
        "seasonal_naive": seasonal_naive(values, dates, rows),
    }
    cov = classical.covariate_frame(frame, list(COVARIATES), first)
    preds.update(
        classical.score_classical_baselines(
            values, rows, dates=dates, covariates=cov, seed=SEED
        )
    )
    # classical keys: climatology, anomaly_ar, ridge, gradient_boosting
    preds.update(candidate_forecasts(frame, values, dates, rows, candidate_names))
    production_meta: dict[str, Any] | None = None
    if production is not None:
        transformer = np.asarray(production["transformer"], dtype=float)
        if len(transformer) != len(rows):
            raise ValueError("Production forecasts do not align with the window.")
        weight = float(production["blend_weight"])
        preds["production_transformer"] = transformer
        preds["production_blend"] = (
            weight * transformer + (1.0 - weight) * preds["gradient_boosting"]
        )
        production_meta = {
            "config": production["config"],
            "blend_with": production["blend_with"],
            "blend_weight_transformer": weight,
            "best_epoch": production["best_epoch"],
            "n_train_windows": production["n_train_windows"],
        }
    qpreds = quantile_forecasts(frame, values, dates, rows)
    q_enriched = quantile_enriched_forecasts(frame, values, dates, rows)

    result: dict[str, Any] = {
        "window": list(window),
        "n": int(len(rows)),
        "start": str(dates[rows[0]]),
        "end": str(dates[rows[-1]]),
        "mase_scale_fit_period": mase_scale,
        "methods": {name: metrics(y, p, mase_scale) for name, p in preds.items()},
        "quantile_gradient_boosting": _quantile_block(y, qpreds, mase_scale),
        "quantile_enriched_gradient_boosting": _quantile_block(
            y, q_enriched, mase_scale
        ),
    }
    if production_meta is not None:
        result["production"] = production_meta
    candidate = preds["gradient_boosting"]
    result["bootstrap_gradient_boosting_vs"] = {
        name: bootstrap_improvement(y, p, candidate)
        for name, p in preds.items()
        if name != "gradient_boosting"
    }
    # Improvement of each challenger / production forecast over HistGB.
    result["bootstrap_vs_gradient_boosting"] = {
        name: bootstrap_improvement(y, candidate, preds[name])
        for name in preds
        if name not in ("gradient_boosting",)
        and name in (*CANDIDATE_NAMES, "production_transformer", "production_blend")
    }
    if "stacked_enriched" in preds and "production_blend" in preds:
        # Head-to-head for the champion discussion; not used for selection.
        result["bootstrap_stacked_vs_production_blend"] = bootstrap_improvement(
            y, preds["production_blend"], preds["stacked_enriched"]
        )
    return result


def rescore_markets(path: Path) -> dict[str, Any]:
    """Rescore the committed market comparison from its per-series results.

    In return space the zero-return forecast and price persistence are the
    same forecast, so `persistence_rmse` in results/market_forecasts.json is
    scored against both names here. No model is retrained in this step.
    """
    data = json.loads(path.read_text())
    series = [s for s in data["series"] if s.get("model_rmse") is not None]

    def block(rows: list[dict[str, Any]]) -> dict[str, Any]:
        ratios = np.array([r["rmse_ratio_vs_persistence"] for r in rows], dtype=float)
        beats = int(sum(bool(r["beats_persistence_rmse"]) for r in rows))
        # two-sided sign test under p=0.5 (exact binomial tail via math.comb)
        n, k = len(rows), beats
        tail = sum(math.comb(n, i) for i in range(0, min(k, n - k) + 1)) / (2**n)
        return {
            "n_series": n,
            "n_beat_zero_return_persistence": beats,
            "share_beat": beats / n if n else None,
            "median_rmse_ratio_vs_zero_return_persistence": float(np.median(ratios)),
            "mean_rmse_ratio": float(np.mean(ratios)),
            "sign_test_p_two_sided": float(min(1.0, 2 * tail)),
            "median_directional_accuracy": float(
                np.median([r["directional_accuracy"] for r in rows])
            ),
            "median_positive_fraction_always_long": float(
                np.median([r["positive_fraction"] for r in rows])
            ),
        }

    groups = {
        g: block([s for s in series if s["group"] == g])
        for g in ("stocks", "fx", "crypto", "commodities")
    }
    return {
        "source_file": str(path.relative_to(ROOT)),
        "overall": block(series),
        "groups": groups,
        "note": "Rescored from committed per-series holdout scores; not retrained. "
        "Zero-return and price persistence are identical forecasts in return space.",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--csv", default=str(HERE / "data" / "weather_central_park.csv")
    )
    parser.add_argument("--manifest", default=str(HERE / "snapshot_manifest.json"))
    parser.add_argument(
        "--markets", default=str(ROOT / "results" / "market_forecasts.json")
    )
    parser.add_argument("--out", default=str(HERE / "results.json"))
    parser.add_argument(
        "--fetch", action="store_true", help="re-download the NOAA snapshot first"
    )
    parser.add_argument(
        "--no-production",
        action="store_true",
        help="skip the production transformer/blend (needs torch)",
    )
    args = parser.parse_args(argv)

    csv_path = Path(args.csv)
    if args.fetch or not csv_path.exists():
        sys.path.insert(0, str(ROOT))
        from src.data.weather import fetch_weather  # free NOAA public-domain download

        csv_path.parent.mkdir(parents=True, exist_ok=True)
        fetch_weather(csv_path)
    manifest = verify_snapshot(csv_path, Path(args.manifest))
    frame = pd.read_csv(csv_path)
    if frame["date"].iloc[0] != "1981-01-01" or frame["date"].iloc[-1] != "2025-12-31":
        raise SystemExit("Snapshot date span is not 1981-01-01..2025-12-31")

    production_val: dict[str, Any] | None = None
    production_test: dict[str, Any] | None = None
    production_status: dict[str, Any] = {
        "status": "skipped",
        "reason": "--no-production",
    }
    if not args.no_production:
        try:
            # Lazy boundary: production.py needs the repo torch stack, the
            # classical eval does not. See production.py's docstring.
            production_module = _load_production()

            production_val = production_module.production_forecasts(
                csv_path, "validation"
            )
            production_status = {"status": "scored"}
        except Exception as exc:  # recorded, not hidden: classical eval still runs
            production_status = {
                "status": "unavailable",
                "reason": f"{type(exc).__name__}: {exc}",
            }
            print(f"production transformer unavailable: {production_status['reason']}")

    # Validation first, for every challenger. The champion is chosen on
    # validation MAE alone; only then is the test window scored, and only
    # for that one challenger (plus the frozen baselines/production recipe,
    # whose hyperparameters were fixed before this eval existed).
    validation = score_window(frame, VAL, production=production_val)
    selected = select_candidate(validation["methods"])
    if production_val is not None:
        try:
            production_test = production_module.production_forecasts(csv_path, "test")
        except Exception as exc:
            production_status = {
                "status": "unavailable",
                "reason": f"{type(exc).__name__}: {exc}",
            }
            print(
                f"production transformer (test) unavailable: {production_status['reason']}"
            )
    test = score_window(
        frame, TEST, candidate_names=(selected,), production=production_test
    )

    # Quantile champion likewise by validation CRPS only.
    quantile_selected = min(
        ("quantile_gradient_boosting", "quantile_enriched_gradient_boosting"),
        key=lambda name: float(validation[name]["crps_approx"]),
    )
    results: dict[str, Any] = {
        "station": manifest["station"],
        "snapshot": manifest,
        "seed": SEED,
        "block": BLOCK,
        "n_resamples": N_RESAMPLES,
        "production_transformer": production_status,
        "candidate_selection": {
            "rule": "lowest validation MAE among challenger candidates; "
            "test scored only for the selected candidate",
            "candidates": list(CANDIDATE_NAMES),
            "validation_mae": {
                name: validation["methods"][name]["mae"] for name in CANDIDATE_NAMES
            },
            "selected": selected,
            "quantile_rule": "lowest validation CRPS (approx.)",
            "quantile_selected": quantile_selected,
        },
        "validation": validation,
        "test": test,
        "markets_rescore": rescore_markets(Path(args.markets)),
    }
    Path(args.out).write_text(json.dumps(results, indent=2) + "\n")
    for name in ("validation", "test"):
        w = results[name]
        print(f"\n{name} {w['start']}..{w['end']} n={w['n']}")
        for method, m in sorted(w["methods"].items(), key=lambda kv: kv[1]["rmse"]):
            print(
                f"  {method:<28} MAE={m['mae']:.4f} RMSE={m['rmse']:.4f} MASE={m['mase']:.4f}"
            )
        q = w["quantile_gradient_boosting"]
        print(
            f"  quantile HGB pinball={q['pinball_mean']:.4f} CRPS~={q['crps_approx']:.4f} "
            f"q10-q90 coverage={q['coverage_q10_q90']:.3f}"
        )
        qe = w["quantile_enriched_gradient_boosting"]
        print(
            f"  quantile enriched pinball={qe['pinball_mean']:.4f} CRPS~={qe['crps_approx']:.4f} "
            f"q10-q90 coverage={qe['coverage_q10_q90']:.3f}"
        )
    print(f"\nselected candidate (validation only): {selected}")
    print(f"selected quantile (validation only): {quantile_selected}")
    print(f"\nwrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
