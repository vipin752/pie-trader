# PIE Trader analytics engine. Build from the repository root, because the chart
# engine is the pie_trader package there:
#   docker build -f analytics/Dockerfile .

FROM python:3.12-slim
WORKDIR /src
COPY pyproject.toml ./
COPY pie_trader ./pie_trader
COPY analytics/requirements.txt ./
RUN pip install --no-cache-dir ".[live]" -r requirements.txt

WORKDIR /app
COPY analytics .

EXPOSE 8001
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001"]
