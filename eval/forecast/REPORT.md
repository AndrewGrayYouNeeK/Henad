# Frozen forecast evaluation — report

All numbers below were computed by the command in this repo on the pinned
snapshot. Nothing here is copied from older reports, and anything that was not
run is left out (see Limitations).

## Reproduce (one command)

```bash
make forecast-eval            # = python3 eval/forecast/run_forecast.py
```

Fast classical/challenger-only run (no torch, ~15 s; skips the production
transformer and records `"production_transformer": {"status": "skipped"}`
in the output instead of its scores):

```bash
.venv/bin/python eval/forecast/run_forecast.py --no-production
```

Retrain the weather champion locally (writes the gitignored `champions/`
and `forecasts/` directories; nothing is published):

```bash
cp eval/forecast/data/weather_central_park.csv data/weather_central_park.csv
.venv/bin/python -m src.retrain --config config/weather.yaml --max-epochs 8 --in-process
```

Docker alternative (classical baselines only; the image in
`eval/forecast/Dockerfile` does not carry the torch stack):

```bash
docker build -f eval/forecast/Dockerfile -t henad-forecast-eval .
docker run --rm henad-forecast-eval
```

Output: `eval/forecast/results.json` (full machine-readable results).

## Data (pinned snapshot)

| Field | Value |
|---|---|
| Station | NOAA GHCNd `USW00094728` — NEW YORK CENTRAL PARK, NY US |
| Target | Next-day maximum temperature (`temperature_c`, °C) |
| Span | 1981-01-01 .. 2025-12-31 (16,436 daily rows, no gaps; fetcher refuses to interpolate) |
| Snapshot file | `eval/forecast/data/weather_central_park.csv` |
| SHA-256 | `3b82618f2da9416a43fb7a1a0d0faf55dfe898ff55d5b65f802ba9096d466fde` |
| Fetched on | 2026-12-10 (`.venv/bin/python -m scripts.fetch_weather`, free NOAA public-domain data, 17 U.S.C. § 105) |
| Licence | Public domain (U.S. government work); redistribution permitted |

The runner verifies the SHA-256 against `snapshot_manifest.json` before
scoring and refuses to run on different bytes. `--fetch` re-downloads from
NOAA NCEI Daily Summaries; a re-fetch that changes the bytes fails the same
check instead of silently changing the numbers.

## Protocol (pre-registered, fixed before scoring)

- Windows (label dates): **validation 2009-10-31 .. 2017-01-06** (n=2,625),
  **test 2017-01-07 .. 2025-12-31** (n=3,281). These match
  `config/weather.yaml`.
- Every method is fit only on rows strictly before the window it is scored
  on (for test, that includes the validation years — the standard refit
  protocol of `config/weather_refit.yaml`). Hyperparameter selection inside
  the classical baselines uses the latest 20% of the *fitting* labels only.
- Seed 0 everywhere (NumPy, scikit-learn `random_state`, bootstrap RNG).
- Baselines: persistence, climatology (circular ±7-day day-of-year mean),
  seasonal naive (same calendar day, previous year), anomaly AR, ridge, and
  HistGradientBoosting (`gradient_boosting`). The last three predict the
  departure from climatology, per `src/evaluation/classical.py`.
- Quantile head: HistGradientBoosting with `loss="quantile"` at
  q = 0.1 / 0.5 / 0.9 on the same lag/climatology design, monotonicity
  enforced. Pinball loss is reported per quantile; CRPS is approximated as
  \(2\int_0^1 \text{pinball}_q\,dq\) over the fitted quantiles with flat tails
  (exact for a point forecast — unit-tested).
- Production transformer/blend (`production.py`): the shipped recipes,
  unchanged. Validation uses `config/weather.yaml` (best checkpoint on
  validation loss, patience 5, ≤20 epochs; this run stopped at epoch 11);
  test uses `config/weather_refit.yaml` (17 epochs, `checkpoint_rule: last`
  — 17 was the decision-validation best epoch, not chosen on test). Windows
  come from the shared `prepare_csv_series` (10 features), and the blend is
  the fixed 0.5 transformer + 0.5 HistGB average from the configs.
