"""Shared pieces: the fixed prompt the small model sees, the held-out test sets, the leak rule,
and the scoring rule (a faithful Python port of the comparison in
web/scripts/verify-next-chat.ts)."""
from __future__ import annotations

import json
import math
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
FRONTEND = REPO / "web"
EVAL_PATH = FRONTEND / "data" / "next" / "chat_eval.json"
VOCAB_PATH = HERE / "vocab.json"
DATA_DIR = HERE / "data"
HARD_PATH = HERE / "data_hard" / "hard_test.jsonl"
WORK_DIR = HERE / "work"

# Arguments the model may emit, per tool. `extendByM` is not in the Gemini declarations but the
# app accepts it (normaliseCall in chat.ts turns it into a length) and the labelled set expects it.
TOOL_ARGS = {
    "add_change": ["kind", "also", "where", "from", "to", "shape", "lengthM", "builtYear"],
    "move_change": ["target", "to", "eastM", "northM"],
    "resize_change": ["target", "factor", "lengthM", "extendByM"],
    "update_change": ["target", "builtYear", "label"],
    "remove_change": ["target"],
    "add_shock": ["type", "startYear"],
    "remove_shock": ["type"],
    "set_view": ["year", "lookAt"],
    "undo": [],
    "redo": [],
    "clear_plan": [],
}


def load_vocab() -> dict:
    if not VOCAB_PATH.exists():
        raise SystemExit("vocab.json is missing. From web run: npx tsx ../ml/chat-intent/tools/export_vocab.ts")
    return json.loads(VOCAB_PATH.read_text())


def prompt_header(vocab: dict) -> str:
    """The fixed part of every user turn. Inference must send exactly this text."""
    tools = " ".join(n + ("{" + ",".join(a) + "}" if a else "") for n, a in TOOL_ARGS.items())
    return (
        "Turn the instruction into plan tool calls. Reply with a JSON list only. Reply [] if it is not an edit.\n"
        f"Tools: {tools}\n"
        f"Kinds: {' '.join(vocab['addableKinds'])}\n"
        f"Events: {' '.join(s[0] for s in vocab['shockWords'])}\n"
        "Copy place and target words from the instruction in lower case."
    )


def user_turn(header: str, text: str, changes: list[dict] | None) -> str:
    plan = "; ".join(f"{c['label']} ({c['kind']})" for c in (changes or [])) or "empty"
    return f"{header}\nPlan: {plan}\nInstruction: {text}"


def completion(calls: list[dict]) -> str:
    """Strict compact JSON: the only text the model is trained to produce."""
    return json.dumps(calls, separators=(",", ":"), ensure_ascii=False)


def gemma_text(user: str, model: str | None = None) -> str:
    """Gemma chat-turn markup (the tokenizer adds <bos>). With model=None this is the
    generation prompt."""
    s = f"<start_of_turn>user\n{user}<end_of_turn>\n<start_of_turn>model\n"
    return s if model is None else s + f"{model}<end_of_turn>\n"


def load_eval() -> list[dict]:
    return json.loads(EVAL_PATH.read_text())["cases"]


def load_hard() -> list[dict]:
    """The harder hand-written test set (data_hard/HARD_TEST_CARD.txt). Never used for training."""
    if not HARD_PATH.exists():
        return []
    return [json.loads(l) for l in open(HARD_PATH) if l.strip()]


def keyword_predictions(rows: list[dict], name: str) -> list[list[dict]] | None:
    """The app's keyword reader on arbitrary instructions (tools/keyword_predict.ts; needs node)."""
    WORK_DIR.mkdir(exist_ok=True)
    src, dst = WORK_DIR / f"{name}_in.jsonl", WORK_DIR / f"{name}_keyword.jsonl"
    with open(src, "w") as f:
        for r in rows:
            f.write(json.dumps({"text": r["text"], "changes": r.get("changes") or []}) + "\n")
    try:
        subprocess.run(["npx", "tsx", str(HERE / "tools" / "keyword_predict.ts"), str(src), str(dst)], cwd=FRONTEND, check=True, capture_output=True, text=True, timeout=300)
    except Exception as e:  # noqa: BLE001
        print(f"could not run keyword_predict.ts: {e}")
        return None
    return [json.loads(l)["calls"] for l in open(dst)]


def leak_key(text: str) -> str:
    """Two texts are the same instruction if they differ only by case, punctuation or spacing."""
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", text.lower())).strip()


