# HELIOS flood simulation pipeline

An offline pipeline that re-runs two real floods on open data, checks the result against gauges and satellite maps, runs three what-if interventions, and writes compact files the web app displays. Nothing here runs on the site: the app only reads the stored results in `web/data/flood/`.

It is a **planning model**, not a warning service. See `model_card.md` for validation numbers and limits.

| Case id | Place and event | Grid | Simulated period (local time) |
|---|---|---|---|
| `hatyai_2025` | Hat Yai, lower U-Tapao basin, Thailand, flood of 19 to 27 Nov 2025 | 387 x 525 cells of 60 m | 18 Nov 00:00 to 28 Nov 00:00 |
| `periyar_2018` | Lower Periyar, Kerala (Aluva to Kochi), India, flood of Aug 2018 | 451 x 467 cells of 90 m | 8 Aug 00:00 to 21 Aug 12:00 |

Why two cell sizes: GLO-30 terrain is 30 m. At Hat Yai the U-Tapao is 40 to 60 m wide, so 60 m is one channel width and four terrain pixels per cell, and a ten-day run takes about seven minutes. The Periyar domain is larger and the river is 200 to 400 m wide, so 90 m still puts two to four cells across it and keeps a 13.5-day run to a similar time. 30 m would cost roughly eight times more per run without adding information the surface model does not have.

## Reproduce

```bash
cd heliosv2/ml/flood
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python numpy scipy numba rasterio shapely pillow requests pymupdf

# per case: download, build grid, calibrate, run, export
.venv/bin/python fetch_data.py hatyai_2025
.venv/bin/python build_grid.py hatyai_2025
.venv/bin/python run_case.py hatyai_2025 all        # calibrate (8 short runs) + 4 full runs

.venv/bin/python fetch_data.py periyar_2018
.venv/bin/python digitise_cwc.py                    # reads the two Neeleeswaram charts out of the CWC PDF
.venv/bin/python build_grid.py periyar_2018
.venv/bin/python run_case.py periyar_2018 all
# one scenario again without the rest: .venv/bin/python run_case.py hatyai_2025 run detention

.venv/bin/python export_app.py hatyai_2025 periyar_2018   # writes web/data/flood/
.venv/bin/python people.py hatyai_2025 periyar_2018       # adds people.json (run after export_app.py, which clears the folder)
```

Optional: `.venv/bin/python build_grid.py hatyai_2025 --dsm-check` prints the table used to choose the terrain filter window.

`raw/` (downloads, about 1 GB, of which 530 MB is the WorldPop India file) and `work/` (grids and run outputs) are git-ignored. Every download is listed with URL, UTC time, status and size in `raw/<case>/fetch_log.json`. Peak memory is under 1.5 GB. The longest single run took 446 s (about 7.5 minutes) on 6 to 8 threads with both cases running side by side; a calibration trial takes 2.5 to 3.5 minutes. A whole case (8 trials and 4 full runs) takes about 50 minutes.

## Files

| File | What it does |
|---|---|
| `cases.py` | The two case definitions: domain, gauges, inflow points, satellite dates, what-if designs, and the land-cover table for roughness and infiltration |
| `fetch_data.py` | Keyless downloads into `raw/<case>/`, with a fetch log |
| `digitise_cwc.py` | Reads the Neeleeswaram discharge and stage series from the vector charts in the CWC report |
| `build_grid.py` | Terrain, land cover, channels, lake/sea cells, buildings, roads, population and satellite masks on the model grid |
| `forcing.py` | Inflow hydrographs, rain and downstream level, each with a provenance note |
| `solver.py` | The hydraulic solver (numba) |
| `run_case.py` | Calibration, the baseline run, the three what-if runs, flat-fill baseline, scores |
| `export_app.py` | Writes the web-app files and `index.json` |
| `people.py` | Writes `people.json`: people per block and the hours the water reaches 0.3, 0.5 and 1.0 m |

## Method

**Terrain.** Copernicus GLO-30 (a surface model: roofs and tree crowns are in it). On pixels that ESA WorldCover maps as built-up or tree cover, the elevation is replaced by its morphological opening over a 9 x 9 pixel (270 m) window, which removes raised objects narrower than the window. The window was chosen from 1, 5, 9, 13, 17 pixels as the one that best matches six surveyed bank levels at Hat Yai gauges (mean absolute difference 0.81 m, against 2.82 m unfiltered). It was fixed before any hydraulic run and reused unchanged for the Periyar. FABDEM is not used (non-commercial licence).

