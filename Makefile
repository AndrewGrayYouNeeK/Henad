PYTHON ?= $(shell test -x .venv/bin/python && echo .venv/bin/python || echo python3)

.PHONY: forecast-eval dual-dry-run

# Frozen forecast evaluation (Part A). Uses the committed, hash-verified NOAA
# snapshot; add --fetch via run_forecast.py only to re-download it.
forecast-eval:
	$(PYTHON) eval/forecast/run_forecast.py

# Dual-host harness dry run (Part B): mocked models, $0, no network calls.
dual-dry-run:
	python3 eval/dual/run_eval.py --dry-run --out eval/dual/dry_run_results.json
