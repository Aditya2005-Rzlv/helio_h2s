import sys, json, numpy as np, pandas as pd
P, OUT = sys.argv[1], sys.argv[2]
hh, per, b5, b6, b7, b8 = [pd.read_pickle(f"{P}.{n}.pkl") for n in ("hh","per","b5","b6","b7","b8")]
CITIES = {"delhi-ncr": ("Delhi", "07", None), "mumbai": ("Mumbai", "27", ["22"]), "bengaluru": ("Bengaluru", "29", ["18"]), "chennai": ("Chennai", "33", ["02"]),
  "hyderabad": ("Hyderabad", "36", ["23"]), "kolkata": ("Kolkata", "19", ["16"]), "pune": ("Pune", "27", ["25"]), "ahmedabad": ("Ahmedabad", "24", ["07"]),
  "jaipur": ("Jaipur", "08", ["12"]), "kochi": ("Kochi", "32", ["08"]), "india_default": ("Urban India", None, None)}
MAP = {"walk": "walk", "cycle": "cycle", "two_wheeler": "motorcycle", "car": "car", "auto": "auto", "bus": "bus", "metro_rail": "rail"}
M = ["car","motorcycle","auto","bus","rail","walk","cycle"]
for d in (b5, b6, b7, b8): d["m"] = d.g.map(MAP)
# Usual trips to work and education record minutes but not distance. Their distance is estimated as the
# median distance of urban trips by the same mode that took about as long.
MB = [0, 7, 12, 17, 25, 35, 50, 75, 1e9]
_D = pd.concat([b7, b8]); _D = _D[(_D.sector == "2") & (_D.km > 0) & (_D.mins > 0) & _D.m.notna()].copy(); _D["mb"] = pd.cut(_D.mins, MB, labels=False)
def _wq(x, w, q=.5):
    x = np.asarray(x, float); w = np.asarray(w, float); o = np.argsort(x); c = np.cumsum(w[o]); return float(x[o][np.searchsorted(c, q * c[-1])])
KM = {k: _wq(g.km, g.w) for k, g in _D.groupby(["m", "mb"]) if len(g) >= 30}
for d in (b5, b6):
    mb = pd.cut(d.mins, MB, labels=False); d["km"] = [KM.get((m, b)) for m, b in zip(d.m, mb)]
def pick(d, st, ds):
    m = d.sector == "2"
    if st: m &= d.state == st
    if ds: m &= d.district.isin(ds)
    return d[m]
def shares(d, nd=4):
    d = d.dropna(subset=["m"]); t = d.groupby("m").w.sum(); t = t / t.sum(); return {g: round(float(t.get(g, 0)), nd) for g in M}
def wq(x, w, q=.5):
    x = np.asarray(x, float); w = np.asarray(w, float); o = np.argsort(x); c = np.cumsum(w[o]); return float(x[o][np.searchsorted(c, q * c[-1])])
BANDS = [(0, 1.5, 1), (1.5, 4, 3), (4, 8, 6), (8, 14, 10), (14, 1e9, 18)]   # the model's five trip lengths
def fit(d):
    d = d[(d.cost > 0) & (d.km > 0) & (d.km <= 40)]
    if len(d) < 60: return None
    sw = np.sqrt(d.w.values); A = np.vstack([np.ones(len(d)), d.km.values]).T * sw[:, None]; y = d.cost.values * sw
    a, b = np.linalg.lstsq(A, y, rcond=None)[0]
    if a < 0 or b < 0:
        a = 0.0; b = float((d.km * d.cost * d.w).sum() / (d.km ** 2 * d.w).sum())
    return {"n": int(len(d)), "fixed_inr": round(float(a), 1), "per_km_inr": round(float(b), 2), "median_inr": wq(d.cost, d.w)}
