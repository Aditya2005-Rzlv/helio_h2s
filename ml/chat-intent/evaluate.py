"""Score a reader on the held-out instructions, the synthetic validation split, or the harder
hand-written set.

  .venv/bin/python evaluate.py --baseline                     the exported classic baseline on the 72
  .venv/bin/python evaluate.py --baseline --set hard          the same on data_hard/hard_test.jsonl
  .venv/bin/python evaluate.py --keyword --set hard           the app's keyword reader (needs node)
  .venv-train/bin/python evaluate.py --model model/           a fine-tuned model directory
  .venv-train/bin/python evaluate.py --model model/ --set hard

Scoring is the rule from web/scripts/verify-next-chat.ts, re-implemented in common.py:
the predicted list must have the same number of calls, each with the right tool name and every
listed argument equal (numbers within 1e-6). Extra arguments are not penalised.

Reports: exact-match rate, per-tool and per-argument breakdowns (and per category on the hard
set), the share of outputs that were not valid JSON calls (always 0 for the baseline and the
keyword reader, which do not emit text), and the median time per instruction.

The --model path needs the training requirements and has not been run on this machine yet.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from pathlib import Path

from common import DATA_DIR, FRONTEND, HARD_PATH, TOOL_ARGS, gemma_text, keyword_predictions, load_eval, load_hard, load_vocab, print_score, prompt_header, score, user_turn


def parse_calls(text: str) -> tuple[list[dict], bool]:
    """Strict reading of model output: a JSON list of {name, args}. Returns (calls, valid)."""
    text = text.strip()
    try:
        data = json.loads(text)
    except ValueError:
        return [], False
    if not isinstance(data, list):
        return [], False
    out = []
    for c in data:
        if not (isinstance(c, dict) and c.get("name") in TOOL_ARGS and isinstance(c.get("args", {}), dict)):
            return [], False
        out.append({"name": c["name"], "args": c.get("args", {})})
    return out, True


def load_cases(split: str) -> list[dict]:
    if split == "test":
        return load_eval()
    if split == "hard":
        cases = load_hard()
        if not cases:
            sys.exit(f"{HARD_PATH} is missing or empty.")
        return cases
    rows = [json.loads(l) for l in open(DATA_DIR / f"{split}.jsonl")]
    return [{"text": r["instruction"], "changes": r["changes"], "expect": r["calls"]} for r in rows]


def run_baseline(path: Path, cases: list[dict]):
    from intent_core import Predictor

    p = Predictor(json.loads(path.read_text()))
    preds, times = [], []
    for c in cases:
        t = time.perf_counter()
        preds.append(p.predict(c["text"], c.get("changes") or []))
        times.append((time.perf_counter() - t) * 1000)
    return preds, times, 0


def run_keyword(cases: list[dict], name: str):
    preds = keyword_predictions(cases, name)
    if preds is None:
        sys.exit("the keyword reader needs node: run from a checkout where `npx tsx` works in web")
    return preds, [0.0] * len(cases), 0


def run_model(model_dir: str, cases: list[dict], device: str, max_new_tokens: int):
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer
    except ImportError:
        sys.exit("torch / transformers are not installed in this environment. Use the training environment:\n  .venv-train/bin/python evaluate.py --model <dir>")
    if not Path(model_dir).exists():
        sys.exit(f"{model_dir} does not exist. Run train.py first.")
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
    tok = AutoTokenizer.from_pretrained(model_dir)
    model = AutoModelForCausalLM.from_pretrained(model_dir, torch_dtype=torch.float32, attn_implementation="eager").to(device).eval()
    header = prompt_header(load_vocab())
    stop = [i for i in (tok.eos_token_id, tok.convert_tokens_to_ids("<end_of_turn>")) if i is not None]
    preds, times, invalid = [], [], 0
    for c in cases:
        prompt = gemma_text(user_turn(header, c["text"], c.get("changes") or []))
        ids = tok(tok.bos_token + prompt, add_special_tokens=False, return_tensors="pt").to(device)
        t = time.perf_counter()
        with torch.no_grad():
            out = model.generate(**ids, max_new_tokens=max_new_tokens, do_sample=False, eos_token_id=stop, pad_token_id=tok.pad_token_id)
        times.append((time.perf_counter() - t) * 1000)
        text = tok.decode(out[0][ids["input_ids"].shape[1]:], skip_special_tokens=True)
        calls, valid = parse_calls(text)
        invalid += not valid
        preds.append(calls)
    return preds, times, invalid


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--baseline", nargs="?", const=str(FRONTEND / "data" / "next" / "intent_baseline.json"), help="exported baseline file (default: the one in web)")
    g.add_argument("--model", help="fine-tuned model directory")
    g.add_argument("--keyword", action="store_true", help="the app's keyword reader (keywordCalls in chat.ts), run through node")
    ap.add_argument("--split", "--set", dest="split", choices=["test", "val", "hard"], default="test", help="test: the 72 labelled instructions; val: synthetic validation; hard: data_hard/hard_test.jsonl")
    ap.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    ap.add_argument("--max-new-tokens", type=int, default=200)
    ap.add_argument("--show", type=int, default=20, help="how many misses to print")
    ap.add_argument("--json", help="also write the result to this file")
    a = ap.parse_args()

    cases = load_cases(a.split)
    if a.baseline:
        name = f"Classic baseline ({Path(a.baseline).name})"
        preds, times, invalid = run_baseline(Path(a.baseline), cases)
    elif a.keyword:
        name = "Keyword reader (keywordCalls)"
        preds, times, invalid = run_keyword(cases, f"{a.split}_eval")
    else:
        name = f"Model {a.model}"
        preds, times, invalid = run_model(a.model, cases, a.device, a.max_new_tokens)
    s = score(cases, preds)
    where = {"test": f"the {len(cases)} held-out instructions", "val": "synthetic validation", "hard": f"the {len(cases)} hard hand-written instructions"}[a.split]
    print_score(f"{name} on {where}", s, show_failures=a.show)
    print(f"  invalid JSON: {invalid}/{len(cases)} ({100 * invalid / len(cases):.1f}%)")
    if not a.keyword:
        print(f"  median time per instruction: {statistics.median(times):.3f} ms (first call {times[0]:.3f} ms)")
    if a.json:
        Path(a.json).write_text(json.dumps({"reader": name, "split": a.split, "n": s["n"], "exact": s["exact"], "exactRate": s["exact_rate"], "byInstructionType": s["by_case_type"], "byCategory": s["by_category"], "byTool": s["by_tool"],
                                            "byArgument": s["by_arg"], "invalidJson": invalid, "medianMs": statistics.median(times), "failures": s["failures"]}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