- Challenger candidates (new): an enriched design (anomaly/value lags
  1–5, 7, 10, 14, 21, 28, 60, 90, 365; rolling mean/std/min/max over
  3/7/14/28/60 days; annual harmonics k=1–3; 1/7/28-day differences;
  lagged covariates with fit-period median fills). Candidates are
  `enriched_gradient_boosting`, `enriched_ridge`, and `stacked_enriched`
  (a ridge meta-learner over the enriched HGB, an absolute-error HGB, and
  the enriched ridge, fit on the latest 20% of the *fitting* labels with
  its ridge alpha also chosen there). **Selection is validation-only:**
  the champion challenger is the lowest validation MAE, and the test
  window is then scored for that candidate alone. The enriched quantile
  head adds a split-conformal widening of the q10–q90 interval (delta from
  the same inner 20% slice, floored at 0); the quantile champion is chosen
  by validation CRPS only.
- MASE denominator: mean absolute one-day change over the fit period
  (validation 3.2403 °C, test 3.2117 °C).
- Improvement intervals: circular block bootstrap, block = 14 days,
  2,000 resamples, seed 0; 95% percentile intervals. Positive = the
  HistGradientBoosting candidate is better.

## Weather results (°C)

### Validation 2009-10-31 .. 2017-01-06 (n=2,625)

| Method | MAE | RMSE | MASE |
|---|---:|---:|---:|
| gradient_boosting (HistGB) | 2.6564 | 3.3831 | 0.8198 |
| ridge | 2.7278 | 3.4786 | 0.8418 |
| anomaly_ar | 2.8240 | 3.6272 | 0.8715 |
| persistence | 3.0968 | 4.0750 | 0.9557 |
| climatology | 3.6402 | 4.6240 | 1.1234 |
| seasonal_naive | 5.1566 | 6.5683 | 1.5914 |

Quantile HistGB: pinball q0.1 = 0.5962, q0.5 = 1.3445, q0.9 = 0.5970
(mean 0.8459); CRPS ≈ 1.7030; q10–q90 coverage 0.798 (nominal 0.80);
median (q0.5) MAE 2.6889 / RMSE 3.4618.

### Test 2017-01-07 .. 2025-12-31 (n=3,281)

| Method | MAE | RMSE | MASE |
|---|---:|---:|---:|
| gradient_boosting (HistGB) | 2.7420 | 3.4998 | 0.8538 |
| ridge | 2.8169 | 3.5888 | 0.8771 |
| anomaly_ar | 2.9313 | 3.7804 | 0.9127 |
| persistence | 3.2516 | 4.3009 | 1.0124 |
| climatology | 3.5916 | 4.6016 | 1.1183 |
| seasonal_naive | 5.0133 | 6.4337 | 1.5610 |

Quantile HistGB: pinball q0.1 = 0.5799, q0.5 = 1.3952, q0.9 = 0.6234
(mean 0.8662); CRPS ≈ 1.7518; q10–q90 coverage 0.785 (nominal 0.80);
median (q0.5) MAE 2.7904 / RMSE 3.5804.

## Production transformer/blend and challengers (added 2026-12-10)

The production transformer/blend had never been scored under this frozen
protocol (an older audit quoted ≈2.71 for it on a different footing). It
is now, with no recipe changes:

| Window | production_transformer | production_blend (0.5/0.5) | HistGB |
|---|---:|---:|---:|
| Validation MAE / RMSE | 2.6472 / 3.3456 | 2.6174 / 3.3162 | 2.6564 / 3.3831 |
| Test MAE / RMSE | 2.5338 / 3.2426 | 2.5907 / 3.3073 | 2.7420 / 3.4998 |

ΔMAE vs HistGB (block bootstrap, positive = better): validation blend
+0.0390 [0.0170, 0.0607], transformer alone +0.0093 [−0.0315, 0.0495]
(includes zero); test blend +0.1514 [0.1270, 0.1768], transformer alone
+0.2082 [0.1641, 0.2532]. On validation the blend, not the raw transformer,
is the better production form; both beat HistGB on the test refit.

Challengers, scored on validation for all three and on test only for the
validation-selected one (`stacked_enriched`):