# ---- Scoring (port of verify-next-chat.ts) --------------------------------------------------
# TypeScript:
#   got.length === expect.length && expect.every((e, i) => got[i].name === e.name &&
#     Object.entries(e.args ?? {}).every(([k, v]) => typeof v === "number"
#       ? Math.abs(Number(got[i].args[k]) - v) < 1e-6
#       : JSON.stringify(got[i].args[k]) === JSON.stringify(v)))
# Only the arguments listed in the expectation are checked; extra arguments are allowed.

_MISSING = object()


def _js_number(v) -> float:
    if v is _MISSING:
        return math.nan
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return 0.0
        try:
            return float(s)
        except ValueError:
            return math.nan
    return math.nan


def _js_stringify(v) -> str | None:
    if v is _MISSING:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return json.dumps(v, separators=(",", ":"), ensure_ascii=False)


def arg_ok(expected, got_args: dict, key: str) -> bool:
    got = got_args.get(key, _MISSING) if isinstance(got_args, dict) else _MISSING
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        return abs(_js_number(got) - expected) < 1e-6
    return _js_stringify(got) == _js_stringify(expected)


def case_ok(expect: list[dict], got: list[dict]) -> bool:
    if len(got) != len(expect):
        return False
    for e, g in zip(expect, got):
        if g.get("name") != e["name"]:
            return False
        for k, v in (e.get("args") or {}).items():
            if not arg_ok(v, g.get("args") or {}, k):
                return False
    return True


def score(cases: list[dict], preds: list[list[dict]]) -> dict:
    """Exact-match rate plus per-tool and per-argument breakdowns.

    Per tool: every expected call of that tool, counted correct when the predicted list has the
    same length and the call at the same position has the right name and listed arguments.
    Per argument: every listed argument of every expected call, compared at the same position.

    A case may list `acceptable`: other call lists that are also a correct reading. The case is
    exact when the prediction matches `expect` or any of them; the per-tool and per-argument rows
    always compare against `expect`. A case with a `category` is also counted under it.
    """
    exact = 0
    tool: dict[str, list[int]] = {}
    arg: dict[str, list[int]] = {}
    case_tool: dict[str, list[int]] = {}
    category: dict[str, list[int]] = {}
    failures = []
    for c, got in zip(cases, preds):
        exp = c["expect"]
        good = case_ok(exp, got) or any(case_ok(alt, got) for alt in c.get("acceptable") or [])
        exact += good
        if c.get("category"):
            cc = category.setdefault(c["category"], [0, 0])
            cc[0] += good
            cc[1] += 1
        key = "none" if not exp else exp[0]["name"] if len(exp) == 1 else "multi"
        ct = case_tool.setdefault(key, [0, 0])
        ct[0] += good
        ct[1] += 1
        if not good:
            failures.append({"text": c["text"], "want": exp, "got": got})
        aligned = len(got) == len(exp)
        for i, e in enumerate(exp):
            g = got[i] if i < len(got) else None
            name_ok = bool(g) and g.get("name") == e["name"]
            call_good = aligned and name_ok and all(arg_ok(v, g.get("args") or {}, k) for k, v in (e.get("args") or {}).items())
            t = tool.setdefault(e["name"], [0, 0])
            t[0] += call_good
            t[1] += 1
            for k, v in (e.get("args") or {}).items():
                a = arg.setdefault(f"{e['name']}.{k}", [0, 0])
                a[0] += bool(name_ok and arg_ok(v, g.get("args") or {}, k))
                a[1] += 1
    return {"n": len(cases), "exact": exact, "exact_rate": exact / max(1, len(cases)), "by_case_type": case_tool, "by_category": category, "by_tool": tool, "by_arg": arg, "failures": failures}


def print_score(title: str, s: dict, show_failures: int = 0) -> None:
    print(f"\n{title}: {s['exact']}/{s['n']} exact ({100 * s['exact_rate']:.1f}%)")
    if s.get("by_category"):
        print("  by category:         " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in s["by_category"].items()))
    print("  by instruction type: " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in sorted(s["by_case_type"].items())))
    print("  by tool call:        " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in sorted(s["by_tool"].items())))
    print("  by argument:         " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in sorted(s["by_arg"].items())))
    for f in s["failures"][:show_failures]:
        print(f"    miss: {f['text']!r}\n      want {completion(f['want'])}\n      got  {completion(f['got'])}")
