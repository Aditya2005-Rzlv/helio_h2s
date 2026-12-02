// Gemini text-to-speech: request body, response parsing and the WAV container. Pure (no network),
// so the whole path around the model call is unit-tested with fake responses.
//
// Checked against the official guide on 2026-11-16 (ai.google.dev/gemini-api/docs/speech-generation,
// generateContent tab):
//   - models: gemini-3.8-flash-tts (the guide's example) and gemini-3.8-flash-lite-tts
//   - body: generationConfig.responseModalities ["AUDIO"], speechConfig.voiceConfig.voice "<name>"
//   - audio: candidates[0].content.parts[0].inlineData.data, base64
//   - unary calls to the 3.8 models return a finished WAV (RIFF, 24 kHz, mono, 16-bit); the earlier
//     preview models (gemini-3.1-flash-tts-preview, gemini-2.5-*-preview-tts) returned headerless PCM
//     and took the voice as voiceConfig.prebuiltVoiceConfig.voiceName.
// Both generations are handled: audio that already has a RIFF header is passed through, bare PCM
// gets a header, and the voice field follows the model generation.

export const DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts";
export const DEFAULT_TTS_VOICE = "Kore";
export const TTS_SAMPLE_RATE = 24_000;

export type VoiceSchema = "voice" | "prebuilt";

/** Which voice field a model expects. Preview-generation TTS models used prebuiltVoiceConfig. */
export const voiceSchemaFor = (model: string): VoiceSchema => (/preview|gemini-2\./.test(model) ? "prebuilt" : "voice");

/**
 * Text as it is sent to be spoken: one line, no angle brackets (the TTS models read
 * <tags> as vocal directions, and our text is never meant to carry any).
 */
export function speechText(text: string): string {
  return String(text ?? "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
}

export function ttsRequestBody(text: string, voice = DEFAULT_TTS_VOICE, schema: VoiceSchema = "voice") {
  return {
    contents: [{ role: "user", parts: [{ text: speechText(text) }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: schema === "prebuilt" ? { prebuiltVoiceConfig: { voiceName: voice } } : { voice },
      },
    },
  };
}

/** 44-byte canonical WAV header + the samples. `pcm` is signed 16-bit little-endian. */
export function pcmToWav(pcm: Uint8Array, sampleRate = TTS_SAMPLE_RATE, channels = 1, bitsPerSample = 16): Buffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  // A sample cut in half at the end would make every player complain; drop the stray bytes.
  const dataLen = pcm.length - (pcm.length % blockAlign);
  const out = Buffer.alloc(44 + dataLen);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + dataLen, 4); // file size minus the first 8 bytes
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16); // fmt chunk size (PCM)
  out.writeUInt16LE(1, 20); // format 1 = linear PCM
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28); // byte rate
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(bitsPerSample, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(dataLen, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, dataLen).copy(out, 44);
  return out;
}

export const isWav = (b: Uint8Array): boolean =>
  b.length >= 12 && Buffer.from(b.buffer, b.byteOffset, 12).toString("ascii", 0, 4) === "RIFF" && Buffer.from(b.buffer, b.byteOffset, 12).toString("ascii", 8, 12) === "WAVE";

export type TtsParse = { ok: true; wav: Buffer; wrapped: boolean } | { ok: false; error: string };

/**
 * Turn a generateContent response into WAV bytes. Never invents audio: a response with no
 * audio part, an unknown encoding or an empty clip is an error the caller reports.
 */
export function wavFromTtsResponse(data: unknown): TtsParse {
  const d = data as any;
  const parts: any[] = d?.candidates?.[0]?.content?.parts ?? [];
  const part = parts.find((p) => typeof (p?.inlineData?.data ?? p?.inline_data?.data) === "string");
  if (!part) {
    const why = d?.promptFeedback?.blockReason ?? d?.candidates?.[0]?.finishReason;
    return { ok: false, error: `the voice model returned no audio${why ? ` (${why})` : ""}` };
  }
  const inline = part.inlineData ?? part.inline_data;
  const mime = String(inline.mimeType ?? inline.mime_type ?? "").toLowerCase();
  const bytes = Buffer.from(inline.data, "base64");
  if (isWav(bytes)) {
    if (bytes.length <= 44) return { ok: false, error: "the voice model returned an empty clip" };
    return { ok: true, wav: bytes, wrapped: false };
  }
  // Headerless audio must be linear PCM; anything else (mp3, mulaw…) cannot be given a PCM header.
  if (mime && !/l16|pcm|audio\/wav|audio\/x-wav/.test(mime)) return { ok: false, error: `the voice model returned ${mime}, which this app does not play` };
  if (bytes.length < 2) return { ok: false, error: "the voice model returned an empty clip" };
  const rate = Number(/rate=(\d+)/.exec(mime)?.[1]) || TTS_SAMPLE_RATE;
  return { ok: true, wav: pcmToWav(bytes, rate), wrapped: true };
}

/** What a WAV header says, for tests and sanity checks. */
export function readWavHeader(wav: Uint8Array) {
  const b = Buffer.from(wav.buffer, wav.byteOffset, wav.length);
  return {
    riff: b.toString("ascii", 0, 4),
    riffSize: b.readUInt32LE(4),
    wave: b.toString("ascii", 8, 12),
    fmt: b.toString("ascii", 12, 16),
    fmtSize: b.readUInt32LE(16),
    format: b.readUInt16LE(20),
    channels: b.readUInt16LE(22),
    sampleRate: b.readUInt32LE(24),
    byteRate: b.readUInt32LE(28),
    blockAlign: b.readUInt16LE(32),
    bitsPerSample: b.readUInt16LE(34),
    data: b.toString("ascii", 36, 40),
    dataSize: b.readUInt32LE(40),
  };
}
