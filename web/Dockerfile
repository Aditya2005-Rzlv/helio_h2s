# HELIOS web — Cloud Run image (Next.js standalone).
#   gcloud run deploy helios-web --source web --region asia-southeast1
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
# Answers saved under data/replay are served for an identical request and labelled as recorded; any other request runs live.
ENV HELIOS_REPLAY=replay
# ffmpeg converts spoken alerts to the voice-note format Telegram plays (lib/next/alerts/voice.ts).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# API routes read JSON from data/ at runtime via process.cwd()
COPY --from=build /app/data ./data
EXPOSE 8080
CMD ["node", "server.js"]
