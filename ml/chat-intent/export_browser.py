"""Export the fine-tuned reader for the browser (Transformers.js, ONNX Runtime Web).

  .venv-export/bin/python export_browser.py                 # 4-bit weights, float32 maths
  .venv-export/bin/python export_browser.py --precision int8

Steps:
  1. Microsoft's onnxruntime-genai model builder (a pip package) converts model/ to ONNX.
  2. The local-attention layers are switched to full attention. The two are identical while the
     whole sequence is shorter than the 512-token window, and the browser reader refuses longer
     input (MAX_TOKENS in web/lib/next/browserReader.ts), so nothing changes in the output;
     it removes a dependency on sliding-window cache support in the browser runtime.
  3. The token-embedding lookup is rewritten with standard operators. The builder shares the
     4-bit output weights with the embedding through GatherBlockQuantized, which the browser
     runtime does not implement for this layout; the rewrite reads the same packed weights and
     the same scales, so the numbers are unchanged and the download does not grow.
  4. Files are laid out the way Transformers.js loads them, with the weights cut into parts
     small enough to commit and to serve (web/app/api/next/reader-model reassembles them).

Output: web/public/models/helios-reader/
Score the intermediate folder with score_onnx.py before shipping a new export.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import onnx

from common import load_vocab, prompt_header

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / "web" / "public" / "models" / "helios-reader"
NAMES = {"int4": "model_q4", "int8": "model_quantized"}
PART_BYTES = 40 * 1024 * 1024
SIDE_FILES = ["generation_config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "added_tokens.json", "chat_template.jinja"]
MAX_TOKENS = 512


def plain_embedding_lookup(m: onnx.ModelProto) -> int:
    """Replace GatherBlockQuantized over packed 4-bit weights with Gather and arithmetic.

    The table is uint8 [vocab, blocks, block_size / 2]: two 4-bit values per byte, low half
    first, zero point 8. Value = (q - 8) * scale of its block.
    """
    from onnx import TensorProto, helper, numpy_helper
    import numpy as np

    init = {t.name: t for t in m.graph.initializer}
    done = 0
    for idx, node in enumerate(list(m.graph.node)):
        if node.op_type != "GatherBlockQuantized":
            continue
        attrs = {x.name: helper.get_attribute_value(x) for x in node.attribute}
        if attrs.get("bits") != 4 or attrs.get("gather_axis", 0) != 0 or len(node.input) != 3:
            sys.exit(f"{node.name}: only the 4-bit, row-gathered, symmetric form is handled.")
        producer = next(n for n in m.graph.node if node.input[0] in n.output)
        table = producer.input[0] if producer.op_type == "Reshape" else node.input[0]
        ids, scales, out = node.input[1], node.input[2], node.output[0]
        t = init[table]
        if t.data_type != TensorProto.UINT8 or len(t.dims) != 3:
            sys.exit(f"{table}: expected packed uint8 weights [vocab, blocks, bytes].")
        blocks, half = t.dims[1], t.dims[2]
        p = "/model/embed_tokens/plain"
        consts = {
            f"{p}/c16": np.array(16, np.float32), f"{p}/c8": np.array(8, np.float32), f"{p}/last": np.array([-1], np.int64),
            f"{p}/wide": np.array([0, 0, blocks, half * 2], np.int64), f"{p}/flat": np.array([0, 0, blocks * half * 2], np.int64),
        }
        m.graph.initializer.extend(numpy_helper.from_array(v, k) for k, v in consts.items())
        new = [
            helper.make_node("Gather", [table, ids], [f"{p}/bytes"], name=f"{p}/Gather", axis=0),
            helper.make_node("Cast", [f"{p}/bytes"], [f"{p}/x"], name=f"{p}/Cast", to=TensorProto.FLOAT),
            helper.make_node("Div", [f"{p}/x", f"{p}/c16"], [f"{p}/x16"], name=f"{p}/Div"),
            helper.make_node("Floor", [f"{p}/x16"], [f"{p}/hi"], name=f"{p}/Floor"),
            helper.make_node("Mul", [f"{p}/hi", f"{p}/c16"], [f"{p}/hi16"], name=f"{p}/Mul16"),
            helper.make_node("Sub", [f"{p}/x", f"{p}/hi16"], [f"{p}/lo"], name=f"{p}/SubLo"),
            helper.make_node("Unsqueeze", [f"{p}/lo", f"{p}/last"], [f"{p}/lo1"], name=f"{p}/UnsqueezeLo"),
            helper.make_node("Unsqueeze", [f"{p}/hi", f"{p}/last"], [f"{p}/hi1"], name=f"{p}/UnsqueezeHi"),
            helper.make_node("Concat", [f"{p}/lo1", f"{p}/hi1"], [f"{p}/pairs"], name=f"{p}/Concat", axis=-1),
            helper.make_node("Reshape", [f"{p}/pairs", f"{p}/wide"], [f"{p}/q"], name=f"{p}/ReshapeWide"),
            helper.make_node("Sub", [f"{p}/q", f"{p}/c8"], [f"{p}/centred"], name=f"{p}/SubZero"),
            helper.make_node("Gather", [scales, ids], [f"{p}/s"], name=f"{p}/GatherScales", axis=0),
            helper.make_node("Unsqueeze", [f"{p}/s", f"{p}/last"], [f"{p}/s1"], name=f"{p}/UnsqueezeScales"),
            helper.make_node("Mul", [f"{p}/centred", f"{p}/s1"], [f"{p}/scaled"], name=f"{p}/MulScale"),
            helper.make_node("Reshape", [f"{p}/scaled", f"{p}/flat"], [out], name=f"{p}/ReshapeFlat"),
        ]
        at = list(m.graph.node).index(node)
        m.graph.node.remove(node)
        for k, n in enumerate(new):
            m.graph.node.insert(at + k, n)
        if producer.op_type == "Reshape" and not any(producer.output[0] in n.input for n in m.graph.node):
            m.graph.node.remove(producer)
        done += 1
    return done


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default=str(HERE / "model"))
    ap.add_argument("--precision", choices=list(NAMES), default="int4")
    ap.add_argument("--work", default=str(HERE / "work"))
    ap.add_argument("--out", default=str(OUT))
    a = ap.parse_args()
    model, work, out = Path(a.model), Path(a.work) / f"onnx-{a.precision}", Path(a.out)

    if not (work / "model.onnx").exists():
        r = subprocess.run([sys.executable, str(HERE / "run_builder.py"), "-i", str(model), "-o", str(work), "-p", a.precision, "-e", "cpu", "-c", str(Path(a.work) / "onnx-cache")])
        if r.returncode:
            sys.exit(f"The builder failed (exit {r.returncode}).")

    # Full attention everywhere (see step 2 above).
    m = onnx.load(str(work / "model.onnx"), load_external_data=False)
    changed = 0
    for node in m.graph.node:
        if node.op_type != "GroupQueryAttention":
            continue
        keep = [x for x in node.attribute if x.name != "sliding_window_cache"]
        for x in keep:
            if x.name == "local_window_size" and x.i != -1:
                x.i = -1
                changed += 1
        del node.attribute[:]
        node.attribute.extend(keep)
    embeds = plain_embedding_lookup(m)
    # Transformers.js sizes the empty cache from the declared input shapes, so the head size must
    # be a number there, not a named dimension.
    head_dim = json.loads((model / "config.json").read_text())["head_dim"]
    for v in list(m.graph.input) + list(m.graph.output):
        if v.name.startswith(("past_key_values.", "present.")):
            dims = v.type.tensor_type.shape.dim
            dims[3].ClearField("dim_param")
            dims[3].dim_value = head_dim
            dims[2].dim_param = "past_sequence_length" if v.name.startswith("past") else "total_sequence_length"
    name = NAMES[a.precision]
    for t in m.graph.initializer:
        for e in t.external_data:
            if e.key == "location":
                e.value = f"{name}.onnx_data"

    full = work.parent / f"onnx-{a.precision}-full"   # same model, full attention: score this one
    full.mkdir(exist_ok=True)
    onnx.save(m, str(full / "model.onnx"))
    link = full / f"{name}.onnx_data"
    if not link.exists():
        os.link(work / "model.onnx.data", link)   # a hard link: the runtime refuses data outside the folder
    cfg = json.loads((work / "genai_config.json").read_text())
    cfg["model"]["decoder"].pop("sliding_window", None)
    (full / "genai_config.json").write_text(json.dumps(cfg, indent=2))
    for f in ("tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "added_tokens.json", "chat_template.jinja"):
        if (work / f).exists() and not (full / f).exists():
            (full / f).symlink_to(work / f)

    if out.exists():
        shutil.rmtree(out)
    (out / "onnx").mkdir(parents=True)
    onnx.save(m, str(out / "onnx" / f"{name}.onnx"))
    data = (work / "model.onnx.data").read_bytes()
    parts = [data[i:i + PART_BYTES] for i in range(0, len(data), PART_BYTES)]
    for i, p in enumerate(parts):
        (out / "onnx" / f"{name}.onnx_data.part{i:02d}").write_bytes(p)
    config = json.loads((model / "config.json").read_text())
    config["transformers.js_config"] = {"use_external_data_format": True}
    (out / "config.json").write_text(json.dumps(config, indent=2))
    for f in SIDE_FILES:
        if (model / f).exists():
            shutil.copy2(model / f, out / f)
    record = json.loads((model / "training_record.json").read_text()) if (model / "training_record.json").exists() else {}
    (out / "manifest.json").write_text(json.dumps({
        # Part of every file address, so browsers never mix files from two exports.
        "version": hashlib.sha256((out / "onnx" / f"{name}.onnx").read_bytes() + data[:1 << 20]).hexdigest()[:12],
        "base": record.get("base", "google/gemma-3-270m-it"),
        "precision": a.precision,
        "file": f"onnx/{name}.onnx",
        "data": f"onnx/{name}.onnx_data",
        "dataBytes": len(data),
        "dataParts": len(parts),
        "maxTokens": MAX_TOKENS,
        "promptHeader": prompt_header(load_vocab()),
    }, indent=2))
    print(f"{embeds} embedding lookup rewritten with standard operators")
    print(f"{changed} local-attention layers set to full attention")
    print(f"wrote {out}: {len(parts)} weight parts, {len(data) / 1024**2:.0f} MB")
    print(f"score it:  .venv-export/bin/python score_onnx.py {full} --set test")


if __name__ == "__main__":
    main()
