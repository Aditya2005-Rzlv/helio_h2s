import { base64ToBytes, bytesToBase64 } from "../src/lib/base64";
import { COMPRESS_LADDER, MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, base64Bytes, compressStep, fitWithin, fitsUpload } from "../src/lib/image";

describe("photo sizing", () => {
  it("leaves a small photo alone", () => {
    expect(fitWithin({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 });
    expect(fitWithin({ width: 1280, height: 1280 })).toEqual({ width: 1280, height: 1280 });
  });
  it("scales the longest side to 1280 and keeps the shape", () => {
    expect(fitWithin({ width: 4032, height: 3024 })).toEqual({ width: 1280, height: 960 });
    expect(fitWithin({ width: 3024, height: 4032 })).toEqual({ width: 960, height: 1280 });
    expect(fitWithin({ width: 4000, height: 1000 }, 800)).toEqual({ width: 800, height: 200 });
  });
  it("never returns a zero side for an extreme shape", () => {
    expect(fitWithin({ width: 20000, height: 3 })).toEqual({ width: MAX_PHOTO_SIDE, height: 1 });
    expect(fitWithin({ width: 0, height: 0 })).toEqual({ width: 1, height: 1 });
  });
  it("counts the bytes a base64 string holds", () => {
    expect(base64Bytes("")).toBe(0);
    expect(base64Bytes("TQ==")).toBe(1);
    expect(base64Bytes("TWE=")).toBe(2);
    expect(base64Bytes("TWFu")).toBe(3);
    expect(base64Bytes("data:image/jpeg;base64,TWFu\nTWFu")).toBe(6);
  });
  it("accepts a photo at the limit and refuses one over it", () => {
    const atLimit = "A".repeat((MAX_PHOTO_BYTES / 3) * 4);
    expect(fitsUpload(atLimit)).toBe(true);
    expect(fitsUpload(atLimit + "AAAA")).toBe(false);
  });
  it("steps down in quality and size, never up, and then gives up", () => {
    for (let i = 1; i < COMPRESS_LADDER.length; i++) {
      expect(COMPRESS_LADDER[i].maxSide).toBeLessThanOrEqual(COMPRESS_LADDER[i - 1].maxSide);
      expect(COMPRESS_LADDER[i].quality).toBeLessThanOrEqual(COMPRESS_LADDER[i - 1].quality);
    }
    expect(compressStep(0)?.maxSide).toBe(MAX_PHOTO_SIDE);
    expect(compressStep(COMPRESS_LADDER.length)).toBeNull();
  });
});

describe("base64", () => {
  it("encodes with the right padding", () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe("");
    expect(bytesToBase64(new Uint8Array([77]))).toBe("TQ==");
    expect(bytesToBase64(new Uint8Array([77, 97]))).toBe("TWE=");
    expect(bytesToBase64(new Uint8Array([77, 97, 110]))).toBe("TWFu");
  });
  it("round-trips every byte value", () => {
    const all = new Uint8Array(256).map((_, i) => i);
    for (const n of [254, 255, 256]) expect(Array.from(base64ToBytes(bytesToBase64(all.subarray(0, n))) ?? [])).toEqual(Array.from(all.subarray(0, n)));
  });
  it("decodes a data URL and unpadded text", () => {
    expect(Array.from(base64ToBytes("data:audio/wav;base64,TWFu") ?? [])).toEqual([77, 97, 110]);
    expect(Array.from(base64ToBytes("TQ") ?? [])).toEqual([77]);
  });
  it("returns null for text that is not base64", () => {
    expect(base64ToBytes("TWF$")).toBeNull();
    expect(base64ToBytes("A")).toBeNull();
  });
});
