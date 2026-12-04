# Roof change from orbit: feasibility study

Question: given a before and an after overhead image of one roof, can classic computer vision
say whether solar panels or greenery appeared, well enough to back the "Was it built?" check with
a second, independent signal?

Answer: **not with data that can be had without an account.** The study stopped at the third of
three gates. Nothing was added to `web`.

| Gate | Outcome |
|---|---|
| 1. Imagery at two dates, no login, usable terms | Passed, at 10 m only |
| 2. Labels of changed and unchanged roofs | No change labels exist. A weaker state label ("has solar") exists for 498 large roofs |
| 3. Signal on a spatially blocked hold-out | Failed. Change features score at chance; the state score cannot be told apart from a score built on the roof's surroundings |

All figures below are measured by the scripts in this folder and stored in `model_card.json`.

## Gate 1: imagery

What the app already uses: `web/scripts/fetch-next-orbit.ts` reads EOxCloudless yearly
Sentinel-2 mosaics (10 m, colour picture only, no near infrared) from `tiles.maps.eox.at`. The 2018
and later layers are CC BY-NC-SA 4.0, non-commercial.

| Source | Outcome | Terms |
|---|---|---|
| Sentinel-2 L2A, Collection 1, via Element 84 Earth Search and the AWS open-data bucket | **Used.** 10 m blue, green, red, near infrared; 20 m short-wave infrared and scene classification. Public HTTPS, no key. Two scenes from 2018, two from 2021, tile 48NUG | Copernicus Sentinel data legal notice: free, full and open, any use, with the notice "Contains modified Copernicus Sentinel data" |
| EOxCloudless mosaics (already in the app) | Not used: 8-bit colour picture without near infrared, a yearly blend with no date, non-commercial licence | CC BY-NC-SA 4.0 (2018 onwards) |
| Landsat 8/9 | Not fetched: 30 m, so the median labelled roof (about 3,000 m2) is 3 pixels and the median Jurong East outline (327 m2) is a third of one | Public domain (USGS) |
| Google Solar / Maps imagery | Not used: paid, keyed, and bulk download is outside its terms | Google Maps Platform terms |
| OneMap / SLA orthophoto tiles | Not fetched: the map tiles show one undated current mosaic, so there is no before; no dated archive was found that is open without an account. Terms were not read in full | Singapore Open Data Licence for OneMap data; imagery archive not confirmed |
| OpenAerialMap | Not fetched: not checked for Singapore coverage at two dates; the catalogue is uploads of single flights, so repeat cover of the same labelled roofs is unlikely | CC BY 4.0 per image |

Pixels per roof at 10 m, from the outlines in the repo:

- Jurong East (`data/geo/building_footprints.json`, 8,184 outlines; the feasibility loader keeps
  the 4,250 inside the area): median 327 m2, about 3 pixels. A quarter are under 1.5 pixels, three
  quarters under 10 pixels. 211 outlines (2.6%) reach 50 pixels.
- Labelled roofs (large commercial and institutional buildings across the island): quartiles
  17, 30 and 55 pixel centres inside the outline; the largest has 666.

So Sentinel-2 can only ever speak about malls, factories, hospitals and similar. A panel array
is far smaller than a pixel edge; what a pixel can show is a shift in the average colour of a roof.

## Gate 2: labels

- `web/data/sg/buildings.json` carries `solar_pv` from the BCA Listing of Building Energy
  Performance Data 2020 (`ingest/sg_buildings.py`): 49 buildings true, 505 false, 1,629 not stated.
  It has no install date, no capacity and no share of roof covered.
- The `solarKwp` on the eight Jurong East buildings in the world file is roof *potential* from a
  solar model, not installed capacity. It is not a label.
- No building in Jurong East is flagged true (20 false, 56 not stated).
- No roof in the repo has a known date of change, and no rooftop farm or green roof is labelled at
  all.

