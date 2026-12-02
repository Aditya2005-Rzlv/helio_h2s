# HELIOS

A sustainability planning app for Singapore, Thailand, Vietnam and India. It covers urban and transport planning, rooftop solar, flood scenarios, food security, satellite evidence and resident consultation, with AI agents that explain and test plans.

## Repository structure

- `web/`: Next.js app, API routes, simulation logic, configuration and runtime datasets.
- `engine/`: Python (FastAPI) calculation API and AI agents.
- `ml/chat-intent/`: optional instruction-reader service used by the web app (serving code only).
- `scripts/`: optional local language-model launcher.

## Run locally

Requires Node.js 22+ and Python 3.11.

```bash
npm run install:web
cp web/.env.example web/.env.local   # add your own Google Maps, Solar and Gemini keys
npm run dev                          # http://localhost:3000
```

For the calculation engine, install `engine/requirements.txt` in a virtual environment, then run `npm run engine`.

## Notes

Tests, training pipelines, data-preparation tools, secrets and build output are not included. Generated flood, overlay and demo images are omitted; those visual features need their images restored or regenerated. API credentials and optional model weights must be supplied separately.
