# Recorded model responses

HELIOS can record a real model response once and replay it for an identical request. This keeps
a feature usable when the upstream model is overloaded or there is no network. A replayed
response is never presented as a live call: it is labelled **Recorded response · <date>** in the UI
and carries `recorded: { at }` in the API JSON.

The code is in `lib/replay.ts`. This directory holds the files: `<feature>/<key>.json`.

## Modes

Set `HELIOS_REPLAY` in the server's environment (for example in `.env.local`) and restart the server.

| Value | What happens |
| --- | --- |
| unset or `off` | Every call goes to the model. Nothing is read or written here. |
| `record` | Every call goes to the model. Each successful response is saved (replacing an earlier file for the same request). |
| `replay` | A saved response is served when one exists for the request. Otherwise the call goes to the model, and nothing is saved. |
| `replay-only` | A saved response is served, or the call fails with HTTP 503 `REPLAY_MISS` without contacting the model. For running with no network. |

`HELIOS_REPLAY_DIR` moves the files somewhere else (the checks use a temporary directory).

## Recording

1. Start the app with `HELIOS_REPLAY=record` and working model credentials.
2. Use each feature exactly as you will later: same area, same plan, same question, same language, same photo.
3. Check what was saved: `npx tsx scripts/replay-record.ts verify`.

## Replaying

Start the app with `HELIOS_REPLAY=replay` (falls back to the model on a miss) or
`HELIOS_REPLAY=replay-only` (never calls the model). Recorded responses return as soon as the
file is read. No delay is added and nothing is streamed.

## What counts as the same request

The file name is the SHA-256 of the model name, the API method and the full request body, written
as JSON with sorted keys. Credentials and headers are not part of it. Everything that can change the
answer is: every character of the prompt, the tools, the generation settings, the image bytes.

**A request that differs by one character is a miss.** In `replay` mode it goes to the model; in
`replay-only` mode it fails. Typing a question differently, changing a slider, adding a change to the
plan or picking another language all produce a different request.

## Which calls are covered

Only calls that name a feature are recorded or replayed, and every one of them shows the label:

- `next.chat`, `next.headline`, `next.built-check`: `recorded` in the route JSON, label next to the output.
- `next.apply`, `next.ask-building`, `next.townhall`, `next.tour`, `next.translate`, `food.briefing`:
  `guard.recorded` in the route JSON, label next to the output and on the entry in the number check log.
- `next.tts`: header `X-Helios-Recorded` on the audio, label next to the Listen button.
- `persona.area`, `persona.site`: `recorded` in the route JSON, label under the residents' replies.

Everything else always calls the model, whatever the mode: streamed text (proposal, memo), image
generation, roof estimates from imagery, site analysis, paid photo checks and outcome contracts,
rule drafting, the India urban explanation and rooftop proposal, and the realtime voice feature.

## What is in a file

Feature, model, method, time recorded, upstream status, how long the original call took, the first
200 characters of the user prompt (so a file can be audited by eye) and the response body. Text and
JSON bodies are stored as text; anything else as base64 with its content type.

Request headers, API keys and tokens are never written. Before a file is saved it is scanned for
the configured credential values and for credential-shaped strings; if any is found the response is
not recorded. `npx tsx scripts/replay-record.ts verify` repeats that scan over every file.

Recorded responses contain model output for the prompts you used, and the prompt summary. Review
them before sharing this directory.

## Maintenance

```
npx tsx scripts/replay-record.ts list
npx tsx scripts/replay-record.ts verify
npx tsx scripts/replay-record.ts prune --feature next.chat
npx tsx scripts/replay-record.ts prune --older-than 30 --dry-run
```
