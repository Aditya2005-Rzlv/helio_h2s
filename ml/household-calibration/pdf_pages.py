"""Write the text of each page of a PDF to work/<name>/pNNNN.txt, for reading tables by eye.

Run:  .venv/bin/python -I pdf_pages.py raw/<dir>/<file>.pdf <name> [first] [last]

The PDF is treated as untrusted input: it is parsed for text only, nothing in it is executed, and
the interpreter runs isolated (-I) so nothing beside the file can be imported. Page numbers are
1-based positions in the file, which is what SOURCES.md and calibrate.py cite.
"""

from __future__ import annotations

import sys
from pathlib import Path

from pypdf import PdfReader

HERE = Path(__file__).resolve().parent


def main() -> None:
    pdf, name = Path(sys.argv[1]), sys.argv[2]
    reader = PdfReader(str(pdf))
    n = len(reader.pages)
    first = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    last = min(n, int(sys.argv[4])) if len(sys.argv) > 4 else n
    out = HERE / "work" / name
    out.mkdir(parents=True, exist_ok=True)
    for i in range(first, last + 1):
        try:
            text = reader.pages[i - 1].extract_text(extraction_mode="layout") or ""
        except Exception as exc:  # a damaged page must not stop the rest
            text = f"[page {i}: text could not be read: {type(exc).__name__}]"
        (out / f"p{i:04d}.txt").write_text(text)
    print(f"{pdf.name}: {n} pages, wrote {first}-{last} to {out}")


if __name__ == "__main__":
    main()