So a change classifier cannot be trained or scored. What is possible is a state classifier ("is
there solar on this roof in 2021") and, from it, an unscored guess at change. `labels.py` matches
the flagged buildings to OpenStreetMap outlines already in the repo: 510 roofs (46 with solar);
33 listed points had no outline within 25 m. After dropping roofs under 4 pixels or under cloud,
**498 roofs remain, 45 with solar**, in 45 spatial blocks of 3 km, 20 of which hold a roof with solar.

## Gate 3: signal

Logistic regression on per-roof features, whole 3 km blocks held out (5 folds, 20 repeats). AUC is
the chance that a roof with solar scores above one without; 0.5 is a coin toss.

| Features | AUC (held out) | 90% interval (block bootstrap) |
|---|---:|---|
| Roof, 2021 (band means, within-roof spread, NDVI, blue / near infrared, NDBI, brightness) | 0.756 | 0.675 to 0.809 |
| Roof, 2021 minus 2018 (the change features) | 0.588 | not computed |
| Roof 2021 and change together | 0.709 | not computed |
| Roof, 2018 | 0.687 | not computed |
| Control: pixels *around* the roof, 2021 | 0.684 | 0.603 to 0.742 |
| Control: roof size only | 0.677 | 0.601 to 0.727 |
| Control: building type from the listing, no imagery | 0.585 | 0.533 to 0.672 |
| Shuffled labels (200 runs) | 0.493 mean | 95th percentile 0.586 |

Reading:

1. **Change features are at chance** (0.588 against 0.586 for the 95th percentile of shuffled
   labels), and adding them to the state features lowers the score. That is expected when the label
   has no date, and it means the before/after difference, the thing this study was for, carries no
   measurable information here.
2. **The state score is above chance but is not shown to come from the roof.** Its lead over the
   surroundings control is 0.07 with a 90% interval of -0.02 to +0.16, which includes zero. Much of
   the 0.756 is what kind of place and how big a building it is. A random forest on the same
   features scores 0.648, below roof size alone, so the result also depends on the model family.
3. At a probability cut of 0.5 the balanced accuracy is 0.70: it finds 63% of the roofs with solar,
   and 21% of the roofs it flags have solar, which is nearly four false alarms for every true
   detection.
4. It rests on 45 roofs with solar, none of them in Jurong East, all of them large.

The pass rule in `train.py` was set before any score was read (AUC of at least 0.70, above shuffled
labels, at least 0.05 above roof size). The 2021 state features met it. The surroundings and
building-type controls and the bootstrap interval were added afterwards, as checks that could only
make the rule stricter; the requirement that the lead over every control stay above zero across the
interval is the one that failed. Both facts are in `model_card.json` (`checks`, `passed: false`).

## What would change the answer

- **Dated installs.** A list of roofs with the year solar went on (EMA or SERIS registers, HDB
  SolarNova block lists with commissioning years, or the app's own confirmed "Was it built?"
  outcomes once there are a few hundred) would make a real change label.
- **Sharper imagery.** At 0.5 m or better, panels are visible as objects. That means licensed
  aerial or commercial satellite imagery, which this study was not allowed to fetch.
- Until then, the photo-based check stays the only evidence, and the "From orbit" panel should keep
  describing its image difference as modelled, for sites of several hectares.

## Files

| File | Purpose |
|---|---|
| `labels.py` | Matches flagged buildings to roof outlines; writes `work/roofs.json` |
| `fetch.py` | Fetches the Sentinel-2 windows into `raw/`, one folder per file; writes `SOURCES.md` |
| `features.py` | Per-roof features and controls; writes `work/features.json` |
| `train.py` | Blocked hold-out, controls, shuffled labels, bootstrap; writes `model_card.json` |
| `SOURCES.md` | URL, date, size, SHA-256 and terms of every fetched file |
| `model_card.json` | Every measured figure quoted above |

Run, from this folder, with the local environment (`uv venv .venv && uv pip install --python
.venv/bin/python numpy rasterio scikit-learn`):

    .venv/bin/python -I labels.py
    .venv/bin/python -I fetch.py      # about 357 MB into raw/
    .venv/bin/python -I features.py   # peak memory about 1.3 GB
    .venv/bin/python -I train.py

`raw/`, `work/` and `.venv/` are git-ignored. Fetched files are read as data only.
