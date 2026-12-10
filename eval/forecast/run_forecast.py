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
fixed (SEED=0 everywhere). No transformer is trained here: this eval freezes
the classical/quantile comparison that the weekly retrain's blend relies on,
plus the naive baselines it must beat. See REPORT.md for interpretation.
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


def seasonal_naive(values: np.ndarray, dates: np.ndarray, rows: np.ndarray) -> np.ndarray:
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


def crps_from_quantiles(y: np.ndarray, preds: np.ndarray, quantiles: tuple[float, ...]) -> float:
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


def _design(frame: pd.DataFrame, values: np.ndarray, dates: np.ndarray, clim: np.ndarray,
            fit_end: int, rows: np.ndarray) -> np.ndarray:
    anomaly = values - clim
    doy = pd.to_datetime(dates).dayofyear.to_numpy(dtype=float)
    angle = 2 * np.pi * doy / 365.25
    cols: list[np.ndarray] = [clim[rows], np.sin(angle[rows]), np.cos(angle[rows])]
    for lag in LAGS:
        cols.append(anomaly[rows - lag])
    cols.append(np.stack([anomaly[rows - lag] for lag in range(1, 8)], axis=1).mean(axis=1))
    for name in COVARIATES:
        col = pd.to_numeric(frame[name], errors="coerce").to_numpy(dtype=float)
        fill = float(np.nanmedian(col[:fit_end])) if np.isfinite(col[:fit_end]).any() else 0.0
        lagged = col[rows - 1]
        cols.append(np.where(np.isfinite(lagged), lagged, fill))
        if np.isnan(col[:fit_end]).any():
            cols.append(np.isnan(lagged).astype(float))
    return np.column_stack(cols)


def quantile_forecasts(frame: pd.DataFrame, values: np.ndarray, dates: np.ndarray,
                       rows: np.ndarray) -> np.ndarray:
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
            loss="quantile", quantile=q, max_depth=3, learning_rate=0.05,
            max_iter=200, min_samples_leaf=20, l2_regularization=1.0,
            random_state=SEED,
        )
        model.fit(x_fit, y_fit)
        preds.append(clim[rows] + model.predict(x_out))
    stacked = np.column_stack(preds)
    return np.maximum.accumulate(stacked, axis=1)  # enforce q10 <= q50 <= q90


def metrics(y: np.ndarray, pred: np.ndarray, mase_scale: float) -> dict[str, float]:
    err = pred - y
    return {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err**2))),
        "mase": float(np.mean(np.abs(err)) / mase_scale),
    }


def bootstrap_improvement(y: np.ndarray, reference: np.ndarray, candidate: np.ndarray) -> dict[str, Any]:
    """Circular block-bootstrap 95% CI for candidate improvement over reference.

    Positive = candidate better. Returns MAE and RMSE improvements.
    """
    rng = np.random.default_rng(SEED)
    n = len(y)
    width = min(BLOCK, n)
    n_blocks = int(math.ceil(n / width))
    starts = rng.integers(0, n, size=(N_RESAMPLES, n_blocks))
    idx = ((starts[:, :, None] + np.arange(width)[None, None, :]).reshape(N_RESAMPLES, -1)[:, :n]) % n
    out: dict[str, Any] = {}
    for label, fn in (("mae", lambda e: np.mean(np.abs(e), axis=1)),
                      ("rmse", lambda e: np.sqrt(np.mean(e**2, axis=1)))):
        ref_err = (reference - y)[idx]
        cand_err = (candidate - y)[idx]
        deltas = fn(ref_err) - fn(cand_err)
        point = float(fn((reference - y)[None, :])[0] - fn((candidate - y)[None, :])[0])
        out[label] = {
            "improvement": point,
            "ci95": [float(np.quantile(deltas, 0.025)), float(np.quantile(deltas, 0.975))],
            "excludes_zero": bool(np.quantile(deltas, 0.025) > 0 or np.quantile(deltas, 0.975) < 0),
        }
    return out


