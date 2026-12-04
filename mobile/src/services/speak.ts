// Reading text aloud. The server's voice is tried first; when it has none (or the phone is
// offline) the phone's own voice reads the text, and the caller is told which one spoke.

import * as Speech from "expo-speech";
import { errorText, type Api } from "@/lib/api";
import { base64ToBytes } from "@/lib/base64";
import { clipForSpeech, langOf, type LangCode } from "@/lib/lang";
import { playFile, stopPlayback } from "./audio";
import { deleteFile, writeCacheFile } from "./files";

export interface Spoken {
  voice: "server" | "phone";
  /** Why the phone's voice was used, when it was. */
  reason?: string;
}

let clipCounter = 0;

export function stopSpeaking(): void {
  stopPlayback();
  Speech.stop().catch(() => {});
}

function speakOnPhone(text: string, lang: LangCode, onEnd?: () => void): void {
  Speech.speak(text, { language: langOf(lang).bcp47, onDone: onEnd, onStopped: onEnd, onError: onEnd });
}

/** Plays audio bytes through a short-lived cache file, deleted when playback ends. */
async function playBytes(bytes: Uint8Array, extension: string, onEnd?: () => void): Promise<void> {
  const uri = writeCacheFile(`clip-${Date.now()}-${++clipCounter}.${extension}`, bytes);
  try {
    await playFile(uri, () => {
      deleteFile(uri);
      onEnd?.();
    });
  } catch (e) {
    deleteFile(uri);
    throw e;
  }
}

/** Reads `text` aloud in `lang`. `onEnd` runs when the reading ends or is stopped. */
export async function speakText(api: Api, text: string, lang: LangCode, onEnd?: () => void): Promise<Spoken> {
  stopSpeaking();
  const clip = clipForSpeech(text);
  // The server's voice takes at most 800 characters; longer text is read whole by the phone.
  if (clip.length < text.replace(/\s+/g, " ").trim().length) {
    speakOnPhone(text, lang, onEnd);
    return { voice: "phone", reason: "The text is longer than the server's voice accepts." };
  }
  try {
    await playBytes(await api.speech(clip, lang), "wav", onEnd);
    return { voice: "server" };
  } catch (e) {
    speakOnPhone(text, lang, onEnd);
    return { voice: "phone", reason: errorText(e) };
  }
}

const EXTENSION_BY_MIME: Record<string, string> = { "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg" };

/** Plays a clip the server sent as base64. Returns false when it could not be played. */
export async function playBase64Clip(base64: string, mimeType: string | null | undefined, onEnd?: () => void): Promise<boolean> {
  const bytes = base64ToBytes(base64);
  if (!bytes || !bytes.length) return false;
  try {
    await playBytes(bytes, EXTENSION_BY_MIME[(mimeType ?? "").toLowerCase().split(";")[0]] ?? "wav", onEnd);
    return true;
  } catch {
    return false;
  }
}
