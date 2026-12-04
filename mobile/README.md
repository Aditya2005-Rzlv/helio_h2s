# HELIOS Field

The phone companion to HELIOS for residents and field officers in Singapore, India and Thailand.
Built with Expo (SDK 58, React Native 0.88, TypeScript, expo-router). One codebase for iPhone and Android.

## What it does

| Tab | What it is for |
| --- | --- |
| **Report** | Report a flood or heat problem: kind, photo (camera or library), typed or spoken note, position with its accuracy. Reports wait on the phone when there is no connection and send by themselves when it returns (Queued / Sending / Sent / Failed, with retry). The server's reading is shown back: what it understood and the exact words it relied on. |
| **Alerts** | Alerts for the chosen place in the chosen language, read aloud on request. Pull down to refresh. The last result is kept for reading offline, with the time it was fetched. For Indian cities it also shows the heat and rain outlook; for places with satellite data it shows those facts. |
| **Verify** | An officer saves a planned change, photographs the site, and the photo, capture time and position go to the server's two-reader "was it built?" check. Shows the result, what was expected, each reader, and the integrity checks. |
| **Ask** | Hold to talk (or type). The question goes to the server and the spoken answer is played, with the answer text and sources. |
| **Settings** | Language, place, role, optional alert area code, server address, optional alerts access key, privacy note, delete everything. |

Languages offered: English, Hindi, Tamil, Thai, Malay, Mandarin. Kannada, Malayalam and Bengali are
not offered because the server's translate route (`web/lib/next/lang.ts`) does not accept them.
Only alert text, answers and speech follow the language; menus are in English.

## Run it on a phone with Expo Go

You need Node 20 or newer on the computer, and the **Expo Go** app on the phone (App Store / Play Store).
The phone and the computer must be on the same Wi-Fi.

```bash
cd heliosv2/mobile
npm install
npx expo start
```

- **iPhone**: open the Camera app, point it at the QR code in the terminal, tap the banner. It opens in Expo Go.
- **Android**: open Expo Go, tap "Scan QR code", scan the QR code in the terminal.

If the phone cannot reach the computer (guest Wi-Fi, firewall), use a tunnel instead:

```bash
npx expo start --tunnel
```

Expo Go must support SDK 58. If it says the project's SDK is not supported, update Expo Go.

## Point it at a local server

By default the app talks to `http://localhost:3000`. Set your own site address in the app settings or in `app.json` (`extra.apiBase`).

1. On the computer, in `heliosv2/web`, start the web app so that other devices can reach it:
   `npx next dev -H 0.0.0.0 -p 3000`
2. Find the computer's Wi-Fi address (macOS: `ipconfig getifaddr en0`), for example `192.168.1.20`.
3. In the app: Settings → Server → type `http://192.168.1.20:3000` → **Save and test**.

To change the default for everyone, edit `expo.extra.apiBase` in `app.json`.

Plain `http://` addresses are expected to work in Expo Go (not tested here). A store build blocks them by default on both platforms;
use an `https://` address there.

## Build store binaries later (EAS)

Nothing below was run for this project; it is the standard path. It needs an Expo account, and
Apple Developer / Google Play accounts for the stores.

```bash
npm install -g eas-cli
eas login
eas build:configure          # links the project and writes extra.eas.projectId into app.json
eas build --platform android --profile preview      # an .apk to install directly
eas build --platform android --profile production   # an .aab for Google Play
eas build --platform ios --profile production       # an .ipa for App Store Connect
eas submit --platform ios      # or: --platform android
```

`app.json` already sets the bundle identifier and Android package (`app.helios.field`) and the
permission texts for camera, microphone, location and photo library. `eas.json` has `development`,
`preview` and `production` profiles. Replace the icons in `assets/` before a store release.

## Server routes used

