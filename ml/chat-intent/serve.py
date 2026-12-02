"""Serve the fine-tuned plan-instruction reader over HTTP on this machine.

  .venv-train/bin/python serve.py            # 127.0.0.1:8090
  .venv-train/bin/python serve.py --port 8091 --device cpu

POST /read  {"text": "...", "changes": [{"label": "...", "kind": "..."}]}
  -> {"calls": [{"name": "...", "args": {...}}], "valid": true, "ms": 612, "model": "...", "device": "mps"}
GET  /health -> {"ok": true, "model": "...", "device": "..."}

The web app calls this when SMALL_READER_URL is set (web/app/api/next/chat/route.ts).
The model only chooses tool calls. Finding the place, validating and refusing stay in chat.ts.
The prompt is built by common.py, the same code used in training and scoring.
"""
from __future__ import annotations

import argparse
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from common import gemma_text, load_vocab, prompt_header, user_turn
from evaluate import parse_calls

HERE = Path(__file__).resolve().parent
MAX_TEXT = 400
MAX_CHANGES = 40


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default=str(HERE / "model"))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8090)
    ap.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    ap.add_argument("--max-new-tokens", type=int, default=160)
    a = ap.parse_args()

    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if not (Path(a.model) / "config.json").exists():
        raise SystemExit(f"{a.model} is not a model directory. Run train.py first.")
    device = a.device
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
    tok = AutoTokenizer.from_pretrained(a.model)
    model = AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.float32, attn_implementation="eager").to(device).eval()
    record = Path(a.model) / "training_record.json"
    name = json.loads(record.read_text()).get("base", "fine-tuned model") if record.exists() else "fine-tuned model"
    header = prompt_header(load_vocab())
    stop = [i for i in (tok.eos_token_id, tok.convert_tokens_to_ids("<end_of_turn>")) if i is not None]
    lock = threading.Lock()  # one generation at a time

    def read(text: str, changes: list[dict]) -> dict:
        prompt = gemma_text(user_turn(header, text, changes))
        ids = tok(tok.bos_token + prompt, add_special_tokens=False, return_tensors="pt").to(device)
        t = time.perf_counter()
        with lock, torch.no_grad():
            out = model.generate(**ids, max_new_tokens=a.max_new_tokens, do_sample=False, eos_token_id=stop, pad_token_id=tok.pad_token_id)
        ms = round((time.perf_counter() - t) * 1000)
        calls, valid = parse_calls(tok.decode(out[0][ids["input_ids"].shape[1]:], skip_special_tokens=True))
        return {"calls": calls, "valid": valid, "ms": ms, "model": name, "device": device}

    class Handler(BaseHTTPRequestHandler):
        def send(self, code: int, body: dict) -> None:
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/health":
                return self.send(200, {"ok": True, "model": name, "device": device})
            self.send(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/read":
                return self.send(404, {"error": "not found"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n <= 0 or n > 64_000:
                    return self.send(400, {"error": "body must be 1 to 64,000 bytes"})
                body = json.loads(self.rfile.read(n))
                text = str(body.get("text", "")).strip()
                if not (2 <= len(text) <= MAX_TEXT):
                    return self.send(400, {"error": f"text must be 2 to {MAX_TEXT} characters"})
                raw = body.get("changes") or []
                if not isinstance(raw, list):
                    return self.send(400, {"error": "changes must be a list"})
                changes = [{"label": str(c.get("label", ""))[:80], "kind": str(c.get("kind", ""))[:30]} for c in raw[:MAX_CHANGES] if isinstance(c, dict)]
            except (ValueError, AttributeError):
                return self.send(400, {"error": "body must be JSON"})
            try:
                self.send(200, read(text, changes))
            except Exception as e:  # the caller falls back to another reader
                self.send(500, {"error": type(e).__name__})

        def log_message(self, *_args) -> None:
            pass

    print(f"Reader {name} on {device}: http://{a.host}:{a.port}/read")
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
