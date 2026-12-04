# Model card: HELIOS flood simulation

## What it is

A two-dimensional flood model that re-runs two past floods on open data and stores the results for the HELIOS web app. It answers planning questions of the form "if this basin, channel or surface had been different, how much less would have flooded in this event?".

**It is a planning model, not a warning service.** It does not run in real time, takes no forecast, and must not be used to decide whether a place is safe during a flood.

| Case | Event | Grid | Period simulated |
|---|---|---|---|
| `hatyai_2025` | Hat Yai, lower U-Tapao, Thailand, 19 to 27 Nov 2025 | 387 x 525 cells, 60 m | 18 to 28 Nov 2025 |
| `periyar_2018` | Lower Periyar, Aluva to Kochi, Kerala, Aug 2018 | 451 x 467 cells, 90 m | 8 to 21 Aug 2018 |

## Data

| Input | Source | Note |
|---|---|---|
| Terrain | Copernicus GLO-30 | A surface model. Roofs and tree crowns removed with a 270 m morphological opening on built-up and tree-cover pixels. FABDEM not used (licence) |
| Land cover | ESA WorldCover 2021 | Sets Manning n, infiltration, permanent water |
| Channels, roads | OpenStreetMap | Channel depths are assumed; no surveyed cross-sections are open |
| Buildings | Google Open Buildings v3, confidence at least 0.70 | 206,975 (Hat Yai), 1,151,201 (Periyar) in the domains |
| People | WorldPop 2020 constrained, 100 m | 2020 population, also for the 2018 case |
| Hat Yai inflow, stage, rain | ThaiWater (HII, RID, TMD stations) | Inflow is RID X.90 hourly discharge, peak 2,654 m3/s; the station's rating is gauged only to 778 m3/s, so the peak is an extrapolation. 74 of 360 hours interpolated. Rain is the mean of six stations, daily, spread evenly through the day |
| Periyar inflow, stage | CWC report on the Kerala floods of August 2018, charts read from the PDF; INDOFLOODS for 9 and 10 Aug | Peak 8,804 m3/s on 16 Aug. Flow before 9 Aug, between 10 and 14 Aug and after 20 Aug is assumed. Chalakudy inflow is the Periyar shape scaled by 0.305 (assumed) |
| Periyar rain | IMD 0.25 degree daily grid, 2018 | 660 mm over the run; Open-Meteo gives 498 mm for the same days and is not used |
| Downstream level | Songkhla Lake gauge SLA005 (from 24 Nov; before that inferred from gauge ONE037); Kochi: constant 0.6 m, assumed | No tide or surge on the Kerala coast |
| Observed flood extent | EOS-RS Flood Proxy Map, Sentinel-1, 23 Nov 2025 (Hat Yai, primary); Copernicus GFM (both cases) | GFM excludes about 71 % of both domains. No Sentinel-1 pass exists between 9 and 21 Aug 2018, so the Kerala peak is not imaged |

Full source list with URLs, licences and fetch times: `meta.json` of each case.

## Method

- Hydraulics: own implementation of the local-inertial scheme of Bates, Horritt and Fewtrell (2010), adaptive time step, with the q-centred weighting of de Almeida et al. (2012) at theta = 0.9, a Froude 1 cap and a per-cell outflow limiter.
- Rain on every cell. Loss model: constant infiltration capacity by land cover until a finite soil store is full, then a small percolation rate. Not a curve number.
- Gauge discharge enters at the upstream river cells. Lake or sea level is prescribed downstream. Other dry-land edges drain at normal depth.
- Flooded means 0.3 m or more above the ground, outside permanent water. The threshold was fixed before scoring.
- Flat-fill baseline: a level water surface at the recorded gauge level at the satellite time, kept where connected to the gauge.

Mass balance closes in every run: the largest error in the eight stored runs is 3.8e-12 % of the water put in.

## What was tuned

1. **Terrain filter window** (9 pixels): chosen against six surveyed bank levels at Hat Yai gauges (mean absolute difference 0.81 m, 2.82 m unfiltered). Reused unchanged for the Periyar.
2. **Main-river bankfull depth and channel Manning n**, per case, on stage before the flood wave only:
   - Hat Yai, X.44, 19 Nov 00:00 to 21 Nov 12:00 (58 readings): 8.5 m, n = 0.04, RMSE 0.44 m.
   - Periyar, Neeleeswaram, 14 Aug (24 hours): 2.0 m, n = 0.035, RMSE 0.33 m.
   - Both depths are at the end of the range tried.
