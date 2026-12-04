// Camera, photo library and position. Each function asks for its permission at the moment the
// person uses the feature, and says in words when the permission was not given.

import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import * as Location from "expo-location";
import { compressStep, fitsUpload, fitWithin, base64Bytes } from "@/lib/image";
import { base64ToBytes } from "@/lib/base64";
import { deleteFile } from "./files";

export interface Position {
  lat: number;
  lng: number;
  accuracyM: number | null;
  at: string;
}

const POSITION_TIMEOUT_MS = 25_000;

/** Reads the phone's position once. Nothing is tracked afterwards. */
export async function readPosition(): Promise<Position> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error("Location permission was not given. Allow it in the phone's settings to attach your position.");
  if (!(await Location.hasServicesEnabledAsync())) throw new Error("Location is switched off on this phone. Switch it on and try again.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The phone could not find your position within 25 seconds. Move to open sky and try again.")), POSITION_TIMEOUT_MS);
  });
  let fix: Location.LocationObject;
  try {
    fix = await Promise.race([Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), tooSlow]);
  } finally {
    clearTimeout(timer);
  }
  return { lat: fix.coords.latitude, lng: fix.coords.longitude, accuracyM: fix.coords.accuracy, at: new Date(fix.timestamp).toISOString() };
}

export interface PickedPhoto {
  uri: string;
  width: number;
  height: number;
  /** When the camera took it. Null for a photo chosen from the library. */
  capturedAt: string | null;
}

/** Opens the camera or the photo library. Returns null when the person backs out. */
export async function pickPhoto(source: "camera" | "library"): Promise<PickedPhoto | null> {
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error("Camera permission was not given. Allow it in the phone's settings to take a photo.");
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.9, exif: false, allowsEditing: false };
  const result = source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets.length) return null;
  const a = result.assets[0];
  return { uri: a.uri, width: a.width, height: a.height, capturedAt: source === "camera" ? new Date().toISOString() : null };
}

export interface PreparedPhoto {
  uri: string;
  base64: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * Downscales a photo to at most 1280 px and re-encodes it as JPEG until it is under the upload
 * limit. The re-encoded copy carries no EXIF block, so no position is hidden inside the file.
 */
export async function preparePhoto(photo: PickedPhoto, maxBytes?: number): Promise<PreparedPhoto> {
  for (let attempt = 0; ; attempt++) {
    const step = compressStep(attempt);
    if (!step) throw new Error("The photo could not be made small enough to send. Try another photo.");
    const size = fitWithin(photo, step.maxSide);
    const out = await manipulateAsync(photo.uri, [{ resize: size }], { compress: step.quality, format: SaveFormat.JPEG, base64: true });
    if (out.base64 && fitsUpload(out.base64, maxBytes)) return { uri: out.uri, base64: out.base64, width: out.width, height: out.height, bytes: base64Bytes(out.base64) };
    deleteFile(out.uri);
  }
}

/** Long side of a paid-check photo. The site needs a short side of at least 720 px. */
const CHECK_PHOTO_SIDE = 1920;
const CHECK_PHOTO_MAX_BYTES = 5_500_000;

export interface CheckPhoto {
  uri: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

/**
 * Re-encodes a photo from the in-app camera for a paid site check: JPEG, at most 1920 px on the
 * long side, under the site's 6 MB limit. Re-encoding drops any metadata block, as the site's own
 * in-page camera does, so the "from the in-app camera" check can pass.
 */
export async function prepareCheckPhoto(shot: { uri: string; width: number; height: number }): Promise<CheckPhoto> {
  for (const quality of [0.85, 0.7, 0.55]) {
    const size = fitWithin({ width: shot.width, height: shot.height }, CHECK_PHOTO_SIDE);
    const out = await manipulateAsync(shot.uri, [{ resize: size }], { compress: quality, format: SaveFormat.JPEG, base64: true });
    const bytes = out.base64 && fitsUpload(out.base64, CHECK_PHOTO_MAX_BYTES) ? base64ToBytes(out.base64) : null;
    if (bytes) return { uri: out.uri, bytes, width: out.width, height: out.height };
    deleteFile(out.uri);
  }
  throw new Error("The photo is too large to send. Take it again.");
}
