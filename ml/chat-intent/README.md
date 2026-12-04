# Plan-chat intent models

The plan chat turns a typed instruction ("add a cycle lane from Jurong East MRT to Chinese Garden station") into tool calls (`add_change {kind, from, to}`), which `web/lib/next/chat.ts` then validates and applies. Today a cloud model chooses the calls, with a keyword reader as the fallback. This folder prepares two local readers:

1. a classic baseline (TF-IDF + logistic regression + rules) that runs in the browser in well under a millisecond: **trained, measured and exported**;
2. a fine-tune of Gemma 3 270M to run in the browser tab: **scripts written, not yet run**.

All readers only choose calls. Finding the place, validating and refusing stay in `chat.ts`.

## Status

| Step | Script | State |
|---|---|---|
| Vocabulary export | `tools/export_vocab.ts` | Run. `vocab.json` written. |
| Dataset | `build_dataset.py` | Run. 6,000 train, 600 validation, 72 held out, 17 change kinds (new road included). Leak checks passed. |
| Hard test set | `data_hard/hard_test.jsonl` | Written: 188 hand-written instructions in 11 categories. Both readers scored on it. |
| Classic baseline | `baseline.py` | Run. Numbers below. |
| Browser predictor | `web/lib/next/intentBaseline.ts` | Written and checked against Python. Not wired into the chat. |
| Evaluation | `evaluate.py` | Run for the baseline and the keyword reader, on the 72, on validation and on the hard set. The model path is written and syntax-checked, not run. |
| Fine-tune | `train.py` | Written only. Dependencies not installed, no weights downloaded. |
| ONNX export | `export_onnx.py` | Written only. |

## Held-out rule

The 72 labelled instructions in `web/data/next/chat_eval.json` are the test set. No test instruction, nor a text that differs from one only by case, punctuation or spacing, may appear in training or validation. `build_dataset.py` drops such candidates while generating, re-reads the files it wrote, prints the check and fails if any leak remains. Do not tune templates by looking at test misses; use the validation split.

The harder set in `data_hard/hard_test.jsonl` (188 hand-written instructions; see `data_hard/HARD_TEST_CARD.md`) is held out the same way and more strictly: a training or validation text may not equal one of its instructions nor contain one as a run of whole words. `build_dataset.py` enforces and prints this alongside the check for the 72. It was written by a language model, not by officers, and must never be used for training or for tuning a reader.

## What each file does

| File | Purpose |
|---|---|
| `tools/export_vocab.ts` | Reads the tools, change kinds, kind and event synonyms from `chat.ts` and real station, bus stop and building names from `web/data`, into `vocab.json`. |
| `build_dataset.py` | Generates the synthetic instruction → tool-call set from templates over that vocabulary; writes `data/{train,val,test}.jsonl`, `prompt_header.txt` and `DATASET_CARD.md`. Deterministic (seed). |
| `data_hard/hard_test.jsonl`, `data_hard/HARD_TEST_CARD.md` | The harder held-out set and its card. Each case has a category; some list `acceptable` alternative readings. |
| `common.py` | The fixed prompt, the leak key, and the scoring rule: a Python port of the comparison in `web/scripts/verify-next-chat.ts`, extended to accept a case's `acceptable` alternatives and to count by category. |
| `intent_core.py` | The baseline's predictor in plain Python. Mirrored by `intentBaseline.ts`. |
| `baseline.py` | Trains the baseline, scores it and the keyword reader, prunes and exports it to `web/data/next/intent_baseline.json`. |
| `tools/keyword_predict.ts` | Runs the app's keyword reader over any JSONL, for the comparison on validation and on the hard set. |
| `evaluate.py` | Scores the baseline, the keyword reader or a fine-tuned model directory on the 72, on validation or on the hard set (`--set test`, `val`, `hard`): exact match, per category, per tool, per argument, invalid-JSON rate, median latency. |
| `train.py` | Fine-tunes `google/gemma-3-270m-it` (full, or LoRA with `--method lora`). |
| `export_onnx.py` | Exports the merged model to ONNX for Transformers.js with the precision as a parameter. |
| `requirements-train.txt`, `requirements-export.txt` | Dependencies for the last two. Not installed. |

## Commands, in order

Already run (repeatable; scikit-learn only, peak memory about 0.5 GB):

