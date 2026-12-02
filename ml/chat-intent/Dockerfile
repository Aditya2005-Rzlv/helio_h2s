# The fine-tuned plan-instruction reader as a small CPU service (serve.py).
# Build context: this folder, with the model directory written by train.py.
#   gcloud run deploy helios-reader --source ml/chat-intent --no-allow-unauthenticated
FROM python:3.11-slim
WORKDIR /app
RUN pip install --no-cache-dir torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir transformers==4.56.1 safetensors==0.8.0
COPY serve.py common.py evaluate.py vocab.json ./
COPY model ./model
ENV PORT=8080 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false
CMD ["sh", "-c", "python serve.py --host 0.0.0.0 --port ${PORT} --device cpu"]
