#!/bin/sh
# HELIOS decision-engine stress test — reproduces every table in helios-briefing/stress-test.md.
# Run from heliosv2/web:   sh scripts/stress/run-all.sh
# Test only: reads the engine and data, writes only to scripts/stress/out/. No server, no build.
# Fixed seeds throughout. Full run is roughly 60–90 minutes on a laptop (s6 and s7 dominate).
set -e
npx tsx scripts/stress/s1-dose.ts tampines
npx tsx scripts/stress/s1-dose.ts jurong_east
npx tsx scripts/stress/s2-placement.ts
npx tsx scripts/stress/s3-sanity-extremes.ts
npx tsx scripts/stress/s4-elasticity.ts
npx tsx scripts/stress/s5-interaction.ts tampines
npx tsx scripts/stress/s5-interaction.ts jurong_east
npx tsx scripts/stress/s6-fragility.ts tampines 200 42
npx tsx scripts/stress/s6-fragility.ts jurong_east 200 42
npx tsx scripts/stress/s6-fragility.ts clementi 200 42
npx tsx scripts/stress/s6-fragility.ts bukit_timah 200 42
npx tsx scripts/stress/s6b-structural.ts clementi 100 42
npx tsx scripts/stress/s6b-structural.ts tampines 100 42
npx tsx scripts/stress/s7-optimiser.ts clementi 100 300 42
npx tsx scripts/stress/s7b-optimiser-all-areas.ts
# Not run by default: did not finish within 62 minutes when tried, so the report has no numbers from it.
# npx tsx scripts/stress/s7-optimiser.ts jurong_east 60 150 42
npx tsx scripts/stress/s9-backtest-tel.ts
npx tsx scripts/stress/s10-backtest-critique.ts