```sh
cd web && npx tsx ../ml/chat-intent/tools/export_vocab.ts      # only when chat.ts vocabulary changes
cd ../ml/chat-intent
uv venv --python 3.11 && uv pip install scikit-learn numpy
.venv/bin/python build_dataset.py        # dataset + leak check + dataset card
.venv/bin/python baseline.py             # train, score, compare with keyword reader, export
.venv/bin/python evaluate.py --baseline  # score the exported file on the 72
.venv/bin/python evaluate.py --baseline --set hard   # the same file on the 188 hard instructions, by category
.venv/bin/python evaluate.py --keyword --set hard    # the app's keyword reader on the same set (needs node)
cd ../../web && npx tsx scripts/verify-next-intent.ts ../ml/chat-intent/work/val_predictions.jsonl
```

Run all of it again whenever a change kind is added to `chat.ts`: the vocabulary export first, then phrases for the new kind in `ADD_PHRASES` and `TARGET_NOUNS` (`build_dataset.py` stops if a kind has none).

To start the fine-tune later (not run yet):

```sh
# 1. (person) Sign in at https://huggingface.co/google/gemma-3-270m-it and accept Google's usage terms.
cd ml/chat-intent
uv venv .venv-train --python 3.11
uv pip install --python .venv-train/bin/python -r requirements-train.txt
# 2. (person) Log in so the gated files can be fetched:
.venv-train/bin/hf auth login
# 3. Smoke test (a few minutes), then the real run:
.venv-train/bin/python train.py --limit 200 --epochs 1 --out work/smoke-model --runs work/smoke-runs
.venv-train/bin/python train.py --max-memory-gb 12
# 4. Score it on the 72 held-out instructions, on validation, and on the hard set:
.venv-train/bin/python evaluate.py --model model/
.venv-train/bin/python evaluate.py --model model/ --split val
.venv-train/bin/python evaluate.py --model model/ --set hard
# 5. Export for the browser (separate environment; download and read build_gemma.py first, see export_onnx.py):
uv venv .venv-export --python 3.11
uv pip install --python .venv-export/bin/python -r requirements-export.txt
.venv-export/bin/python export_onnx.py --builder work/build_gemma.py --dtype q4
```

`train.py` checks access before importing torch. If the terms are not accepted or the machine is not logged in, it stops with the two steps above and downloads nothing.

## Measured so far

All figures are from runs on this machine on 2026-11-29 (Apple M4 Pro), after the new-road kind was added, scored with the rule from `verify-next-chat.ts`: same number of calls, right tool names, every listed argument equal; extra arguments are not penalised.

| Reader | 72 held-out instructions | 188 hard hand-written | 600 synthetic validation | of which 134 with typos | 466 without |
|---|---|---|---|---|---|
| Keyword reader (`keywordCalls`) | 72/72 | 66/188 (35.1%) | 348/600 (58.0%) | 48/134 | 300/466 |
| Classic baseline, all features | 72/72 | not scored | 584/600 (97.3%) | not split | not split |
| Classic baseline, exported (pruned) | 72/72 | 95/188 (50.5%) | 583/600 (97.2%) | 119/134 | 464/466 |

The hard set by category (right answers out of the cases in the category):

| Category | Cases | Keyword reader | Exported baseline |
|---|---|---|---|
| indirect phrasing | 14 | 1 | 4 |
| typos and SMS spelling | 16 | 0 | 10 |
| Singlish and informal | 16 | 7 | 8 |
| several edits in one message | 15 | 1 | 3 |
| references to earlier changes | 17 | 12 | 12 |
| numbers, units, relative sizes | 20 | 4 | 5 |
| dates | 16 | 3 | 6 |
| negations and non-edits (no call) | 18 | 5 | 8 |
| tricky place names | 17 | 16 | 15 |
| new road against other road kinds | 21 | 11 | 12 |
| stress tests and shocks | 18 | 6 | 12 |

How to read this:

