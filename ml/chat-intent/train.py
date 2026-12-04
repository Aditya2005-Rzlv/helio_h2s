"""Fine-tune google/gemma-3-270m-it to turn a plan-chat instruction into tool calls.

STATUS: run once on 2026-11-30 (Apple silicon, MPS, full fine-tune, 3 epochs over 6,000 rows):
68.7 minutes, peak memory 4.0 GB. Scores are in README.md ("Fine-tune result").

What it does
  - checks first that the gated model can be read, and stops with instructions if not;
  - trains on data/train.jsonl (the `messages` pairs written by build_dataset.py), with the
    loss on the model turn only (the user turn is a fixed header, so there is nothing to learn
    from predicting it);
  - full fine-tune by default, as in Google's guide for this model; `--method lora` trains
    LoRA adapters instead and merges them at the end;
  - writes the final (merged) model and tokenizer to --out (default: model/).

Settings follow Google's full fine-tuning guide for Gemma 3 270M (learning rate 5e-5, constant
schedule, batch 4, eager attention, 512 tokens); see README.md for the pages. Differences, all
for an Apple-silicon laptop: float32 on MPS, plain AdamW (no fused or 8-bit optimiser, no
bitsandbytes), batch 2 with 8 accumulated steps (the output layer over a 262k-token vocabulary
is the largest tensor, and it scales with the batch), no dataloader workers, and a memory guard.

Run (after `uv pip install -r requirements-train.txt` in a separate venv, accepting the model
terms and `hf auth login`):
  .venv-train/bin/python train.py --max-memory-gb 12
"""
from __future__ import annotations

import argparse
import json
import os
import resource
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODEL_ID = "google/gemma-3-270m-it"

GATE_HELP = f"""
Cannot read {MODEL_ID} from Hugging Face. The model is gated.
  1. Open https://huggingface.co/{MODEL_ID} while signed in and accept Google's usage terms
     (access is granted straight away).
  2. In this terminal run:   hf auth login
     and paste a token with read access (https://huggingface.co/settings/tokens).
  3. Run this script again.
Nothing was downloaded and no training was started.
"""


def check_access(model_id: str) -> None:
    """Fail early, before torch is even imported, if the gated files cannot be fetched."""
    if Path(model_id).exists():
        return
    try:
        from huggingface_hub import hf_hub_download
        from huggingface_hub.errors import GatedRepoError, HfHubHTTPError, LocalEntryNotFoundError, RepositoryNotFoundError
    except ImportError:
        sys.exit("huggingface_hub is not installed. Install the training requirements first:\n  uv pip install -r requirements-train.txt")
    try:
        hf_hub_download(model_id, "config.json")
    except (GatedRepoError, RepositoryNotFoundError):
        sys.exit(GATE_HELP)
    except LocalEntryNotFoundError:
        sys.exit(f"Could not reach Hugging Face and {model_id} is not in the local cache. Check the network, then:{GATE_HELP}")
    except HfHubHTTPError as e:
        code = getattr(getattr(e, "response", None), "status_code", None)
        if code in (401, 403):
            sys.exit(GATE_HELP)
        raise