3. **theta** was changed from 1 to 0.9 after the first full runs proved numerically unstable. The peak comparison had been seen when this was done. Both cases were then recalibrated as in 2 and re-run.

Not tuned: roughness and infiltration by land cover, the flood threshold, anything against satellite extent, the flood peak or its timing.

## Validation

### Flood extent (hit rate / false-alarm ratio / critical success index)

| Case, satellite product, local time | Simulation | Flat fill | Observed flooded in scored area |
|---|---|---|---|
| Hat Yai, EOS-RS, 24 Nov 2025 06:03 | 0.485 / 0.689 / **0.234** | 0.528 / 0.765 / 0.194 | 86.8 km2 of 625.6 km2 |
| same, open ground only | 0.763 / 0.474 / **0.452** | 0.766 / 0.564 / 0.385 | 39.0 km2 |
| Hat Yai, GFM, 24 Nov 2025 06:03 | 0.940 / 0.958 / 0.042 | 0.828 / 0.970 / 0.030 | 2.4 km2 of 107.8 km2 |
| Periyar, GFM, 21 Aug 2018 06:10 (recession) | 0.951 / 0.843 / **0.155** | 0.665 / 0.918 / 0.078 | 10.1 km2 of 214.1 km2 |
| same, open ground only | 0.953 / 0.699 / 0.296 | 0.663 / 0.776 / 0.201 | 9.9 km2 |
| Periyar, GFM, 9 Aug 2018 06:10 | 0.765 / 0.926 / 0.073 | 0.741 / 0.989 / 0.011 | 2.1 km2 of 213.5 km2 |

How to read this:

- The simulation has the higher critical success index in every row, but the absolute values are low. At Hat Yai it finds under half of the flooded cells in the EOS-RS map and two in three cells it floods are not flooded in the map.
- **Flat fill has the higher hit rate at Hat Yai** (0.528 against 0.485). The simulation wins overall only because it floods less ground wrongly.
- The simulation floods far more than GFM shows in every GFM row (5 to 22 times the area). Part of this is the radar product missing water under trees and roofs, and part is the model: rain ponding in terrain pits and the low coastal plain of Kochi sitting below the assumed sea level. The two cannot be separated with the data used.
- The Periyar flat-fill level for 21 Aug is the last value in the stage record (00:00), six hours before the pass. For 9 Aug it is the INDOFLOODS level lowered by 2.86 m; without that adjustment flat fill scores 0.009.

### Gauges

| Gauge | Recorded peak | Simulated peak | Error | Timing error | RMSE over the run |
|---|---|---|---|---|---|
| X.44 Hat Yai (bank 7.15 m) | 9.97 m, 25 Nov 10:00 | 8.01 m | **-1.96 m** | 11.2 h early | 1.31 m |
| X.90 (inflow point) | 12.18 m | 10.82 m | -1.36 m | 1.8 h early | 1.66 m |
| X.181 | 5.42 m | 4.87 m | -0.55 m | 10.2 h early | 0.67 m |
| ONE037 (near the lake; not independent before 24 Nov) | 2.93 m | 2.62 m | -0.31 m | 8.2 h late | 0.18 m |
| SLA007 | 3.11 m | 4.61 m | +1.50 m | 26.8 h early | 1.00 m |
| X.174 (Khlong Wa, no inflow given) | 11.82 m | 9.90 m | -1.92 m | 80 h early | 2.01 m |
| Neeleeswaram, Periyar | 12.40 m, 16 Aug 14:00 | 12.16 m | -0.24 m | 18.2 h late | 0.61 m |

- At Hat Yai the model under-predicts the city peak by about 2 m: 1.02 m over the bank against 2.82 m recorded. The deep calibrated channel carries too much water at flood flows, and tributaries from outside the domain bring nothing in.
- Neeleeswaram is where the Periyar inflow enters and the gauge used for calibration, so its peak is a weak test. The simulated crest is flat for a day; its timing is poorly defined.
- INDOFLOODS gives the Neeleeswaram peak as 15.26 m; the CWC report gives 12.4 m. The two agree on discharge. The 2.86 m difference is unresolved; the CWC hourly series is the one used.