- **The 72 do not separate the readers; the hard set does.** Both readers read all 72. On the 188 hard instructions the baseline reads 95 and the keyword reader 66: 56 are read by both, 39 by the baseline only, 10 by the keyword reader only, 83 by neither. The hard set was written by a language model, not by officers, so the levels are indicative; the ordering of the readers and the weak categories are the useful part.
- **Both readers are poor at the same things.** Several edits in one message (1 and 3 of 15), numbers that are spelt out or relative (4 and 5 of 20), indirect requests (1 and 4 of 14), dates beyond a plain year (3 and 6 of 16) and instructions that must produce no call (5 and 8 of 18: "don't add any more bus stops" adds a bus stop in both). These are the categories a fine-tuned model has to win to be worth its size.
- **Where the baseline is clearly ahead:** typos (10 of 16 against 0) and stress tests (12 against 6). Where they are level: references (12 each), tricky place names (15 and 16), the new road against other road kinds (12 and 11).
- **The baseline's confidence does not flag its hard-set mistakes.** On validation, answering only at 0.7 or above covers 581/600 instructions with 12 wrong; at 0.9, 542/600 with 7 wrong. On the hard set the same thresholds cover 142/188 with 64 wrong and 107/188 with 43 wrong. A threshold tuned on validation is not a safe gate for instructions unlike the training data. Agreement between the two readers is not one either: they give identical calls on 348/600 validation instructions with 2 wrong, but on 84/188 hard instructions with 28 wrong.
- **Validation favours the baseline.** It comes from the same generator as the training data, so it shares the label conventions the baseline was trained on. The keyword reader's 58% there reflects phrasings and conventions it was never written for (closing particles such as "lah" ending up inside a place name, verbs it does not know, typos), not a fair head-to-head.
- **The new road kind.** The 26 validation instructions that add a new road: exported baseline 25, keyword reader 15, and the previous export (trained before the kind existed) 0; that previous export reads 548/600 of this validation split. No validation instruction without a new road is read as one by the new export.
- **Hardest for the exported baseline on validation:** instructions with several edits 86/93, `resize_change` 70/75 calls, `add_change.also` 9/11, `update_change.label` 14/16, `add_shock.type` 59/61. Misses are mostly typos in the verb that the argument rules key on, or in the joining verb of a multi-step request.
- **Pruning cost:** keeping 1,500 features per model (300 for events) instead of 12,880 / 9,134 / 1,654 takes the file from 1,310 KB to 212 KB of model (218 KB with metadata; about 70 KB gzipped) and costs 1 validation instruction (584 → 583) and nothing on the 72. The count was 1,200 before the new-road kind; on this data 1,200 features give 578/600 on validation (72/72 on the 72) and 1,800 give 583/600, so 1,500 was chosen on validation. At 600 features validation falls to 566 and the 72 to 71; at 300 to 486 and 61.
- **Speed:** Python predictor median 0.059 ms per instruction; TypeScript predictor median 0.023 ms, 95th percentile 0.055 ms (Node, 3,600 predictions). Training takes about 3.8 s; the whole of `baseline.py` peaks at about 0.5 GB.
- **Python/TypeScript parity:** identical calls on 72/72 labelled instructions, 600/600 validation instructions and 188/188 hard instructions.

Not measured: anything about Gemma (accuracy, invalid-JSON rate, latency, memory), the ONNX export, and any reader in a browser. `evaluate.py --model <dir> --set hard` is the one command that will score a fine-tuned model on the hard set; it has been syntax-checked only, because torch is not installed here.

## The baseline, briefly

An instruction is split into clauses ("then", ";", "and" before a verb). For each clause, TF-IDF features (word 1–2 grams, character 2–4 grams, and whether the clause points at something already in the plan) go to three logistic-regression models: tool (11 tools or "not an edit"), change kind, event. Rules then read the other arguments from the words: places after a preposition, the target after the verb, year, length, factor, direction. The kind table from `chat.ts` is used to spot a second kind ("solar canopy with ev charging").

Known limits: place names are not checked against a gazetteer, so the kind model can be swayed by words in a place name ("… outside Aft Defu Lane 12" read as a bus lane); typos inside a place name are passed through for the app's place finder to reject; it has no notion of conversation history.

## The baseline in the chat

Wired as a fallback only: `web/app/api/next/chat/route.ts` uses it when Gemini is not configured, fails or times out, and only when its confidence is 0.9 or more; otherwise the keyword reader answers. The response says which reader answered. The instant-first-guess design below is not built.

