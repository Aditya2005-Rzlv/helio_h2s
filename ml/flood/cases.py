"""Case definitions for the HELIOS flood simulation pipeline.

Every number here is either a measured station attribute (with its source) or an
explicit modelling assumption. Nothing in this file is tuned against the
satellite extent; the calibrated channel parameters live in
work/<case>/calibration.json and are written by run_case.py.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw"
WORK = ROOT / "work"
APP_OUT = ROOT.parent.parent / "web" / "data" / "flood"

USER_AGENT = "flood-model-research/1.0"

M_PER_DEG_LAT = 110574.0


def m_per_deg_lon(lat: float) -> float:
    return 111320.0 * math.cos(math.radians(lat))


@dataclass
class Grid:
    west: float
    south: float
    east: float
    north: float
    dx: float  # nominal cell size, metres
    nx: int = 0
    ny: int = 0
    dx_m: float = 0.0  # actual east-west cell size at mid latitude
    dy_m: float = 0.0

    def __post_init__(self) -> None:
        lat0 = 0.5 * (self.south + self.north)
        self.ny = int(round((self.north - self.south) * M_PER_DEG_LAT / self.dx))
        self.nx = int(round((self.east - self.west) * m_per_deg_lon(lat0) / self.dx))
        self.dy_m = (self.north - self.south) * M_PER_DEG_LAT / self.ny
        self.dx_m = (self.east - self.west) * m_per_deg_lon(lat0) / self.nx

    @property
    def dlon(self) -> float:
        return (self.east - self.west) / self.nx

    @property
    def dlat(self) -> float:
        return (self.north - self.south) / self.ny

    def cell(self, lon: float, lat: float) -> tuple[int, int]:
        """Row (0 = north), column of the cell containing lon/lat."""
        i = int((lon - self.west) / self.dlon)
        j = int((self.north - lat) / self.dlat)
        return min(max(j, 0), self.ny - 1), min(max(i, 0), self.nx - 1)

    def transform(self):
        from rasterio.transform import from_bounds

        return from_bounds(self.west, self.south, self.east, self.north, self.nx, self.ny)


@dataclass
class Case:
    id: str
    name: str
    country: str
    grid: Grid
    tz_hours: float
    t_start: datetime  # local time, naive
    t_end: datetime
    dem_tiles: list[str]
    worldcover_tile: str
    open_buildings_token: str
    worldpop_url: str
    main_rivers: dict[str, dict]  # OSM name fragment -> {"width": m, "depth": m}
    gauges: dict[str, dict]
    inflows: dict[str, dict]
    satellite: dict[str, dict]
    downstream: dict
    scenarios: dict[str, dict] = field(default_factory=dict)
    # weight of a face's own discharge in the momentum update (solver.py); 1.0 = Bates et al. (2010) unchanged.
    # With 1.0 the water surface oscillated from cell to cell in deep channel water in both cases (README, "Hydraulics").
    theta: float = 0.9
    notes: dict[str, str] = field(default_factory=dict)

    @property
    def raw(self) -> Path:
        return RAW / self.id

    @property
    def work(self) -> Path:
        return WORK / self.id

    @property
    def out(self) -> Path:
        return APP_OUT / self.id

    def seconds(self, t: datetime) -> float:
        return (t - self.t_start).total_seconds()

    def utc_to_local(self, t: datetime) -> datetime:
        return (t + timedelta(hours=self.tz_hours)).replace(tzinfo=None)


def _dem_url(lat: int, lon: int) -> str:
    name = f"Copernicus_DSM_COG_10_N{lat:02d}_00_E{lon:03d}_00_DEM"
    return f"https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"


HATYAI = Case(
    id="hatyai_2025",
    name="Hat Yai, lower U-Tapao basin, Thailand: flood of 19-27 November 2025",
    country="TH",
    # 60 m: the U-Tapao channel is 40-60 m wide, so one cell is one channel width;
    # 2x2 aggregation of the 30 m surface model also damps its pixel noise.
    grid=Grid(west=100.35, south=6.915, east=100.56, north=7.20, dx=60.0),
    tz_hours=7.0,
    t_start=datetime(2025, 11, 18, 0, 0),
    t_end=datetime(2025, 11, 28, 0, 0),
    dem_tiles=[_dem_url(6, 100), _dem_url(7, 100)],
    worldcover_tile="https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N06E099_Map.tif",
    open_buildings_token="305",
    worldpop_url="https://data.worldpop.org/GIS/Population/Global_2000_2020_Constrained/2020/BSGM/THA/tha_ppp_2020_constrained.tif",
    main_rivers={
        # name fragments matched against OSM name / name:en / name:th
        # way_ids: three unnamed OSM `waterway=river` ways that are the U-Tapao main stem between the named pieces
        "U-Tapao": {"match": ["ตะเภา", "U-Tapao", "U Taphao", "U-Taphao", "U Tapao"], "way_ids": [502095133, 244177517, 730950685], "width": 50.0, "depth": 6.0},
        "Khlong R.1": {"match": ["ภูมินาถดำริ", "Phuminat", "คลอง ร.1"], "width": 70.0, "depth": 5.0},
    },
    gauges={
        # id, coordinates and bank level from ThaiWater waterlevel_load (measured station metadata)
        "X.44": {"thaiwater_id": 2591, "lat": 7.00218, "lon": 100.456062, "bank": 7.15, "river": "U-Tapao", "role": "validation (peak) / calibration (pre-flood rise only)"},
        "X.90": {"thaiwater_id": 2589, "lat": 6.93124, "lon": 100.439857, "bank": 9.34, "river": "U-Tapao", "role": "inflow boundary"},
        "X.181": {"thaiwater_id": 726679, "lat": 7.05997, "lon": 100.453194, "bank": 5.0, "river": "U-Tapao", "role": "validation"},
        "ONE037": {"thaiwater_id": 1109526, "lat": 7.134997, "lon": 100.45321, "bank": 0.836, "river": "U-Tapao", "role": "validation"},
        "SLA007": {"thaiwater_id": 858, "lat": 7.079418, "lon": 100.42788, "bank": 1.592, "river": None, "role": "validation"},
        "X.174": {"thaiwater_id": 2590, "lat": 6.98637, "lon": 100.481857, "bank": 8.88, "river": None, "role": "context (Khlong Wa tributary)"},
        "SLA005": {"thaiwater_id": 859, "lat": 7.261514, "lon": 100.42447, "bank": 0.974, "river": None, "role": "downstream boundary (Songkhla Lake level)"},
    },
    inflows={
        "U-Tapao at X.90": {"gauge": "X.90", "lat": 6.93124, "lon": 100.439857, "river": "U-Tapao"},
    },
    satellite={
        "eos_rs_2025-11-23": {
            "kind": "eos_rs",
            "utc": datetime(2025, 11, 23, 23, 3),
            "label": "EOS-RS Flood Proxy Map, Sentinel-1, 23 Nov 2025 23:03 UTC",
            "primary": True,
        },
        "gfm_2025-11-23": {
            "kind": "gfm",
            "wms_time": "2025-11-23",
            "utc": datetime(2025, 11, 23, 23, 3),
            "label": "Copernicus GFM observed flood extent, Sentinel-1, 23 Nov 2025",
            "primary": False,
        },
    },
    downstream={"kind": "gauge_level", "gauge": "SLA005", "edge": "north", "fallback_level": 0.6},
    scenarios={
        "detention": {
            "label": "Detention basin on the U-Tapao floodplain between gauge X.90 and the city",
            # building-free, non-built-up ground at or below max_ground_m inside the rectangle
            # (west, south, east, north), excavated depth_m below present ground; no inlet control
            "bbox": [100.4447, 6.9400, 100.4660, 6.9750],
            "max_ground_m": 8.0,
            "depth_m": 3.0,
        },
        "channel": {
            "label": "Khlong R.1 (Khlong Phuminat Damri) bypass: bed lowered 1.5 m and widened by one cell along its full length in the domain",
            "river": "Khlong R.1",
            "deepen_m": 1.5,
            "widen_cells": 1,
        },
        "permeable": {
            "label": "Permeable ground across the Hat Yai municipal core (built-up cells only)",
            "bbox": [100.455, 6.985, 100.495, 7.030],
            "infil_mm_h": 8.0,
            "storage_mm": 100.0,
        },
    },
)

PERIYAR = Case(
    id="periyar_2018",
    name="Lower Periyar, Kerala (Aluva to Kochi), India: flood of August 2018",
    country="IN",
    # 90 m: the domain is three times the Hat Yai area and the Periyar is 200-400 m
    # wide, so the channel is still 2-4 cells across; 60 m would triple the run time.
    grid=Grid(west=76.15, south=9.93, east=76.52, north=10.31, dx=90.0),
    tz_hours=5.5,
    t_start=datetime(2018, 8, 8, 0, 0),
    t_end=datetime(2018, 8, 21, 12, 0),
    dem_tiles=[_dem_url(9, 76), _dem_url(10, 76)],
    worldcover_tile="https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N09E075_Map.tif",
    open_buildings_token="3b1",
    worldpop_url="https://data.worldpop.org/GIS/Population/Global_2000_2020_Constrained/2020/BSGM/IND/ind_ppp_2020_constrained.tif",
    main_rivers={
        "Periyar": {"match": ["Periyar", "പെരിയാർ", "Marthandavarma", "Mangalapuzha", "Mangalappuzha"], "exclude": ["valley", "irrigation", "canal", "pvip"], "width": 250.0, "depth": 6.0},
        "Chalakudy": {"match": ["Chalakudy", "Chalakkudy", "Chalakudi", "ചാലക്കുടി"], "exclude": ["irrigation", "canal"], "width": 120.0, "depth": 4.0},
    },
    gauges={
        # INDOFLOODS metadata (gauge-420, gauge-430); coordinates are rounded in the source
        "Neeleeswaram": {"lat": 10.1833, "lon": 76.5, "danger": 10.0, "warning": 9.0, "river": "Periyar", "role": "inflow boundary; stage used for calibration (14 Aug) and validation (peak)"},
        "Arangali": {"lat": 10.2814, "lon": 76.3153, "danger": 8.1, "warning": 7.1, "river": "Chalakudy", "role": "inflow boundary"},
    },
    inflows={
        "Periyar at Neeleeswaram": {"gauge": "Neeleeswaram", "lat": 10.1833, "lon": 76.5, "river": "Periyar"},
        "Chalakudy at Arangali": {"gauge": "Arangali", "lat": 10.2814, "lon": 76.3153, "river": "Chalakudy"},
    },
    satellite={
        "gfm_2018-08-21": {
            "kind": "gfm",
            "wms_time": "2018-08-21",
            "utc": datetime(2018, 8, 21, 0, 40),
            "label": "Copernicus GFM observed flood extent, Sentinel-1A, 21 Aug 2018 00:40 UTC (recession)",
            "primary": True,
        },
        "gfm_2018-08-09": {
            "kind": "gfm",
            "wms_time": "2018-08-09",
            "utc": datetime(2018, 8, 9, 0, 40),
            "label": "Copernicus GFM observed flood extent, Sentinel-1A, 9 Aug 2018 00:40 UTC (onset of first wave)",
            "primary": False,
        },
    },
    downstream={"kind": "constant", "level": 0.6, "edge": "west"},
    scenarios={
        "detention": {
            "label": "Detention basin on the low Periyar floodplain between Kalady and Aluva",
            "bbox": [76.395, 10.105, 76.46, 10.175],
            "max_ground_m": 8.0,
            "depth_m": 3.0,
        },
        "channel": {
            "label": "Periyar, Mangalapuzha branch (Aluva to the backwater): bed lowered 1.5 m and widened by one cell",
            "river": "Periyar",
            "reach_bbox": [76.27, 10.105, 76.355, 10.17],
            "deepen_m": 1.5,
            "widen_cells": 1,
        },
        "permeable": {
            "label": "Permeable ground across Aluva municipality and its southern suburbs (built-up cells only)",
            "bbox": [76.33, 10.07, 76.38, 10.125],
            "infil_mm_h": 8.0,
            "storage_mm": 100.0,
        },
    },
)

CASES = {c.id: c for c in (HATYAI, PERIYAR)}

# ESA WorldCover v200 class -> Manning n (s m^-1/3), infiltration capacity (mm/h),
# soil storage before saturation (mm), percolation once saturated (mm/h).
# Values are assumptions in the range used in the rain-on-grid literature
# (e.g. Chow 1959 tables for n); they are not calibrated.
LANDCOVER = {
    10: ("Tree cover", 0.100, 10.0, 150.0, 0.5),
    20: ("Shrubland", 0.070, 8.0, 120.0, 0.5),
    30: ("Grassland", 0.040, 6.0, 100.0, 0.5),
    40: ("Cropland", 0.040, 4.0, 80.0, 0.5),
    50: ("Built-up", 0.060, 1.0, 10.0, 0.1),
    60: ("Bare / sparse vegetation", 0.030, 3.0, 50.0, 0.3),
    70: ("Snow and ice", 0.030, 0.0, 0.0, 0.0),
    80: ("Permanent water", 0.030, 0.0, 0.0, 0.0),
    90: ("Herbaceous wetland", 0.060, 0.5, 10.0, 0.0),
    95: ("Mangroves", 0.100, 0.5, 10.0, 0.0),
    100: ("Moss and lichen", 0.040, 3.0, 50.0, 0.3),
}
CHANNEL_MANNING = 0.035
# secondary OSM waterways: (assumed top width m, assumed bankfull depth m)
SECONDARY_WATERWAYS = {"river": (20.0, 3.0), "canal": (15.0, 3.0), "stream": (6.0, 1.5), "drain": (4.0, 1.5), "ditch": (3.0, 1.0)}
OPEN_WATER_DEPTH = 3.0  # assumed mean depth of lake / lagoon / sea cells (no open bathymetry)
FLOOD_DEPTH_THRESHOLD = 0.30  # m; a cell counts as flooded at or above this depth