| Model | Val MAE | Test MAE | Test RMSE | ΔMAE vs HistGB (test) [95% CI] |
|---|---:|---:|---:|---|
| stacked_enriched (selected) | 2.6090 | 2.6874 | 3.4392 | +0.0546 [0.0261, 0.0829] |
| enriched_gradient_boosting | 2.6286 | — (not scored) | — | — |
| enriched_ridge | 2.6859 | — (not scored) | — | — |
| gradient_boosting (HistGB, before) | 2.6564 | 2.7420 | 3.4998 | — |

### Before / after summary (test window, reported once after selection)

| Model | MAE | RMSE | CRPS ≈ | q10–q90 coverage (nom. 0.80) |
|---|---:|---:|---:|---:|
| HistGB (before) | 2.7420 | 3.4998 | 1.7518 (quantile HGB) | 0.785 |
| stacked_enriched (validation-selected challenger) | 2.6874 | 3.4392 | — (point model) | — |
| quantile_enriched (validation-selected quantile) | 2.7108 (median) | 3.4879 (median) | 1.7062 | 0.780 |
| production_blend | 2.5907 | 3.3073 | — | — |
| production_transformer | 2.5338 | 3.2426 | — | — |

So the challenger does beat HistGB on test (ΔMAE +0.0546, CI excludes
zero), and the enriched quantile head improves CRPS (1.7518 → 1.7062) —
but its test coverage is 0.780, not better than the baseline's 0.785 and
still below the 0.80 nominal (validation coverage is 0.796; the conformal
widening does not fully transfer to the test years). No coverage claim is
made. And neither challenger beats the production models: on validation
the stack leads the blend by only +0.0084 MAE [−0.0187, 0.0361] (a tie),
and on test it trails it. **Champion decision: the serving champion stays
the production transformer** (see next section) — the stack is the
validation-selected *eval* challenger, but its validation edge over the
blend is within noise and it has no checkpoint/serving path in the weekly
pipeline, so there is no honest, validation-based reason to switch.

## Champion fix (stale 3-feature champion)

The published champion predates the 10-feature pipeline, so the weekly
gate scored it as `champion_unevaluable` and could never promote anything
again. Two changes fix this, both validation-only:

1. `decide_promotion` (`src/retrain/baselines.py`) now treats an
   unevaluable champion as absent instead of blocking forever: a candidate
   that beats every baseline on validation replaces it, and the error is
   still recorded as `champion_error` in the forecast JSON. A candidate
   that loses to a baseline is still rejected.
2. Local retrain on the current pipeline (commands above; `--max-epochs 8`
   as in the AGENTS.md example, snapshot copied to `data/` so the bytes
   match this eval): with a planted stale 3-feature champion in
   `champions/weather.pt`, the run recorded
   `champion_error: "mat1 and mat2 shapes cannot be multiplied
   (1792x10 and 3x64)"` and `decision=promoted`; the new
   `champions/weather.pt` has `input_dim: 10` (candidate validation
   MAE 2.6849, transformer-only as the retrain gate scores it). A second
   identical run then scored the new champion successfully
   (`decision=kept_champion`, champion MAE 2.6849, no `champion_error`)
   and produced a forward forecast via `prepare_csv_tail_window`
   (`as_of: beyond_last_observation`). Champions/forecasts are gitignored
   and were **not** published; the weekly workflow will regenerate them.

### Block-bootstrap 95% CIs — HistGradientBoosting improvement over each baseline

Test window (MAE improvement, then RMSE improvement, °C):

| Baseline | ΔMAE [95% CI] | ΔRMSE [95% CI] |
|---|---|---|
| persistence | +0.5096 [0.4423, 0.5788] | +0.8011 [0.7078, 0.8928] |
| seasonal_naive | +2.2713 [2.1109, 2.4419] | +2.9339 [2.7265, 3.1551] |
| climatology | +0.8496 [0.7426, 0.9664] | +1.1018 [0.9612, 1.2523] |
| anomaly_ar | +0.1892 [0.1426, 0.2379] | +0.2805 [0.2148, 0.3465] |
| ridge | +0.0748 [0.0384, 0.1105] | +0.0890 [0.0452, 0.1304] |