def score_window(frame: pd.DataFrame, window: tuple[str, str]) -> dict[str, Any]:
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
    preds.update(classical.score_classical_baselines(
        values, rows, dates=dates, covariates=cov, seed=SEED))
    # classical keys: climatology, anomaly_ar, ridge, gradient_boosting
    qpreds = quantile_forecasts(frame, values, dates, rows)

    result: dict[str, Any] = {
        "window": list(window), "n": int(len(rows)),
        "start": str(dates[rows[0]]), "end": str(dates[rows[-1]]),
        "mase_scale_fit_period": mase_scale,
        "methods": {name: metrics(y, p, mase_scale) for name, p in preds.items()},
        "quantile_gradient_boosting": {
            "quantiles": list(QUANTILES),
            "pinball_by_quantile": {str(q): pinball(y, qpreds[:, i], q)
                                    for i, q in enumerate(QUANTILES)},
            "pinball_mean": float(np.mean([pinball(y, qpreds[:, i], q)
                                           for i, q in enumerate(QUANTILES)])),
            "crps_approx": crps_from_quantiles(y, qpreds, QUANTILES),
            "coverage_q10_q90": float(np.mean((y >= qpreds[:, 0]) & (y <= qpreds[:, 2]))),
            "median_metrics": metrics(y, qpreds[:, 1], mase_scale),
        },
    }
    candidate = preds["gradient_boosting"]
    result["bootstrap_gradient_boosting_vs"] = {
        name: bootstrap_improvement(y, p, candidate)
        for name, p in preds.items() if name != "gradient_boosting"
    }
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
        tail = sum(math.comb(n, i) for i in range(0, min(k, n - k) + 1)) / (2 ** n)
        return {
            "n_series": n, "n_beat_zero_return_persistence": beats,
            "share_beat": beats / n if n else None,
            "median_rmse_ratio_vs_zero_return_persistence": float(np.median(ratios)),
            "mean_rmse_ratio": float(np.mean(ratios)),
            "sign_test_p_two_sided": float(min(1.0, 2 * tail)),
            "median_directional_accuracy": float(np.median([r["directional_accuracy"] for r in rows])),
            "median_positive_fraction_always_long": float(np.median([r["positive_fraction"] for r in rows])),
        }
    groups = {g: block([s for s in series if s["group"] == g])
              for g in ("stocks", "fx", "crypto", "commodities")}
    return {"source_file": str(path.relative_to(ROOT)), "overall": block(series),
            "groups": groups,
            "note": "Rescored from committed per-series holdout scores; not retrained. "
                    "Zero-return and price persistence are identical forecasts in return space."}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", default=str(HERE / "data" / "weather_central_park.csv"))
    parser.add_argument("--manifest", default=str(HERE / "snapshot_manifest.json"))
    parser.add_argument("--markets", default=str(ROOT / "results" / "market_forecasts.json"))
    parser.add_argument("--out", default=str(HERE / "results.json"))
    parser.add_argument("--fetch", action="store_true", help="re-download the NOAA snapshot first")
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

    results: dict[str, Any] = {
        "station": manifest["station"], "snapshot": manifest,
        "seed": SEED, "block": BLOCK, "n_resamples": N_RESAMPLES,
        "validation": score_window(frame, VAL),
        "test": score_window(frame, TEST),
        "markets_rescore": rescore_markets(Path(args.markets)),
    }
    Path(args.out).write_text(json.dumps(results, indent=2) + "\n")
    for name in ("validation", "test"):
        w = results[name]
        print(f"\n{name} {w['start']}..{w['end']} n={w['n']}")
        for method, m in sorted(w["methods"].items(), key=lambda kv: kv[1]["rmse"]):
            print(f"  {method:<20} MAE={m['mae']:.4f} RMSE={m['rmse']:.4f} MASE={m['mase']:.4f}")
        q = w["quantile_gradient_boosting"]
        print(f"  quantile HGB pinball={q['pinball_mean']:.4f} CRPS~={q['crps_approx']:.4f} "
              f"q10-q90 coverage={q['coverage_q10_q90']:.3f}")
    print(f"\nwrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