**Channels.** OpenStreetMap waterways are burned into the grid: bed = local bank level minus an assumed bankfull depth, then made to fall monotonically towards the lake or sea so that bridges and tree crowns in the surface model do not dam the channel. A channel narrower than a cell gets the shallower depth `d (w/dx)^0.6`, which carries the same bankfull flow in a cell-wide channel. Wide rivers (Periyar) use the WorldCover water mask grown by one cell each side. Lakes, lagoons and sea are 3 m deep. No surveyed cross-sections are open for either river.

**Hydraulics.** `solver.py` is an own implementation of the local-inertial scheme of Bates, Horritt and Fewtrell (2010, Journal of Hydrology 387, 33-45): explicit update of face discharge with semi-implicit Manning friction, depth update from the flux divergence, adaptive time step `dt = 0.7 dx / sqrt(g h_max)`. Four additions, all standard:

1. The q-centred weighting of de Almeida et al. (2012, Water Resources Research 48, W05528) with theta = 0.9: the old discharge at a face is blended with its two in-line neighbours. With theta = 1 (the 2010 scheme exactly) the water surface oscillated from cell to cell in deep channel water in both cases; at Neeleeswaram that run over-predicted the peak by 11 m, and at Hat Yai two what-if runs produced a spurious 17 m depth spike near the inflow. A neighbour face takes part only if its flow depth is more than half that of the face being updated. Without that restriction the weighting bleeds momentum from a one-cell channel into the thin rain-fed sheet flow beside every bend and raised the pre-flood stage at X.44 by more than a metre. Each baseline run reports a channel water-surface roughness diagnostic (`scores.json`, `run_statistics`).
2. Face discharge capped at Froude number 1.
3. A per-cell limiter so a cell cannot give out more water than it holds.
4. Sources and boundaries: rain on every cell; infiltration; gauge discharge added at the river cells where the river enters; a prescribed water level on lake or sea cells; normal-depth outflow (slope 0.002) on other dry-land edge cells.

**Roughness and losses.** Manning n and infiltration by WorldCover class (table in `cases.py`). The loss model is a constant infiltration capacity per land cover with a finite soil store, after which only a small percolation rate remains. It is not a curve number. These values are assumed and not calibrated.

**Mass balance.** Every run reports `final storage - initial storage - (rain + inflow - infiltration - lake/sea exchange - edge outflow)`. It is stored per run in `scores.json` under `mass_balance`.

**Flat-fill baseline.** A horizontal water surface at the gauge level recorded at the satellite time; every cell below it that is connected to the gauge cell is flooded. Same terrain, same mask, same 0.3 m threshold as the simulation.

**Scoring.** Cell by cell against the satellite product at the satellite time. Mask: inside the product, not in its exclusion mask, not permanent water. Hit rate = hits / observed; false-alarm ratio = false alarms / predicted; critical success index = hits / (hits + misses + false alarms). A second set of scores is restricted to open ground (grass, crop, bare, wetland), where radar can actually see standing water.

