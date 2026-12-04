"""Export the fine-tuned model to ONNX for Transformers.js, with the precision as a parameter.

STATUS: written, not run. The browser export that is in use is export_browser.py.

Path followed: Google's "Convert Gemma 3 270M to ONNX" notebook (gemma-cookbook,
Demos/Emoji-Gemma-on-Web/resources), which runs a builder script, build_gemma.py, as
  python build_gemma.py --model_name <model> --output <dir> -p fp32 fp16 q4 q4f16
and writes onnx/model.onnx, onnx/model_fp16.onnx, onnx/model_q4.onnx, onnx/model_q4f16.onnx.
This script wraps that command for the merged model train.py saves, checks the result, and
makes sure the tokenizer and config files Transformers.js needs sit next to the onnx/ folder.

The builder is third-party code and is NOT downloaded here. Fetch it yourself, read it, and
pass its path:
  curl -L -o work/build_gemma.py https://gist.githubusercontent.com/xenova/a219dbf3c7da7edd5dbb05f92410d7bd/raw/45f4c5a5227c1123efebe1e36d060672ee685a8e/build_gemma.py
  .venv-export/bin/python export_onnx.py --builder work/build_gemma.py --dtype q4

Precision (`--dtype`, one or more of fp32, fp16, q4, q4f16):
  q4     4-bit weights, float32 maths. The default: what Google's browser demo loads on WebGPU.
  fp32   full precision, about 1.1 GB. The reference for checking the others.
  fp16, q4f16   half-precision maths. CAUTION: Gemma 3 270M is reported to produce garbage
         tokens on the WebGPU backend with fp16 (microsoft/onnxruntime issue 26732). Do not
         ship these for WebGPU without testing them in the target browsers; they are still
         usable on WASM for comparison.

In the browser (Transformers.js):
  const generator = await pipeline("text-generation", "<url or path of the output folder>",
                                   { dtype: "q4", device: navigator.gpu ? "webgpu" : "wasm" });
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = {"fp32": "model.onnx", "fp16": "model_fp16.onnx", "q4": "model_q4.onnx", "q4f16": "model_q4f16.onnx"}
HALF = {"fp16", "q4f16"}
# Files Transformers.js reads from the model folder besides onnx/*.
SIDE_FILES = ["config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "added_tokens.json", "chat_template.jinja"]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default=str(HERE / "model"), help="merged model directory written by train.py")
    ap.add_argument("--out", default=str(HERE / "onnx-out"))
    ap.add_argument("--dtype", nargs="+", choices=list(FILES), default=["q4"])
    ap.add_argument("--builder", required=True, help="path to build_gemma.py (see the top of this file)")
    ap.add_argument("--allow-half-precision", action="store_true", help="needed to export fp16 / q4f16; read the caution first")
    a = ap.parse_args()

    model, out, builder = Path(a.model), Path(a.out), Path(a.builder)
    if not (model / "config.json").exists():
        sys.exit(f"{model} is not a model directory. Run train.py first (it saves the merged model there).")
    if not builder.exists():
        sys.exit(f"{builder} not found. Download build_gemma.py as described at the top of this file.")
    half = sorted(HALF & set(a.dtype))
    if half and not a.allow_half_precision:
        sys.exit(f"{', '.join(half)} use half-precision maths, which is reported to give garbage output for this model on WebGPU "
                 "(microsoft/onnxruntime issue 26732). Re-run with --allow-half-precision if you want them for testing.")
    try:
        import onnx  # noqa: F401
        import onnxruntime  # noqa: F401
    except ImportError:
        sys.exit("onnx / onnxruntime are not installed. Install requirements-export.txt into a separate environment first.")

    out.mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, str(builder), "--model_name", str(model), "--output", str(out), "-p", *a.dtype]
    print("running:", " ".join(cmd))
    r = subprocess.run(cmd)
    if r.returncode:
        sys.exit(f"The builder failed (exit {r.returncode}). If it could not load a local directory, push the merged model to a private "
                 "Hugging Face repo and pass that repo id with --model, as the notebook does.")

    for name in SIDE_FILES:
        if (model / name).exists() and not (out / name).exists():
            shutil.copy2(model / name, out / name)
    missing = [FILES[d] for d in a.dtype if not (out / "onnx" / FILES[d]).exists()]
    if missing:
        sys.exit(f"Expected files are missing from {out / 'onnx'}: {', '.join(missing)}")
    for need in ("config.json", "tokenizer.json"):
        if not (out / need).exists():
            sys.exit(f"{out / need} is missing; Transformers.js cannot load the folder without it.")

    print(f"\nExported to {out}:")
    for p in sorted((out / "onnx").iterdir()):
        print(f"  onnx/{p.name}  {p.stat().st_size / 1024**2:.0f} MB")
    if half:
        print("\nCAUTION: fp16 / q4f16 were exported. Test them on WebGPU in each target browser before use; fp32 and q4 are the safe choices there.")
    print("\nNext: check the exported model gives the same calls as the PyTorch one on the held-out instructions before shipping it. "
          "Results from onnxruntime in Python can differ from ONNX Runtime Web, so the final check belongs in the browser.")


if __name__ == "__main__":
    main()
