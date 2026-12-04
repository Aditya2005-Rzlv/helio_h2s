# HELIOS engine

Calibrated, validated math behind HELIO: behaviour, heat physics, energy, uncertainty and decisions,
plus the Google ADK agent team. Python 3.9+ (container: 3.11).

## Quick start
```bash
cd helios/engine
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m ingest.run_all                          # fetch 27+ public sources (no keys)
.venv/bin/python -m helios_engine.choice.run_calibration    # nested logit → census, out-of-sample validation
.venv/bin/python -m helios_engine.choice.export_runtime     # parameters for the TS engine
.venv/bin/python -m helios_engine.heat.run_heat --apply     # per-corridor shade + UTCI into the world
.venv/bin/python -m helios_engine.choice.export_runtime     # re-solve constants after physics update
.venv/bin/python -m helios_engine.energy.run_energy         # Bass (solar, EV), PV physics, dispatch LP
.venv/bin/python -m helios_engine.decision.run_decision     # LHS × real simulator → Sobol, EVPI, CVaR, regret
cp data/registry.json ../web/data/assumptions/calibrated/registry.json
.venv/bin/python -m pytest -q                               # 52 tests
cd ../web && npm run verify                           # 50 simulator invariants
```

## Serve
```bash
.venv/bin/uvicorn api.main:app --port 8080      # /health /validation /decision /tools/* /agent/chat
```
The Next.js app reads calibrated JSON from disk (demo-safe) and proxies `/api/compass/agent` to `ENGINE_URL`.

## Agents (Google ADK) — need a key
```bash
export GEMINI_API_KEY=...            # Google AI Studio (or Vertex AI env vars)
.venv/bin/python -m helios_engine.agents.runner "We have US$1.5M for Jurong East. What should we fund?"
.venv/bin/adk web helios_engine/agents   # dev UI
.venv/bin/python -m evals.run_evals      # shock-parser + golden-question evals → evals/results.json
```

## Deploy (Cloud Run)
```bash
cd helios
gcloud run deploy helios-engine --source . --region asia-southeast1 \
  --set-env-vars GEMINI_API_KEY=... --allow-unauthenticated   # uses engine/Dockerfile (build context = helios/)
```

## What's where
| Module | Method | Validated against |
|---|---|---|
| `choice/` | Nested logit, BLP contraction to GHS 2025 by planning area, logsum ΔCS | Census 2020 → GHS 2025 (1.05 pp vs 2.22 pp), 5-fold spatial (1.52 pp) |
| `heat/` | Sun-position ray-cast shade, SolarCal MRT, UTCI | NEA wet-bulb (MAE 0.37 °C, 8,766 h) |
| `energy/` | Temperature-corrected PV, dispatch LP, Erlang-C | SolarNova yield (1,200 kWh/kWp) |
| `diffusion/` | Bass diffusion (solar EMA, EV LTA) | 3-year holdouts |
| `uncertainty/` | LHS + Gaussian copula, GP surrogate, Sobol | Surrogate 5-fold CV R² |
| `decision/` | EVPI/EVPPI gate, mean–CVaR MILP, minimax regret | Analytic EVPI test; joint vs additive re-simulation |
| `agents/` | ADK team, Search grounding, structured shocks, citation guardrail | Offline tool tests; evals with key |
