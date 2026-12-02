# HELIOS engine — Cloud Run image.
# Build context: helios/ (so the engine can read web/data/assumptions/calibrated/*.json)
#   docker build -f engine/Dockerfile -t helios-engine .
#   gcloud run deploy helios-engine --source . --region asia-southeast1   (see engine/README.md)
FROM python:3.11-slim

WORKDIR /app
COPY engine/requirements.txt engine/requirements.txt
RUN pip install --no-cache-dir -r engine/requirements.txt

COPY engine/helios_engine engine/helios_engine
COPY engine/api engine/api
COPY engine/data engine/data
COPY web/data/assumptions web/data/assumptions
COPY web/data/lta_frequencies.json web/data/lta_frequencies.json

WORKDIR /app/engine
ENV PORT=8080
CMD exec uvicorn api.main:app --host 0.0.0.0 --port ${PORT}