| Route | Used for | Status |
| --- | --- | --- |
| `GET /api/next/alerts?area=&role=` | Official alerts | exists |
| `POST /api/next/translate` `{text, lang}` | Text with no stored translation | exists |
| `POST /api/next/tts` `{text, lang}` → `audio/wav` | Reading aloud (falls back to the phone's voice) | exists |
| `GET /api/next/india-warning?city=&scenario=forecast` | Heat and rain outlook, Indian cities | exists |
| `GET /api/earth?place=` | Satellite facts | exists in the code; answered 404 on the deployed server when checked |
| `POST /api/next/built-check` JSON with `dual: true`, `capture` | Site check | exists |
| `POST /api/next/reports`, `GET /api/next/reports?bbox=&kind=&sinceHours=` | Reports | **not on the server yet**; coded to the agreed contract |
| `POST /api/next/voice` | Ask | **not on the server yet**; coded to the agreed contract |

A 404 from any route is shown as "Not available on this server yet." A queued report that gets a
404 stays in the outbox and is retried with growing waits (8 tries), then waits for "Try again now".

### Choices and deviations

- **Ask uses `/api/next/voice`, not live voice.** `/api/next/live/token` hands out a token for a
  Gemini Live WebSocket that streams raw microphone audio both ways. Expo Go has no way to stream
  raw PCM from the microphone, so the app records a clip, posts it, and plays the reply.
  `/api/next/chat` (plan editing through tool calls) and `/api/next/ask-building` (needs a building's
  geometry) do not answer general questions, so they are not used.
- **Site check is sent as JSON** (`imageBase64`), not multipart, with `dual: true` always.
- **Planned changes are typed in on the phone.** No server route lists a plan's changes, so the
  officer saves the change (kind, name, year, cost, optional site position) and the app builds the
  `modifier` the route reads, with empty `effects` and the server's own `kind`.
- **Photos carry no EXIF.** They are re-encoded on the phone (max 1280 px, JPEG, under 1.5 MB), so
  the server's EXIF integrity check will report that EXIF is not available. Capture time and
  position are sent in `capture`, as the device reported them.
- **Voice recordings are AAC in an MP4 container** (`.m4a`, mono, 16 kHz), sent as `audio/mp4`.
  Whether the server's transcription accepts that type is not confirmed.
- **Alert areas**: Singapore uses area `sg`. Indian districts use `in-<LGD code>`, which the app
  cannot know from a city name, so an officer types the code in Settings. Thailand has no alert
  area on the server; Hat Yai shows satellite facts only.
- **Residents see only alerts in state `sent` addressed to residents.** Officers see every alert
  for the area with its state. The alerts route itself returns drafts to any caller.
- **The outlook text is written on the phone** from the server's figures (worst grid square of the
  city, or the square at the person's position) and then translated by the translate route.
- If the server sets `ALERTS_ADMIN_KEY`, the alerts route answers 401. The key can be typed in
  Settings; it is kept in the phone's secure storage and sent only as the `x-helios-alerts-key` header.

## Privacy

- No analytics, no advertising, no device identifiers. `clientId` is a random UUID made on first start.
- Position is read once, only on Send report, Take a photo and check, Attach my position, or
  "Use the place nearest to me". For "nearest to me" the position never leaves the phone.
- Report photos and voice notes live in the app's own folder only until the report is sent, then
  are deleted. Site-check photos and voice questions are deleted when the server answers.
- Sent reports are kept (last 20) without their position. Nothing personal is put in a URL.
- The same note is in the app: Settings → Read the privacy note.

## Code layout

```
src/app/            screens (expo-router): (tabs)/index = Report, alerts, verify, ask; settings; privacy
src/lib/            pure logic, no React or native modules, all unit-tested
  api.ts            the one typed API client: timeouts, error mapping, response validation
  validate.ts       hand-written runtime validators       schemas.ts   server response shapes
  queue.ts          report outbox reducer                 backoff.ts   retry timing
  image.ts          photo sizing maths                    base64.ts    bytes <-> base64
  lang.ts           languages and speech clipping         alerts.ts    alert filtering, order, text choice
  warning.ts        early-warning grid -> a few lines     places.ts    places, nearest place, area codes
  verify.ts         planned changes and the check request format.ts    small text helpers
src/services/       native side: storage, files, camera/position, audio, speech, settings, outbox runner
src/ui/             theme (light and dark, high contrast), shared components, accessibility hooks
__tests__/          jest tests for src/lib
```

## Checks

```bash
npx tsc --noEmit
npx jest
npx expo-doctor
npx expo export --platform ios --output-dir dist-ios
npx expo export --platform android --output-dir dist-android
```

### What was verified

- `npx tsc --noEmit`: no errors.
- `npx jest`: 5 suites, 79 tests, all passing (validators, response shapes, API client with a fake
  fetch, outbox reducer, backoff, photo sizing, base64, languages, alert selection, warning summary,
  places, planned-change form, text helpers).
- `npx expo-doctor`: 20/20 checks passed.
- `npx expo export` built a Hermes bundle for iOS and for Android without errors.

### What was NOT verified

- **Nothing was run on a phone, a simulator or an emulator.** The computer this was written on has
  no Xcode and no Android SDK. No screen has been seen running.
- Camera, photo library, microphone recording, audio playback, speech, position, secure storage,
  file copies and deletes, network-state changes and the permission prompts are untested on a device.
- No request was sent from the app to any server. `/api/next/reports` and `/api/next/voice` did not
  exist when this was written, so those two were only tested against the contract with a fake fetch.
- The shapes of the existing routes were read from the route files and their libraries, not from live answers.
- Screen-reader behaviour, large-text layout, dark mode and small-screen layout were written to the
  rules (labels, roles, 48 pt targets, no fixed text heights) but not checked on a device.
- No EAS build was made.

## Look and site link

The app uses the HELIOS site's look (`src/ui/theme.ts`, `src/ui/components.tsx`): ink backgrounds, hairline panels, Geist and Geist Mono, one teal accent. Every tab opens with the same HELIOS header.

It talks to the site over the site's own HTTP routes. The address defaults to the live site; set `EXPO_PUBLIC_API_BASE` at start time, or change it in Settings.

| Tab | Site route | |
|---|---|---|
| Vote | `GET` and `POST /api/next/consult/<id>` | Opens a plan shared from the site, shows live tallies (refreshed every 15 s), casts a vote. A vote here shows on the site's `/consult/<id>` page and the other way round. |
| Alerts | `GET /api/next/alerts`, `/api/next/india-warning`, `/api/earth` | Alerts, the alert channel and subscriber count, outlook, satellite facts. |
| Report | `POST`/`GET /api/next/reports` | Flood and heat reports. |
| Verify | `POST /api/next/built-check` | Two-reader photo check. |
| Ask | `POST /api/next/voice`, `/api/next/tts`, `/api/next/translate` | Voice questions. |

### In a browser

The site sends no CORS headers, so a browser page on another port cannot call it directly (phones are not affected). Start the pass-through, then the web build:

```bash
node scripts/web-proxy.mjs
EXPO_PUBLIC_API_BASE=http://localhost:8787 npx expo start --web
```

Screens at phone size are in `screenshots/` (375 × 812 pt at 3×, plus `-full` tall versions).

### Paid job (builder's side of a paid site check)

Verify tab → **Open a paid job**, or the link `heliosfield://check/<id>` (the same path as the site's `/check/<id>`). Paste or scan the check link, and the job card shows what to photograph, the pay and how the first half stands. **Start camera** opens the site's 2-minute capture window (`POST /api/next/pay/tasks/<id> {action:"session"}`). The photo is taken in the app, re-encoded as JPEG with no metadata, and sent as multipart to `/api/next/pay/tasks/<id>/photo` with `source=camera` and the position read at the shutter. The PayPal email is asked for only when the payee was not fixed at ordering. The screen then re-reads the check every 5 s until it is paid. The `job-*-mock` screenshots come from a local mock of the check route, not the live site.