def block(st, ds):
    H, W, E, N, O = [pick(d, st, ds) for d in (hh, b6, b5, b7, b8)]
    T = pd.concat([W, E, N, O]); D = pd.concat([N, O]); D = D[(D.km > 0) & (D.mins > 0) & D.m.notna()]
    r = {"sample": {"households": int(len(H)), "trips_to_work": int(len(W) + len(N)), "trips_to_education": int(len(E)), "other_trips": int(len(O)), "trips_with_distance": int(len(D))}}
    r["mode_share"] = shares(T); r["mode_share_work"] = shares(pd.concat([W, N])); r["mode_share_education"] = shares(E); r["mode_share_other"] = shares(O)
    tot = D.w.sum(); r["trip_km"] = {"km": [b[2] for b in BANDS], "share": [round(float(D[(D.km > lo) & (D.km <= hi)].w.sum() / tot), 3) for lo, hi, _ in BANDS], "median": wq(D.km, D.w)}
    A = pd.concat([W, E, N, O]); A = A[(A.km > 0) & A.m.notna()]; ta = A.w.sum()
    r["trip_km_all"] = {"km": [b[2] for b in BANDS], "share": [round(float(A[(A.km > lo) & (A.km <= hi)].w.sum() / ta), 3) for lo, hi, _ in BANDS], "covered": round(float(ta / T.dropna(subset=["m"]).w.sum()), 3)}
    r["mode_share_by_km"] = [{"km": k, "n": int(len(D[(D.km > lo) & (D.km <= hi)])), "share": shares(D[(D.km > lo) & (D.km <= hi)], 3)} for lo, hi, k in BANDS]
    r["mode_share_distance_trips"] = shares(D)
    r["door_to_door"] = {m: {"n": int(len(d)), "km_median": wq(d.km, d.w), "minutes_median": wq(d.mins, d.w), "kmh_median": round(wq(60 * d.km / d.mins, d.w), 1)} for m in M for d in [D[D.m == m]] if len(d) >= 60}
    r["cost"] = {m: f for m in ["car","motorcycle","auto","bus","rail"] for f in [fit(D[D.m == m])] if f}
    hw = H.w.sum()
    r["households_owning"] = {"car": round(float(H[H.car == "1"].w.sum() / hw), 3), "motorcycle": round(float(H[H.moto == "1"].w.sum() / hw), 3), "bicycle": round(float(H[H.bicycle == "1"].w.sum() / hw), 3)}
    r["minutes_to_work_mean"] = round(float((W.mins * W.w).sum() / W[W.mins.notna()].w.sum()), 1)
    return r
out = {"_source": "Derived from the unit-level records of the National Household Travel Survey 2025-26 (NSS 80th round), Ministry of Statistics and Programme Implementation, Government of India. Urban sector only. Weighted with the survey multipliers. Aggregates only; no household records are kept here.",
       "_method": "Mode shares count each usual trip to work or education once and each other trip recorded for the reference day once. Distances, door-to-door times and costs come from the trips that record them (trips to a workplace that is not fixed, and trips for other purposes). Car includes taxis and app cabs; auto is auto-rickshaws and e-rickshaws; rail is metro, suburban rail, monorail and tram; cycle includes cycle rickshaws. A city is the urban part of its district, and Delhi is the urban part of the whole territory.",
       "_check": {}, "cities": {}}
w = pd.concat([b6, b7.drop_duplicates(["key","psn"])]); w = w[(w.age >= 15) & (w.sector == "2")].copy(); t = w.dropna(subset=["g"]).groupby("g").w.sum(); t = 100 * t / t.sum()
out["_check"] = {"what": "Urban workers aged 15 and over by main mode to work, percent: this file's reading of the records against the published factsheet.",
  "from_records": {k: round(float(t[k]), 1) for k in ["walk","cycle","two_wheeler","car","auto","bus","metro_rail"]},
  "factsheet": {"walk": 13.5, "cycle": 5.8, "two_wheeler": 52.3, "car": 5.7, "auto": 8.8, "bus": 9.2, "metro_rail": 5.0}}
for cid, (name, st, ds) in CITIES.items():
    out["cities"][cid] = {"name": name, **block(st, ds)}
# the ten cities pooled, for speeds and costs where one city has too few trips
def pooled(d): return pd.concat([pick(d, st, ds) for _, (n, st, ds) in CITIES.items() if st])
D = pd.concat([pooled(b7), pooled(b8)]); D = D[(D.km > 0) & (D.mins > 0) & D.m.notna()]
out["ten_cities"] = {"door_to_door": {m: {"n": int(len(d)), "km_median": wq(d.km, d.w), "minutes_median": wq(d.mins, d.w), "kmh_median": round(wq(60 * d.km / d.mins, d.w), 1)} for m in M for d in [D[D.m == m]]},
  "cost": {m: fit(D[D.m == m]) for m in ["car","motorcycle","auto","bus","rail"]},
  "minutes_by_km": {m: [{"km": k, "n": int(len(d)), "minutes_median": wq(d.mins, d.w) if len(d) >= 30 else None} for lo, hi, k in BANDS for d in [D[(D.m == m) & (D.km > lo) & (D.km <= hi)]]] for m in M}}
json.dump(out, open(OUT, "w"), indent=1)
out["_method"] += " Usual trips to work and education record their duration but not their distance; in trip_km_all their distance is estimated as the median distance of urban trips by the same mode that took about as long."
json.dump(out, open(OUT, "w"), indent=1)
print({str(k): v for k, v in sorted(KM.items())}); 
for c, r in out["cities"].items(): print(c, r["mode_share"], r["trip_km"], r["trip_km_all"])
