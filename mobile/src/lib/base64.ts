// Base64 to bytes and back, without relying on atob/btoa or Buffer being present on the device.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : ALPHABET[c & 63];
  }
  return out;
}

/** Decodes base64 (with or without a data: prefix). Returns null when the text is not base64. */
export function base64ToBytes(b64: string): Uint8Array | null {
  const s = b64.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "").replace(/=+$/, "");
  if (s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const v = [s[i], s[i + 1], s[i + 2], s[i + 3]].map((ch) => (ch === undefined ? -1 : LOOKUP.get(ch)));
    if (v[0] === undefined || v[1] === undefined || v[2] === undefined || v[3] === undefined || v[0] < 0 || v[1] < 0) return null;
    out[o++] = (v[0] << 2) | (v[1] >> 4);
    if (v[2] >= 0) out[o++] = ((v[1] & 15) << 4) | (v[2] >> 2);
    if (v[2] >= 0 && v[3] >= 0) out[o++] = ((v[2] & 3) << 6) | v[3];
  }
  return out.subarray(0, o);
}