`predictIntent(text, changes)` from `web/lib/next/intentBaseline.ts` returns `{ calls, confidence }` in the same shape as `keywordCalls`. One way to use it as an instant first guess:

1. On submit, run the keyword reader and the baseline locally (both under a millisecond).
2. If they agree, or the baseline's confidence is high (0.9 is a starting threshold from the validation figures above; the hard-set figures show that neither test is a safe gate on unfamiliar wording, so keep the undo in step 4 prominent), apply the calls at once through `runCalls` and say which reader answered, as the chat already does with `source`.
3. If they disagree or confidence is low, show the baseline's reading as a pending suggestion and send the instruction to Gemini as today; apply Gemini's calls when they arrive, or the suggestion if Gemini fails.
4. Every edit is already undoable, so a wrong instant guess costs one "undo".

Load the model file with a dynamic `import()` so its 218 KB is fetched only when the chat opens. When the fine-tuned Gemma is ready it takes the place of the cloud call in step 3, with Gemini behind it.

## The fine-tune (run once; see "Fine-tune result")

`train.py` trains on the `messages` pairs in `data/train.jsonl`. The user turn is the fixed header in `prompt_header.txt`, then the plan, then the instruction; the model turn is a compact JSON list of calls. Loss is taken on the model turn only. Inference must send the same header (`common.user_turn`).

Choices and where they come from:

- **Full fine-tune by default**, learning rate 5e-5, constant schedule, eager attention, 512-token limit: the settings in Google's full fine-tuning guide for Gemma 3 270M. Google also publishes a QLoRA example for this model (rank 16, alpha 32, all linear layers) and states no preference; `--method lora` follows that example without 4-bit loading, which needs bitsandbytes and does not apply on Apple silicon.
- **Changed for this laptop** (my decisions, not from a Google page, none of which mention MPS): float32, plain AdamW, batch 2 with 8 accumulated steps, no dataloader workers, 3 epochs rather than 5 because the set is larger than the guide's, and a memory guard (`--max-memory-gb`, default 12) that stops training cleanly if the process or the MPS allocator passes the limit.
- **Trainer:** the guide uses `SFTTrainer` from `trl`; `train.py` uses the plain `Trainer` with its own tokenisation so the loss can be masked to the model turn without depending on a `trl` version.

Estimates, not measurements:

| | Estimate | Basis |
|---|---|---|
| Time, full fine-tune, 3 epochs | 30–75 minutes | 9,000 steps of 2 examples of about 300 tokens on an M4 Pro GPU; the per-step time is a guess until the smoke test is run |
| Peak memory, full fine-tune | 6–9 GB | float32 weights, gradients and two Adam moments are about 4.3 GB for 268M parameters; the output layer over a 262k-token vocabulary adds roughly 0.7 GB per copy at batch 2 |
| Peak memory, `--method lora` | 4–6 GB | no gradients or optimiser state for the base weights |
| Disk | about 6 GB | environments about 1.5 GB, model download about 0.6 GB, one checkpoint plus the saved model about 2.2 GB, ONNX fp32 about 1.1 GB and q4 about 0.3 GB |

Run the smoke test first and read `peakMemoryGb` and `minutes` in its `training_record.json`; they replace these estimates.

## ONNX export and the WebGPU caveat (written, not run)

`export_onnx.py` follows Google's conversion notebook for this model: a builder script (`build_gemma.py`) run as `--model_name <model> --output <dir> -p <precisions>`, producing `onnx/model.onnx` (fp32), `model_fp16.onnx`, `model_q4.onnx` and `model_q4f16.onnx`. The builder is third-party code; the script does not download it, and asks for its path. Whether the builder accepts a local directory as `--model_name` is unverified (the notebook passes a Hub repo id); the script says what to do if it does not.

Gemma 3 270M is reported to give garbage output on the WebGPU backend with half-precision arithmetic (fp16; reports differ on q4f16), tracked as microsoft/onnxruntime issue 26732. The issue page could not be opened from this machine when this was written, so the details here are second-hand. Consistent with it, Google's browser example loads `q4` on WebGPU and the community ONNX card loads `fp32`. The export therefore defaults to `q4` and refuses fp16 / q4f16 unless `--allow-half-precision` is given. Test in the target browsers before choosing.