def rss_gb() -> float:
    """Peak resident memory of this process so far (macOS reports bytes, Linux kilobytes)."""
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak / (1024**3 if sys.platform == "darwin" else 1024**2)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default=MODEL_ID)
    ap.add_argument("--train", default=str(HERE / "data" / "train.jsonl"))
    ap.add_argument("--val", default=str(HERE / "data" / "val.jsonl"))
    ap.add_argument("--out", default=str(HERE / "model"))
    ap.add_argument("--runs", default=str(HERE / "runs"), help="checkpoints and logs")
    ap.add_argument("--method", choices=["full", "lora"], default="full")
    ap.add_argument("--epochs", type=float, default=3.0)
    ap.add_argument("--lr", type=float, default=5e-5)
    ap.add_argument("--batch", type=int, default=2, help="examples per step held in memory")
    ap.add_argument("--accumulate", type=int, default=8, help="steps accumulated per update (effective batch = batch x accumulate)")
    ap.add_argument("--max-length", type=int, default=512)
    ap.add_argument("--val-examples", type=int, default=200, help="validation rows used for the loss each epoch")
    ap.add_argument("--max-memory-gb", type=float, default=12.0, help="stop cleanly if the process or the GPU allocator goes above this")
    ap.add_argument("--limit", type=int, default=0, help="train on the first N rows only (smoke test)")
    ap.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    ap.add_argument("--seed", type=int, default=20261129)
    a = ap.parse_args()

    for p in (a.train, a.val):
        if not Path(p).exists():
            sys.exit(f"{p} is missing. Run build_dataset.py first.")
    check_access(a.model)

    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainerCallback, TrainingArguments
    except ImportError:
        sys.exit("torch / transformers are not installed. Install the training requirements first:\n  uv pip install -r requirements-train.txt")

    device = a.device
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
    torch.manual_seed(a.seed)
    print(f"device {device}; method {a.method}; batch {a.batch} x accumulate {a.accumulate}; memory limit {a.max_memory_gb} GB")

    tok = AutoTokenizer.from_pretrained(a.model)
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "right"

    def encode(row: dict) -> dict | None:
        user, model_turn = row["messages"][0], row["messages"][1]
        prompt = tok.apply_chat_template([user], tokenize=False, add_generation_prompt=True)
        p_ids = tok(prompt, add_special_tokens=False)["input_ids"]
        c_ids = tok(model_turn["content"] + "<end_of_turn>\n", add_special_tokens=False)["input_ids"]
        if len(p_ids) + len(c_ids) > a.max_length:
            return None
        return {"input_ids": p_ids + c_ids, "labels": [-100] * len(p_ids) + c_ids}

    def load(path: str, limit: int) -> list[dict]:
        rows = [json.loads(l) for l in open(path)]
        if limit:
            rows = rows[:limit]
        enc = [e for e in (encode(r) for r in rows) if e]
        if len(enc) < len(rows):
            print(f"  {path}: {len(rows) - len(enc)} rows longer than {a.max_length} tokens were dropped")
        return enc

    train_rows, val_rows = load(a.train, a.limit), load(a.val, a.val_examples)
    longest = max(len(r["input_ids"]) for r in train_rows)
    print(f"train {len(train_rows)} rows, validation {len(val_rows)} rows, longest example {longest} tokens")
    # The chat template must produce the same turn markers build_dataset.py wrote.
    sample = json.loads(open(a.train).readline())
    rendered = tok.apply_chat_template(sample["messages"][:1], tokenize=False, add_generation_prompt=True)
    if not rendered.endswith(sample["text"].split("<start_of_turn>model\n")[0] + "<start_of_turn>model\n"):
        sys.exit("The tokenizer's chat template does not match the turn format in the dataset. Check common.gemma_text against the model's chat_template.")

    def collate(batch: list[dict]) -> dict:
        n = max(len(b["input_ids"]) for b in batch)
        pad = lambda xs, v: xs + [v] * (n - len(xs))
        return {
            "input_ids": torch.tensor([pad(b["input_ids"], tok.pad_token_id) for b in batch]),
            "attention_mask": torch.tensor([pad([1] * len(b["input_ids"]), 0) for b in batch]),
            "labels": torch.tensor([pad(b["labels"], -100) for b in batch]),
        }

    # float32: half precision on MPS is not dependable for training.
    model = AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.float32, attn_implementation="eager")
    model.config.pad_token_id = tok.pad_token_id
    if a.method == "lora":
        try:
            from peft import LoraConfig, get_peft_model
        except ImportError:
            sys.exit("peft is not installed (needed for --method lora). uv pip install -r requirements-train.txt")
        # Rank and targets from Google's LoRA example for this model. The embeddings and output
        # head stay frozen: the task adds no new tokens.
        model = get_peft_model(model, LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none", target_modules="all-linear", task_type="CAUSAL_LM"))
        model.print_trainable_parameters()
    model.to(device)

    class MemoryGuard(TrainerCallback):
        """Stops training (keeping the last checkpoint) if memory passes the limit."""

        def __init__(self) -> None:
            self.peak = 0.0

        def on_substep_end(self, args, state, control, **kw):
            # Sequence lengths vary, so the MPS allocator keeps a pool of differently sized blocks
            # that only grows. Handing them back after every batch keeps the pool near one batch.
            if device == "mps":
                torch.mps.empty_cache()

        def on_step_end(self, args, state, control, **kw):
            if device == "mps":
                torch.mps.empty_cache()
            if state.global_step % 10:
                return
            used = rss_gb()
            if device == "mps":
                used = max(used, torch.mps.driver_allocated_memory() / 1024**3)
            self.peak = max(self.peak, used)
            if used > a.max_memory_gb:
                print(f"\nMemory {used:.1f} GB is over the limit of {a.max_memory_gb} GB at step {state.global_step}. Stopping. Lower --batch or use --method lora.")
                control.should_training_stop = True

    guard = MemoryGuard()
    args = TrainingArguments(
        output_dir=a.runs,
        num_train_epochs=a.epochs,
        learning_rate=a.lr,
        lr_scheduler_type="constant",
        per_device_train_batch_size=a.batch,
        per_device_eval_batch_size=a.batch,
        gradient_accumulation_steps=a.accumulate,
        optim="adamw_torch",
        weight_decay=0.0,
        max_grad_norm=1.0,
        gradient_checkpointing=False,
        fp16=False,
        bf16=False,
        dataloader_num_workers=0,
        dataloader_pin_memory=False,
        logging_steps=20,
        eval_strategy="epoch",
        save_strategy="epoch",
        save_total_limit=1,
        report_to="none",
        seed=a.seed,
        use_cpu=device == "cpu",
    )
    trainer = Trainer(model=model, args=args, train_dataset=train_rows, eval_dataset=val_rows, data_collator=collate, callbacks=[guard])
    t0 = time.time()
    trainer.train()
    minutes = (time.time() - t0) / 60
    final_eval = trainer.evaluate()

    if a.method == "lora":
        model = model.merge_and_unload()
    Path(a.out).mkdir(parents=True, exist_ok=True)
    model.save_pretrained(a.out)
    tok.save_pretrained(a.out)
    record = {
        "base": a.model, "method": a.method, "epochs": a.epochs, "learningRate": a.lr, "batch": a.batch, "accumulate": a.accumulate, "maxLength": a.max_length,
        "trainRows": len(train_rows), "valRows": len(val_rows), "device": device, "minutes": round(minutes, 1), "peakMemoryGb": round(max(guard.peak, rss_gb()), 2),
        "valLoss": final_eval.get("eval_loss"), "steps": trainer.state.global_step, "stoppedByMemoryGuard": bool(guard.peak > a.max_memory_gb),
    }
    (Path(a.out) / "training_record.json").write_text(json.dumps(record, indent=2))
    print(json.dumps(record, indent=2))
    print(f"\nSaved to {a.out}. Next: .venv-train/bin/python evaluate.py --model {a.out}")


if __name__ == "__main__":
    main()
