"""Score an exported ONNX reader (onnxruntime-genai folder) on the same sets as evaluate.py.

  .venv-export/bin/python score_onnx.py work/onnx-int4 --set test
  .venv-export/bin/python score_onnx.py work/onnx-int4 --set hard --json work/onnx_int4_hard.json

The prompt and the scoring rule are the ones in common.py, so the figures compare directly
with evaluate.py --model. Greedy decoding, as in serve.py.
"""
from __future__ import annotations

import argparse
import json
import statistics
import time

import onnxruntime_genai as og

from common import gemma_text, load_vocab, print_score, prompt_header, score, user_turn
from evaluate import load_cases, parse_calls


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("model")
    ap.add_argument("--split", "--set", dest="split", choices=["test", "val", "hard"], default="test")
    ap.add_argument("--max-new-tokens", type=int, default=200)
    ap.add_argument("--show", type=int, default=0)
    ap.add_argument("--json")
    a = ap.parse_args()

    model = og.Model(a.model)
    tok = og.Tokenizer(model)
    header = prompt_header(load_vocab())
    cases = load_cases(a.split)
    preds, times, invalid = [], [], 0
    for c in cases:
        ids = tok.encode("<bos>" + gemma_text(user_turn(header, c["text"], c.get("changes"))))
        params = og.GeneratorParams(model)
        params.set_search_options(do_sample=False, max_length=max(1024, len(ids) + a.max_new_tokens))
        t = time.perf_counter()
        gen = og.Generator(model, params)
        gen.append_tokens(ids)
        n = 0
        while not gen.is_done() and n < a.max_new_tokens:
            n += 1
            gen.generate_next_token()
        times.append((time.perf_counter() - t) * 1000)
        text = tok.decode(gen.get_sequence(0)[len(ids):]).replace("<end_of_turn>", "")
        calls, valid = parse_calls(text)
        invalid += 0 if valid else 1
        preds.append(calls)
    s = score(cases, preds)
    s.update({"reader": f"ONNX {a.model}", "split": a.split, "invalidJson": invalid, "medianMs": statistics.median(times)})
    print_score(s["reader"], s, a.show)
    print(f"not valid JSON: {invalid}; median {s['medianMs']:.0f} ms")
    if a.json:
        json.dump(s, open(a.json, "w"), indent=1)


if __name__ == "__main__":
    main()
