import sys, json, numpy as np, pandas as pd
D = sys.argv[1]; OUT = sys.argv[2]
def load(name, cols, off):
    # cols: name -> (start,end) 1-based inclusive. off: 0 for HH/PER (sub-round present), -1 for trip blocks
    with open(f"{D}/{name}.TXT", encoding="latin-1") as f:
        s = pd.Series(f.read().splitlines())
    df = pd.DataFrame()
    df["key"] = s.str.slice(16 + off, 35 + off)
    df["sector"] = s.str.slice(16 + off, 17 + off)
    df["state"] = s.str.slice(17 + off, 19 + off)
    df["district"] = s.str.slice(20 + off, 22 + off)
    for c, (a, b) in cols.items():
        df[c] = s.str.slice(a - 1, b).str.strip()
    return df
num = lambda x: pd.to_numeric(x, errors="coerce")
hh = load("NHTS80HH", dict(size=(45,46), bicycle=(53,54), nbicycle=(55,56), moto=(57,58), nmoto=(59,60), car=(69,70), ncar=(71,72), mce=(125,134), w=(137,146)), 0)
per = load("NHTS80PER", dict(psn=(36,38), gender=(39,39), age=(40,42), licence=(46,46), status=(47,47), w=(54,63)), 0)
b5 = load("NHTS80BL05", dict(psn=(35,37), mins=(43,45), cost=(46,50), mode=(51,52), w=(75,84)), -1)
b6 = load("NHTS80BL06", dict(psn=(35,37), mins=(43,45), cost=(46,50), mode=(51,53), w=(78,87)), -1)
b7 = load("NHTS80BL07", dict(psn=(35,37), km=(41,43), mins=(49,51), mode=(52,53), cost=(54,58), w=(59,68)), -1)
b8 = load("NHTS80BL08", dict(psn=(35,37), km=(44,47), mins=(53,56), mode=(57,59), cost=(60,64), purpose=(65,66), w=(67,76)), -1)
for d in (hh, per, b5, b6, b7, b8):
    d["w"] = num(d["w"]) / 100
    for c in d.columns:
        if c in ("mins","cost","km","age","size","mce","nbicycle","nmoto","ncar","mode","purpose"): d[c] = num(d[c])
per["pk"] = per.key + per.psn
age = per.set_index("pk")["age"]
for d in (b5, b6, b7, b8): d["age"] = (d.key + d.psn).map(age)
def grp(m):
    if m == 1: return "walk"
    if m in (2, 3): return "cycle"
    if 11 <= m <= 13: return "two_wheeler"
    if 21 <= m <= 27: return "car"
    if m in (31, 32): return "auto"
    if 41 <= m <= 44: return "bus"
    if 51 <= m <= 54: return "metro_rail"
    if m == 61: return "train"
    return "other"
for d in (b5, b6, b7, b8): d["g"] = d["mode"].map(lambda m: grp(m) if m == m else None)
def shares(d):
    d = d.dropna(subset=["g"]); t = d.groupby("g").w.sum(); return (100 * t / t.sum()).round(1).to_dict()
res = {"rows": {k: len(v) for k, v in dict(hh=hh, per=per, b5=b5, b6=b6, b7=b7, b8=b8).items()}}
res["hh_by_sector"] = hh.sector.value_counts().to_dict()
w15 = b6[b6.age >= 15]
res["check_worker"] = {"rural": shares(w15[w15.sector == "1"]), "urban": shares(w15[w15.sector == "2"]), "all": shares(w15)}
res["check_student"] = shares(b5)
def wmean(d, c):
    d = d.dropna(subset=[c]); return float((d[c] * d.w).sum() / d.w.sum()) if len(d) else None
res["check_work_minutes"] = {"all": wmean(w15, "mins"), "rural": wmean(w15[w15.sector=="1"], "mins"), "urban": wmean(w15[w15.sector=="2"], "mins")}
# urban districts ranked by population, with metro/suburban rail usage, for the big states
out = {}
for st in ["07","27","29","33","36","19","24","09","08","32"]:
    p = per[(per.state == st) & (per.sector == "2")].groupby("district").agg(n=("w","size"), pop=("w","sum"))
    wk = b6[(b6.state == st) & (b6.sector == "2")]
    wk = wk.assign(rail=wk["mode"].isin([51,52,53,54]) * wk.w, m51=(wk["mode"]==51)*wk.w, m52=(wk["mode"]==52)*wk.w)
    r = wk.groupby("district").agg(workers=("w","sum"), rail=("rail","sum"), m51=("m51","sum"), m52=("m52","sum"), nw=("w","size"))
    j = p.join(r).sort_values("pop", ascending=False).head(8)
    j["rail_pct"] = (100 * j.rail / j.workers).round(1); j["metro_pct"] = (100*j.m51/j.workers).round(1); j["sub_pct"] = (100*j.m52/j.workers).round(1)
    out[st] = j[["n","pop","nw","rail_pct","metro_pct","sub_pct"]].round(0).reset_index().to_dict("records")
res["districts"] = out
json.dump(res, open(OUT, "w"), indent=1, default=float)
for k in ("rows","hh_by_sector","check_worker","check_student","check_work_minutes"): print(k, json.dumps(res[k], default=float))
for st, rows in out.items():
    print(st); [print("  ", r) for r in rows]
for n, d in dict(hh=hh, per=per, b5=b5, b6=b6, b7=b7, b8=b8).items(): d.to_pickle(f"{OUT}.{n}.pkl")