The Transformers.js documentation recommends Optimum for conversion in general; that route was not checked for Gemma 3.

## Sources

Read on 2026-11-29:

- Google, full fine-tuning guide for Gemma with Hugging Face Transformers. The page now redirects to https://gemma.ai/tuning/full-finetune/ and covers a newer model; the Gemma 3 270M version is in the repository history: https://github.com/google/generative-ai-docs/blob/a9eff8c576/site/en/gemma/docs/core/huggingface_text_full_finetune.ipynb
- Google Developers Blog, "Own your AI: fine-tune Gemma 3 270M for on-device": https://developers.googleblog.com/en/own-your-ai-fine-tune-gemma-3-270m-for-on-device/
- Google gemma-cookbook, QLoRA fine-tune and ONNX conversion notebooks for Gemma 3 270M, and the browser example: https://github.com/google-gemini/gemma-cookbook/tree/main/Demos/Emoji-Gemma-on-Web
- Model cards: https://huggingface.co/google/gemma-3-270m-it and https://huggingface.co/google/gemma-3-270m (gated; usage terms at https://ai.google.dev/gemma/terms)
- Community ONNX build and its Transformers.js snippet: https://huggingface.co/onnx-community/gemma-3-270m-it-ONNX
- Transformers.js: https://huggingface.co/docs/transformers.js/custom_usage and https://huggingface.co/docs/transformers.js/guides/dtypes
- Hugging Face CLI (`hf auth login`): https://huggingface.co/docs/huggingface_hub/en/guides/cli
- WebGPU half-precision report: https://github.com/microsoft/onnxruntime/issues/26732 (not opened; see above)

## Housekeeping

`.venv*/`, `work/`, `data/*.jsonl`, `runs/`, `model/` and `onnx-out/` are git-ignored. `data/*.jsonl` is rebuilt by `build_dataset.py` from the same seed. `vocab.json`, `prompt_header.txt`, `DATASET_CARD.md` and everything in `data_hard/` are kept: the hard set is written by hand and cannot be rebuilt.

## Fine-tune result (2026-11-30)

One full fine-tune of `google/gemma-3-270m-it` with the defaults in `train.py` (68.7 minutes, peak memory
4.0 GB, final validation loss 0.017, model directory 1.0 GB). Scored with `evaluate.py --model model/`.

| Set | Fine-tuned Gemma 270M | Trained reader (baseline) | Keyword reader |
|---|---|---|---|
| 72 held-out | 61/72 | 72/72 | 72/72 |
| 600 synthetic validation | 540/600 | 583/600 | 348/600 |
| 188 hard hand-written | 98/188 | 95/188 | 66/188 |

Median time per instruction on this laptop: about 0.6 s for the fine-tuned model.

Decision: not wired into the app. It is level with the baseline on the hard set (a 3-case difference on 188
is not a measured gain), worse on the other two sets, and about 5,000 times larger than the 218 KB baseline.
The first attempt stopped at step 10 when the memory guard read 20.6 GB; `train.py` now releases the MPS
cache after every batch.

## In the browser

`export_browser.py` converts the fine-tuned model for Transformers.js (4-bit weights, 224 MB) and
writes it to `web/public/models/helios-reader`. The web app loads it in the tab from the
chat box ("In this browser") and from `/reader-check`; after the one download, instructions are
read on the device and nothing is sent to a server.

    uv venv .venv-export --python 3.11
    uv pip install --python .venv-export/bin/python "torch>=2.6" transformers==4.56.1 onnx onnx_ir onnxruntime onnxruntime-genai numpy sentencepiece
    .venv-export/bin/python export_browser.py
    .venv-export/bin/python score_onnx.py work/onnx-int4-full --set test

Measured on this export (3 Dec 2026), same scoring rule as `evaluate.py`:

| Set | Original (PyTorch, float32) | Browser export (4-bit) |
|---|---|---|
| 72 held-out instructions | 61 | 60 |
| 188 harder hand-written instructions | 98 | 97 |

The figures for the export come from ONNX Runtime in Python on the exported graph. In Chrome on
an Apple M-series laptop the same file read six sample instructions correctly on WebGPU in about
0.3 s each, and on WebAssembly (no graphics chip, one thread) in 4 to 12 s each. The full sets
have not been scored inside a browser.
