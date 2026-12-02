// Audio helpers for the live voice session. Pure: no AudioContext, no DOM, so the whole path
// between the microphone worklet and the WebSocket frame is unit-tested in Node
// (scripts/verify-next-live.ts).
//
// The Live API takes raw 16-bit little-endian mono PCM at 16 kHz and returns the same format at
// 24 kHz (see the documentation links at the top of session.ts).

export const LIVE_INPUT_RATE = 16_000;
export const LIVE_OUTPUT_RATE = 24_000;
export const LIVE_INPUT_MIME = `audio/pcm;rate=${LIVE_INPUT_RATE}`;

/**
 * Streaming sample-rate converter for microphone audio. Chunks can be any length; the position
 * between input samples is carried from one chunk to the next, so the output is continuous.
 *
 * Going down in rate (48 kHz or 44.1 kHz to 16 kHz) each output sample is the average of the input
 * it covers, with fractional weights at the edges. That is a box filter: it removes most of what
 * would alias, which is enough for speech. Going up in rate it interpolates linearly.
 */
export class StreamResampler {
  readonly ratio: number;
  /** Down: input samples still owed to the output sample being built. Up: position of the next output sample. */
  private pos = 0;
  private acc = 0;
  private last = 0;
  private primed = false;

  constructor(readonly fromRate: number, readonly toRate: number) {
    if (!(fromRate > 0) || !(toRate > 0)) throw new Error("sample rates must be positive");
    this.ratio = fromRate / toRate;
    this.pos = this.ratio >= 1 ? this.ratio : 0;
  }

  process(input: Float32Array): Float32Array {
    if (this.ratio === 1) return input.slice();
    return this.ratio > 1 ? this.down(input) : this.up(input);
  }

  private down(input: Float32Array): Float32Array {
    const out = new Float32Array(Math.ceil(input.length / this.ratio) + 1);
    let n = 0;
    for (let i = 0; i < input.length; i++) {
      const s = input[i];
      if (this.pos > 1) {
        this.acc += s;
        this.pos -= 1;
      } else {
        // This input sample straddles two output samples: split it by the share each one covers.
        this.acc += s * this.pos;
        out[n++] = this.acc / this.ratio;
        const rest = 1 - this.pos;
        this.acc = s * rest;
        this.pos = this.ratio - rest;
      }
    }
    return out.subarray(0, n);
  }

  private up(input: Float32Array): Float32Array {
    const out = new Float32Array(Math.ceil((input.length + 1) / this.ratio) + 1);
    let n = 0;
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      if (!this.primed) {
        this.last = cur;
        this.primed = true;
      }
      // `pos` is measured from the previous input sample (0) to this one (1).
      while (this.pos < 1) {
        out[n++] = this.last + (cur - this.last) * this.pos;
        this.pos += this.ratio;
      }
      this.pos -= 1;
      this.last = cur;
    }
    return out.subarray(0, n);
  }

  reset(): void {
    this.pos = this.ratio >= 1 ? this.ratio : 0;
    this.acc = 0;
    this.last = 0;
    this.primed = false;
  }
}

/** Float samples in [-1, 1] to signed 16-bit. Out-of-range input is clipped, NaN becomes silence. */
export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = input[i];
    const c = s !== s ? 0 : s > 1 ? 1 : s < -1 ? -1 : s;
    out[i] = c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
  }
  return out;
}

export function pcm16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i] < 0 ? input[i] / 0x8000 : input[i] / 0x7fff;
  return out;
}

/** Samples as little-endian bytes, whatever the byte order of the machine. */
export function pcm16ToBytes(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true);
  return bytes;
}

/** Little-endian bytes to samples. A trailing odd byte (half a sample) is dropped. */
export function bytesToPcm16(bytes: Uint8Array): Int16Array {
  const n = bytes.length >> 1;
  const out = new Int16Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_REV = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  // The URL-safe alphabet is accepted on input.
  t["-".charCodeAt(0)] = 62;
  t["_".charCodeAt(0)] = 63;
  return t;
})();

/** Standard base64 with padding. Written out so it behaves the same in the browser and in Node. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[v >> 18] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
  }
  if (i + 1 === bytes.length) {
    const v = bytes[i] << 16;
    out += B64[v >> 18] + B64[(v >> 12) & 63] + "==";
  } else if (i + 2 === bytes.length) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[v >> 18] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + "=";
  }
  return out;
}

/** Base64 to bytes. Padding, line breaks and anything outside the alphabet are skipped. */
export function base64ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let n = 0, buf = 0, bits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const v = code < 128 ? B64_REV[code] : -1;
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (buf >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/** One microphone chunk as the `realtimeInput.audio` blob the Live API expects. */
export function audioFrame(samples: Float32Array): { data: string; mimeType: string } {
  return { data: bytesToBase64(pcm16ToBytes(floatToPcm16(samples))), mimeType: LIVE_INPUT_MIME };
}

/** One `inlineData.data` audio part from the server as float samples at LIVE_OUTPUT_RATE. */
export const decodeAudioPart = (base64: string): Float32Array => pcm16ToFloat(bytesToPcm16(base64ToBytes(base64)));

/** Root-mean-square level of a chunk, 0 (silence) to about 1 (full scale). */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/**
 * RMS mapped to a 0–1 meter value on a decibel scale (-60 dB and below reads 0, 0 dB reads 1),
 * so quiet speech still moves the meter.
 */
export function meterLevel(level: number): number {
  if (!(level > 0)) return 0;
  const db = 20 * Math.log10(level);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}
