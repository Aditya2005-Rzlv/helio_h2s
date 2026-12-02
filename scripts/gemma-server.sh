#!/usr/bin/env bash
# Local Gemma 4 (26B-A4B, Google QAT 4-bit) via llama.cpp — OpenAI-compatible API on :8081.
# Loads ~16-18 GB into unified memory while running; Ctrl-C (or kill) frees it.
# Model + server live in ~/models (outside the repo):
#   ~/models/gemma-4-26b/gemma-4-26B_q4_0-it.gguf      (google/gemma-4-26B-A4B-it-qat-q4_0-gguf)
#   ~/models/gemma-4-26b/gemma-4-26B-it-mmproj.gguf    (vision projector — images / scanned pages)
#   ~/models/llama.cpp/llama-b11680/llama-server      (ggml-org/llama.cpp release b11680, macOS arm64)
set -euo pipefail
M="$HOME/models/gemma-4-26b"
exec "$HOME/models/llama.cpp/llama-b11680/llama-server" \
  -m "$M/gemma-4-26B_q4_0-it.gguf" \
  --mmproj "$M/gemma-4-26B-it-mmproj.gguf" \
  --alias gemma-4-26b \
  -ngl 99 -c 16384 --port "${GEMMA_PORT:-8081}" --host 127.0.0.1 --jinja
