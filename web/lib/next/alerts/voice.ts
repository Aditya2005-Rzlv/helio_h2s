// HELIOS alerts: turn the speech route's WAV into a Telegram voice note. SERVER ONLY (it starts a process).
//
// The speech route (app/api/next/tts) returns audio/wav: 24 kHz, mono, 16-bit PCM. Telegram shows a
// file as a playable voice message only when it is "an .OGG file encoded with OPUS, or in .MP3
// format, or in .M4A format" (https://core.telegram.org/bots/api#sendvoice), and sendAudio takes
// MP3 or M4A only, so a WAV cannot be sent as either. The clip is therefore converted to OGG/Opus
// with ffmpeg when ffmpeg is on PATH (or FFMPEG_PATH names it). No audio library is bundled with
// the app. Without ffmpeg there is no conversion: the text still goes out and the result records
// that no voice note was sent.

import { spawn } from "child_process";
import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";

const ffmpegPath = () => process.env.FFMPEG_PATH || "ffmpeg";
const cacheDir = () => path.join(process.env.ALERTS_DATA_DIR || path.join(process.cwd(), ".data", "alerts"), "voice");

export const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
export const isOggOpus = (b: Uint8Array): boolean => b.length > 40 && Buffer.from(b.buffer, b.byteOffset, 4).toString("latin1") === "OggS" && Buffer.from(b.buffer, b.byteOffset, Math.min(b.length, 64)).includes("OpusHead");

/** Seconds of audio in a canonical PCM WAV, from its header. Null when the header is not readable. */
export function wavSeconds(wav: Uint8Array): number | null {
  if (wav.length < 44) return null;
  const b = Buffer.from(wav.buffer, wav.byteOffset, wav.length);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") return null;
  const byteRate = b.readUInt32LE(28);
  return byteRate > 0 ? (b.length - 44) / byteRate : null;
}

function run(args: string[], input: Buffer, timeoutMs: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Buffer | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    let child: ReturnType<typeof spawn>;
    try {
      // Arguments are a fixed list and the audio goes in on stdin: nothing from a person reaches the command line.
      child = spawn(ffmpegPath(), args, { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, timeoutMs);
    child.on("error", () => finish(null));
    child.stdout?.on("data", (c: Buffer) => chunks.push(c));
    child.on("close", (code) => finish(code === 0 ? Buffer.concat(chunks) : null));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

let available: Promise<boolean> | null = null;
/** True when ffmpeg can be started on this server. Checked once per process. */
export function voiceConverterAvailable(): Promise<boolean> {
  return (available ??= run(["-hide_banner", "-version"], Buffer.alloc(0), 5000).then((out) => out !== null));
}

/**
 * WAV → OGG/Opus (mono, 32 kbit/s, speech tuning). Null when ffmpeg is missing or fails.
 * Converted clips are kept under .data/alerts/voice by the hash of the WAV, so a clip is converted once.
 */
export async function wavToOggOpus(wav: Buffer): Promise<Buffer | null> {
  if (wav.length <= 44) return null;
  const file = path.join(cacheDir(), `${sha256(wav)}.ogg`);
  const cached = await fs.readFile(file).catch(() => null);
  if (cached && isOggOpus(cached)) return cached;
  const ogg = await run(["-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", "-vn", "-ac", "1", "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-f", "ogg", "pipe:1"], wav, 30_000);
  if (!ogg || !isOggOpus(ogg)) return null;
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.mkdir(cacheDir(), { recursive: true }).then(() => fs.writeFile(tmp, ogg)).then(() => fs.rename(tmp, file)).catch(() => fs.unlink(tmp).catch(() => {}));
  return ogg;
}
