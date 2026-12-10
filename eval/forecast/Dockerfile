FROM python:3.12-slim
WORKDIR /app
COPY eval/forecast/requirements-eval.txt /tmp/requirements-eval.txt
RUN pip install --no-cache-dir -r /tmp/requirements-eval.txt
# run_forecast loads src/evaluation/classical.py by file path, so no other
# repo packages (and no torch) are needed in this image.
COPY src/evaluation/classical.py ./src/evaluation/classical.py
COPY eval/forecast/ ./eval/forecast/
COPY results/market_forecasts.json ./results/market_forecasts.json
CMD ["python3", "eval/forecast/run_forecast.py"]