### Reported depths and impacts

- Hat Yai: a GISTDA map reported in the press on 25 Nov 2025 gave over 50,000 rai (about 80 km2) flooded, more than 150,000 people affected, worst areas 2 to 3 m deep and some over 4 m (https://en.thairath.co.th/scoop/infographic/2897818); another report gave more than 3 m in places (https://www.nationthailand.com/sustaination/40058760). The model has 172 km2 at 0.3 m or more and 97,600 people in such water inside its domain. The areas are not like for like and the model figure includes rain ponding away from the river.
- Kerala: no surveyed or press-reported street depth for Aluva or Kochi with a citable source was found. None is used.

## What-if results (whole event, full re-runs)

| Case | Run | Flooded km2 | Buildings over 0.3 m | Buildings over 1.0 m | Road km cut | People |
|---|---|---|---|---|---|---|
| Hat Yai | No change | 172.14 | 42,279 | 16,781 | 800.7 | 97,600 |
| | Detention basin, 3.5 km2, 10.5 million m3 | 171.53 | 42,173 | 16,763 | 798.3 | 97,700 |
| | Khlong R.1 deepened 1.5 m and widened, 25.3 km | 156.82 | 32,707 | 10,982 | 660.3 | 74,600 |
| | Permeable ground, 15.8 km2 of the city core | 172.14 | 42,279 | 16,781 | 800.7 | 97,600 |
| Periyar | No change | 334.54 | 151,257 | 92,364 | 1,506.1 | 593,200 |
| | Detention basin, 3.3 km2, 9.9 million m3 | 333.74 | 150,967 | 92,185 | 1,503.9 | 591,900 |
| | Mangalapuzha branch deepened 1.5 m and widened, 30.4 km | 329.41 | 146,011 | 89,584 | 1,467.0 | 580,700 |
| | Permeable ground, 9.3 km2 of Aluva | 334.54 | 151,257 | 92,344 | 1,506.1 | 593,200 |

- Permeable ground changes nothing measurable in either event: the extra soil storage (1.4 and 0.8 million m3) is tiny against the rain and river volume.
- The basins are small against the flood volumes and have no inlet control, so they are partly full before the peak.
- The channel run widens the reach by one cell on each side (120 m of extra width at Hat Yai, 180 m on the Periyar). That is a very large intervention; the benefit shown is for that size.
- Differences of a fraction of a percent are within what the grid and terrain can resolve and should not be read as real.
- The Periyar exposure totals are large because the low coastal plain is wet from the first day under the assumed sea level. Treat the changes between runs as more reliable than the totals.

## Known limits

- **30 m surface model.** Vertical error of a metre or more, roofs and trees only partly removed. In the dense core of Hat Yai the filtered ground stays too high and the model leaves much of it dry where the satellite shows water. This is the largest miss. The filter also leaves blocky steps and some artificial pits.
- **No drainage network.** Storm drains, pumps and gates are absent.
- **Bridges and culverts absent.** Embankments narrower than a cell are smoothed out; flow under roads is not represented.
- **Channel shape assumed.** One depth per river, no surveyed sections, depths found at the end of the trial range.
- **Single event per place.** Each case is one flood. Nothing here shows the model works for another event or another place.
- **Inflow uncertainty.** Hat Yai peak inflow is a rating extrapolated to over three times its gauged range. Parts of the Periyar hydrograph and the whole Chalakudy hydrograph are assumed. Tributaries entering from outside the domains are missing.
- **Rain** is daily and spread evenly through each day, so short intense bursts are lost.
- **Datums.** Gauge levels (local mean sea level) are compared with GLO-30 heights (EGM2008) with no shift.
- **Satellite truth is itself uncertain.** Radar misses water under roofs and canopy; the Kerala peak was not imaged.
- **Exposure counts** use building points and a 2020 population grid, with no floor levels.

## Intended use

Comparing interventions for one past event at district scale, with every number shown next to its label (measured, modelled, assumed, calibrated). Not for design, insurance, evacuation or real-time decisions.