**What was tuned.** Per case, two numbers (the main river's bankfull depth and one Manning value for channel cells) on a small grid of trial values, against the gauge stage before the flood wave (Hat Yai: X.44 while still within its banks, 19 Nov 00:00 to 21 Nov 12:00; Periyar: Neeleeswaram on 14 Aug). The flood peak, its timing, every other gauge and the satellite extent were not used in that search. Trial depths were 4, 5.5, 7, 8.5 m at Hat Yai and 2, 3, 4, 6 m on the Periyar; both chosen depths (8.5 m and 2 m) sit at the end of their range, so the true optimum may lie outside it. The terrain filter window was chosen against surveyed bank levels, as above. Nothing was tuned on the satellite extent.

One numerical setting was changed after seeing validation output, and is stated here for that reason: the first complete runs used theta = 1 and were unstable (11 m over-prediction of the Neeleeswaram peak, a 17 m depth spike in two Hat Yai what-if runs). theta was set to 0.9 for both cases, both were recalibrated on the same pre-flood windows and re-run. The choice was made on stability, but the peak comparison had been seen.

**What-if runs.** Each is a full re-run with the same rain, inflow and downstream level:

- `detention`: an offline basin on the floodplain upstream of the city. Building-free, non-built-up ground below a stated level inside a stated rectangle is lowered by a stated depth (area and volume reported). It has no inlet control, so it starts filling as soon as water reaches it.
- `channel`: a named reach deepened and widened by one cell.
- `permeable`: built-up cells in a district get a higher infiltration capacity and a larger soil store.
- `baseline`: no change.

Reported for each: flooded area, buildings in water over 0.3 m and over 1.0 m (Google Open Buildings v3, confidence at least 0.70), road length cut (OSM, depth over 0.3 m), people in water over 0.3 m (WorldPop 2020 constrained, 100 m).

## Output format (for the front end)

Everything is under `web/data/flood/`.

```
index.json                      list of cases
<case_id>/
  meta.json                     bounds, grid, frame list, sources, method, assumptions
  frames/depth_NN.png           water depth at one time, RGBA, ready to draw
  frames/depth_NN.data.png      same frame as numbers (8-bit)
  max_depth.png / .data.png     maximum depth over the event
  observed/<sat_id>.png         satellite-observed flood extent (RGBA, flooded = pink)
  observed/<sat_id>_not_scored.png   grey where the comparison is not made (permanent water, radar exclusion mask)
  compare/<sat_id>_simulation.png / .data.png        simulated depth at the satellite time
  compare/<sat_id>_flat_fill.png / .data.png         flat-fill depth at the satellite time
  compare/<sat_id>_simulation_agreement.png          green hit, amber miss, red false alarm
  compare/<sat_id>_flat_fill_agreement.png
  scenarios/<id>_max_depth.png / .data.png           maximum depth for each what-if run
  scenarios/<id>_change.png / .data.png              depth change against the baseline (green shallower, red deeper)
  gauges.json                   observed and simulated stage per gauge, inflow, rain
  scores.json                   validation numbers, calibration record, mass balance
  scenarios.json                what-if designs and results
```

### Georeferencing

Every PNG in a case covers exactly `meta.bounds = [west, south, east, north]` in degrees (EPSG:4326) and has `meta.grid.nx` x `meta.grid.ny` pixels. Row 0 is the north edge. Pixels are cell areas, not points. All images in a case share this grid, so they stack without any resampling.

deck.gl:

```js
import {BitmapLayer} from '@deck.gl/layers';
import {COORDINATE_SYSTEM} from '@deck.gl/core';

const meta = await (await fetch(`/data/flood/${caseId}/meta.json`)).json();
const frame = meta.frames[i];

new BitmapLayer({
  id: 'flood-depth',
  image: `/data/flood/${caseId}/${frame.image}`,
  bounds: meta.bounds,                               // [west, south, east, north]
  _imageCoordinateSystem: COORDINATE_SYSTEM.LNGLAT,  // the image is a regular lon/lat grid
  textureParameters: {minFilter: 'nearest', magFilter: 'nearest'},
  opacity: 0.85
});
```

The `.png` files are already coloured (transparent where depth is under 0.05 m) with the ramp in `meta.depth_encoding.colour_ramp`: 0.05 m light blue, 0.3 m, 1 m, 2 m, 4 m and over dark navy. Use them as they are for the time slider.

### Reading depth values

For tooltips, custom colour ramps or 3D water, use the `.data.png` twin. It is an 8-bit greyscale PNG:

```
depth_m = value * 0.05        value 0 = dry (under 0.05 m), value 255 = 12.75 m or more
```

Depth is in metres above the original ground surface. Permanent water (ESA WorldCover water, lake and sea cells) is always 0 and transparent, so a risen lake is not drawn as flooded land. Narrow channels that are not in the water mask show depth only once the water is above the bank.

To look up a point: `col = floor((lon - west) / (east - west) * nx)`, `row = floor((north - lat) / (north - south) * ny)`, then read that pixel from a canvas `getImageData`.

Change maps (`scenarios/<id>_change.data.png`): `depth_change_m = (value - 128) * 0.02`, scenario minus baseline, clipped to -2.56 to +2.54 m.

### meta.json

| Field | Meaning |
|---|---|
| `bounds` | `[west, south, east, north]`, degrees |
| `grid` | `nx`, `ny`, `cell_m` (east-west, north-south), row order |
| `time` | start and end, each as `{local, utc}`, and the UTC offset |
| `frames[]` | `index`, `local`, `utc`, `image`, `data`, `flooded_km2` (area at 0.3 m or more outside permanent water) |
| `max_depth` | `image`, `data` |
| `observed[]` | one entry per satellite product: `id`, `label`, `primary`, time, `image`, `not_scored_image`, and the simulation and flat-fill layers for that time |
| `depth_encoding` | the encoding above, and the colour ramp |
| `sources[]` | name, use, licence, URL, UTC fetch time, status |
| `assumptions[]` | `item`, `label`, `detail`. `label` starts with measured, modelled, assumed, calibrated or not represented. Show the label next to any number drawn from that item |
| `method`, `attribution`, `fetch_failures` | text for an "about this model" panel |

### gauges.json

`gauges[]`: `id`, `lat`, `lon`, `role`, `bank_level_m` (or `danger_level_m`), `observed` and `simulated` as arrays of `[local time, level in m]`. Simulated values are hourly; `null` means the model cell was dry. `forcing`: hourly `inflow_m3s` per inflow point, hourly `downstream_level_m`, and `rain_daily_mm`.

### scores.json

- `extent.<sat_id>`: `simulation`, `flat_fill`, `flat_fill_any_depth`, each with `hits`, `misses`, `false_alarms` (cells), `hit_rate`, `false_alarm_ratio`, `critical_success_index`, `bias_ratio`, `observed_km2`, `predicted_km2`, `mask_km2`; `open_ground_only` repeats simulation and flat fill on open land cover; `flat_fill_level_m` and where it came from.
- `gauges.<id>`: observed and simulated peak level and time, `peak_error_m`, `peak_timing_error_h`, `rmse_m`, `mean_error_m`, and peak height over the bank where a bank level is known.
- `reported_depths_and_impacts[]`: statements from citable sources with URLs.
- `calibration`: what was tuned, against what, every trial, the chosen values.
- `mass_balance.<run>`: volumes in m3 and the closure error.

### scenarios.json

`scenarios[]`: `id` (`baseline`, `detention`, `channel`, `permeable`), `label`, `design` (rectangle, ground-level limit, depth, area, volume, cells changed), `results` (`flooded_area_km2`, `flooded_area_over_1m_km2`, `buildings_over_0p3m`, `buildings_over_1p0m`, `road_km_cut`, `major_road_km_cut`, `people_in_water_over_0p3m`), `change_from_baseline` (same keys, scenario minus baseline), and the image paths.

## Data sources and what failed

All sources and their licences are listed per case in `meta.json`. Things that did not work, and what was used instead:

- **WorldPop** refuses HTTP range reads from GDAL (`Range downloading not supported by this server`), so the whole country file is downloaded and clipped locally.
- **Overpass API**: whole-domain road queries returned HTTP 502/504 on every public mirror tried. The queries are now split into tiles and merged by way id.
- **GFM footprint layer** `gfm_sentinel_1_footprint` is advertised but returns `LayerNotDefined`; it is not used. The GFM exclusion mask covers about 71 % of both domains (built-up, dense vegetation, steep ground), so GFM scores rest on a small scored area.
- **Kerala satellite extent**: HDX has no Kerala 2018 product and Bhuvan has no Kerala 2018 layer, so GFM (keyless WMS) is the only extent used. There is no Sentinel-1 pass between 9 and 21 Aug 2018, so the peak on 16 Aug is not imaged.
- **Kerala gauge series**: INDOFLOODS gives only event summaries. The hourly stage and 6-hourly discharge at Neeleeswaram come from the vector charts in the CWC report. INDOFLOODS gives the peak level as 15.26 m; the CWC report gives EL 12.4 m. The INDOFLOODS discharge (6,166 m3/s on 15 Aug) equals the CWC 08:00 value for that day, so the two agree on flow and differ by 2.86 m on level. Both are reported; the hourly CWC series is the one compared with the model.
- **IMD gridded rain** downloaded without an account; its terms of use were not found. Open-Meteo archive is stored for comparison only.
- **ThaiWater hourly rain** for 2025 could not be obtained (the hourly endpoint returns only recent days), so daily station totals are spread evenly over each day.
- **ThaiWater terms**: no published terms were found for these endpoints.
