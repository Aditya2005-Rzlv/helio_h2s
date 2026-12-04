// Files the app writes: photos and voice notes waiting in the outbox, and short-lived audio clips.
// Everything lives inside the app's own folders and is deleted as soon as it has been used.

import { Directory, File, Paths } from "expo-file-system";

/** Some modules report a bare path; the file classes need a file:// address. */
const asFileUri = (uri: string): string => (uri.startsWith("/") ? `file://${uri}` : uri);

function outboxDir(): Directory {
  const dir = new Directory(Paths.document, "outbox");
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** Copies a file into the outbox so it survives until the report is sent. Returns the copy's address. */
export function keepInOutbox(sourceUri: string, name: string): string {
  const dest = new File(outboxDir(), name);
  if (dest.exists) dest.delete();
  new File(asFileUri(sourceUri)).copySync(dest);
  return dest.uri;
}

export function deleteFile(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const f = new File(asFileUri(uri));
    if (f.exists) f.delete();
  } catch {
    // Already gone, or not ours to delete.
  }
}

export const fileExists = (uri: string): boolean => {
  try {
    return new File(asFileUri(uri)).exists;
  } catch {
    return false;
  }
};

export const fileBase64 = (uri: string): Promise<string> => new File(asFileUri(uri)).base64();

/** Writes bytes to a new file in the cache folder and returns its address. */
export function writeCacheFile(name: string, bytes: Uint8Array): string {
  const f = new File(Paths.cache, name);
  if (f.exists) f.delete();
  f.create();
  f.writeSync(bytes);
  return f.uri;
}

/** Deletes every file still in the outbox folder. */
export function emptyOutbox(): void {
  try {
    const dir = new Directory(Paths.document, "outbox");
    if (dir.exists) dir.delete();
  } catch {
    // Nothing was there.
  }
}
