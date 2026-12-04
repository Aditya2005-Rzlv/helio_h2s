// JSON on the phone's key-value store. Reads never throw: a missing or damaged entry is null.

import AsyncStorage from "@react-native-async-storage/async-storage";

const PREFIX = "helios.field.";

export async function loadJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    return raw == null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

export async function saveJson(key: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage is full or unavailable. The value stays in memory for this session.
  }
}

export async function removeKeys(keys: string[]): Promise<void> {
  try {
    await AsyncStorage.multiRemove(keys.map((k) => PREFIX + k));
  } catch {
    // Nothing to do: the entries stay until the app is removed.
  }
}

/** Every key this app has written, without the prefix. */
export async function ownKeys(): Promise<string[]> {
  try {
    return (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length));
  } catch {
    return [];
  }
}
