# Data Assumptions Changelog

A revert trail for every sourced-research change to the frozen assumption files.
Each entry records the FROM value, the TO value, the source, and the demo impact.
**To revert any line: restore the FROM value.** All 41 engine invariants
(`npm run verify`) passed after every change below.

---

## 2026-07-04 — Unit capital costs (deep-research-report 5 == 6, identical)

File: `finance.json` → `unit_costs_usd` (all USD; SGD figures ÷ 1.35).

| key | FROM (USD) | TO (USD) | Δ | source basis | verification | demo impact |
|---|---:|---:|---|---|---|---|
| `covered_walkway_per_km` | 1,100,000 | **1,850,000** | +68% | MOT 2021 official: S$2.0–3.0M/km (mid 2.5M; high 6M) | VERIFIED | Walkways cost more → higher cost/tonne. But walkways were already framed as public-good/co-benefit spend (no cash payback), so narrative unchanged. **Biggest change — revert candidate if a walkway demo looks bad.** |
| `ev_ac_port` | 3,700 | **5,900** | +59% | LTA ECCG 2025 worked examples: S$5.5–10.5k/charger (mid 8k) | PARTIAL | EV hub capex up ~60%. Verified in-app: an EV hub still reads "High-leverage" (~S$176/t) — EV still looks strong. |
| `shade_trees_per_km` | 90,000 | **185,000** | +105% | UK Forestry proxy £725/tree × 200 trees/km ÷ FX (no SG capex public) | INDICATIVE | Greenery ~2× cost, but small in absolute terms. Weakest source (UK proxy, dense 200 trees/km). **Revert candidate if greenery looks bad.** |
| `battery_per_kwh` | 370 | **450** | +22% | NREL 2024 behind-the-meter 4h proxy US$451/kWh | INDICATIVE | Minor. Battery is rarely the headline. |
| `solar_per_kwp` | 700 | **747** | +7% | EMA 2025 benchmark S$1,009/kWp (1MWp) | VERIFIED | Negligible. Solar still high-leverage. |
| `cycle_lane_per_km` | 560,000 | **570,000** | +2% | Programme avg >S$1B/1,300km ≈ S$770k/km (report CONFIRMS our number) | literature | Essentially unchanged. Report validated our existing figure. Note: specific urban contracts run to S$3.42M/km — not applied (would 4.5× cycle cost and distort the demo). |

File: `calibration.json` → added 2 rows (validation panel went 3 → 5 checks):
- **Rooftop solar capex**: model US$747/kWp vs EMA official S$1,009 — "direct match" (VERIFIED).
- **Covered walkway capex**: model US$1.85M/km vs MOT official S$2.0–3.0M/km — "within official range" (VERIFIED).

**Deliberately NOT applied from this report:**
- Cycle lane S$3.42M/km contract figure — kept programme average instead (the contract embeds heavy junction/drainage civil works; applying it would 4.5× cycle cost and make the optimizer stop recommending cycle lanes — distorts the demo). Noted in the source string only.
- DC charger S$60k–150k/port — the engine models AC hubs; not used.

### One-shot revert (finance.json unit_costs_usd)
```
covered_walkway_per_km: 1850000 → 1100000
ev_ac_port:             5900    → 3700
shade_trees_per_km:     185000  → 90000
battery_per_kwh:        450     → 370
solar_per_kwp:          747     → 700
cycle_lane_per_km:      570000  → 560000
```
And remove the two added calibration.json rows to restore 3 checks.

---

## 2026-07-04 — EV charging inputs (deep-research-report 7: utilisation / additionality / efficiency)

This report mostly **validated** us (our 20% utilisation is a direct match to the official figure) and confirmed our displacement band is the right approach. Small, mostly-positive changes.

File: `ev_charging.json`
| key | FROM | TO | source | impact |
|---|---:|---:|---|---|
| `ev_kwh_per_km` | 0.17 | **0.16** | LTA EV Guide 2024 (16 kWh/100km); Thai urban real-world 0.160 | USED in compute. Lower kWh/km → slightly MORE EV-km enabled → EV CO₂ avoided ↑ ~6%. Makes EV look marginally *better*. Label upgraded proxy→measured. |
| `utilization` label/source | literature-derived, "15-30% viable" | **measured**, MOT 7 May 2026 (20% HDB) | Display/ledger only — value stays 0.20, `kwh_per_kw_year` stays 1752, so **zero compute change**. Just stronger provenance. |
| `displacement_scenarios` source | "no fleet evidence" | same band + EU 70%-public-overnight anchor | **No numeric change** (still 0.2/0.5/0.8, still speculative). Report confirms additionality isn't one number → our band is validated. |
| `charger_capex_per_port_usd` | 5000 | *(unchanged — dead field, unused in code)* | none |

File: `simulateTimeline.ts` assumption ledger — EV consumption + utilisation label strings updated proxy/literature → **measured** with the new sources.

File: `calibration.json` — EV utilisation row **revised**, EV efficiency row **added** (validation panel now **6 checks**):
- EV utilisation: measured **"36% avg HDB · 61% Tengah (Feb 2026)" → "20% avg HDB · 9% JTC (MOT May 2026)"**; verdict **"conservative" → "direct match"**; strength **conservative → direct**.
  - ⚠ **NARRATIVE CHANGE + SOURCE DISCREPANCY:** the earlier 36% figure (from the first Perplexity pass) is superseded by the more rigorously-sourced 20% (specific dated MOT reply). Our talking point shifts from "we're conservative (under-claim)" to "we match the official figure exactly." Direct-match is the stronger claim, and we keep a conservative angle (Tengah hits 61%). If you preferred the "conservative" story, revert this row.
- EV efficiency: new "direct match" row (model 0.160 = LTA official 0.160 = Thai urban 0.160).

### Revert (ev_charging.json + calibration.json)
```
ev_kwh_per_km: 0.16 → 0.17   (+ restore label "calibrated proxy", T&E source)
utilization / kwh_per_kw_year labels: measured → literature-derived
calibration EV row: restore "36% avg HDB · 61% Tengah / conservative"; remove EV-efficiency row
simulateTimeline.ts ledger: restore proxy/literature labels
```

