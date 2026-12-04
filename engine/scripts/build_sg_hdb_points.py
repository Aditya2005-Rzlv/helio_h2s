"""Location of every public-housing block, for telling housing blocks from other buildings.

Reads engine/data/processed/hdb_blocks.csv and writes web/data/sg/hdb_blocks.json.
Run: python3 engine/scripts/build_sg_hdb_points.py
"""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main() -> None:
    with open(ROOT / "engine" / "data" / "processed" / "hdb_blocks.csv") as f:
        points = [[round(float(r["lon"]), 6), round(float(r["lat"]), 6)] for r in csv.DictReader(f)]
    out = ROOT / "web" / "data" / "sg" / "hdb_blocks.json"
    out.write_text(json.dumps({"_source": "Housing and Development Board property information (data.gov.sg), one point per block.", "points": points}, separators=(",", ":")))
    print(f"wrote {out} ({len(points)} blocks)")


if __name__ == "__main__":
    main()