Validation window: ΔMAE vs persistence +0.4403 [0.3687, 0.5122],
seasonal_naive +2.5001 [2.3005, 2.7136], climatology +0.9838 [0.8526, 1.1196],
anomaly_ar +0.1676 [0.1163, 0.2190], ridge +0.0714 [0.0323, 0.1094];
ΔRMSE vs persistence +0.6919 [0.5982, 0.7855], seasonal_naive +3.1853
[2.9176, 3.4517], climatology +1.2409 [1.0675, 1.4145], anomaly_ar +0.2441
[0.1756, 0.3121], ridge +0.0955 [0.0476, 0.1417]. Every interval excludes
zero on both windows: on this station and these windows, HistGB beats each
listed baseline, with the smallest (but still positive) margin over ridge.

## Markets rescore (stocks / FX / crypto / commodities)

Rescored — not retrained — from the committed per-series holdout scores in
`results/market_forecasts.json` (104 series). In return space the zero-return
forecast and price persistence are the *same* forecast, so each series is
scored against both names at once. This is an educational evaluation, not
financial advice.

| Group | Series | Beat zero-return/persistence | Median RMSE ratio vs persistence | Median directional accuracy |
|---|---:|---:|---:|---:|
| stocks | 4 | 2 | 0.9988 | 52.3% |
| fx | 41 | 19 | 1.0003 | 51.0% |
| crypto | 50 | 12 | 1.0021 | 50.8% |
| commodities | 9 | 5 | 0.9999 | 50.8% |
| **overall** | **104** | **38 (36.5%)** | **1.0005** | **50.9%** |

**Plain statement: this comparison shows no edge.** The typical series does
not beat a forecast of "tomorrow's return is zero" (median RMSE ratio
1.0005, mean 1.0011), only 36.5% of series beat it at all — significantly
*fewer* than half (two-sided sign test p ≈ 0.0078, i.e. the model loses more
often than a coin flip across series) — and median directional accuracy is
50.9%, with an always-long guess at 49.3% on the same labels. Nothing here
survives transaction costs, and no tradable claim should be made from it.

## Limitations (honest list)

- **No comparison to NWS/NWP forecasts.** These are statistical baselines on
  one station's observations, not a benchmark against operational weather
  prediction (which uses full atmospheric models and would be expected to do
  much better). No skill claim relative to professional forecasts is made.
- **Single station.** USW00094728 (Central Park) only. Results do not
  generalise to other climates, stations, variables, or horizons beyond
  next-day Tmax.
- The production transformer/blend **is** now scored here (previous section),
  under the same windows and data hash as every other method. Its test
  recipe (17 epochs) was fixed by the earlier decision-validation run, so
  the strong test number is a frozen-protocol result, not a tuned one —
  but it is still one station and one refit with seed 0; seed variance of
  the transformer itself is not characterised here.
- `stacked_enriched` is an eval challenger, not a serving model: nothing
  in the weekly retrain or the API can load it. Promoting it would need a
  serving path and a validation margin that is not within noise.
- LightGBM was not tried: it would be a new dependency for this eval, and
  the enriched HistGB stack already covers the tuned-GBM direction; the
  remaining gap to the production transformer is not a GBM-tuning gap on
  validation (enriched HGB alone: 2.6286 vs blend 2.6174).
- Markets were not touched in this round: the rescore below still shows
  no edge, and nothing was added there because nothing showed a
  statistically real improvement.
- CRPS is an approximation from three quantiles (0.1/0.5/0.9) with flat
  tails, not a full predictive distribution.
- The test window is historically public data that the project has reported
  on before; "held out" means held out from *these fits*, not unseen by
  humanity. Treat test numbers as a frozen regression check, not a pristine
  prospective trial.
- Markets: rescore of previously trained per-series holdouts with different
  windows per series; no retraining, no transaction costs, no slippage, no
  survivorship correction. The no-edge conclusion is about this model and
  protocol, not about markets in general.
- Bootstrap intervals assume 14-day blocks capture the error dependence;
  longer-range dependence would widen them.
