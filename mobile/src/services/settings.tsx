// What the person chose in Settings, kept on the phone, plus the API client built from it.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import { fetch as expoFetch } from "expo/fetch";
import { getLocales } from "expo-localization";
import * as SecureStore from "expo-secure-store";
import { createApi, normaliseBaseUrl, type Api, type FetchLike } from "@/lib/api";
import { isLangCode, pickLang, type LangCode } from "@/lib/lang";
import { DEFAULT_PLACE_ID, placeById } from "@/lib/places";
import type { AlertRole } from "@/lib/schemas";
import { loadJson, saveJson } from "./storage";

export const FALLBACK_API_BASE = "http://localhost:3000";

/**
 * The site address: EXPO_PUBLIC_API_BASE when set at build or start time, else app config
 * (extra.apiBase), else the deployed HELIOS site. It can be changed later in Settings.
 */
export function configuredApiBase(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_BASE;
  if (typeof fromEnv === "string" && normaliseBaseUrl(fromEnv)) return normaliseBaseUrl(fromEnv)!;
  const extra = Constants.expoConfig?.extra as { apiBase?: unknown } | undefined;
  return (typeof extra?.apiBase === "string" && normaliseBaseUrl(extra.apiBase)) || FALLBACK_API_BASE;
}

const VOTER_KEY_NAME = "helios.field.voter";

export interface Settings {
  apiBase: string;
  lang: LangCode;
  placeId: string;
  role: AlertRole;
  /** Optional alert area code typed by the person, e.g. a district code an officer was given. */
  areaCode: string;
  /** Random, made on first start. Lets the server limit repeated reports; it identifies no device. */
  clientId: string;
}

interface SettingsContextValue {
  settings: Settings;
  ready: boolean;
  alertsKey: string;
  update: (change: Partial<Settings>) => void;
  setAlertsKey: (key: string) => Promise<void>;
  api: Api;
}

const STORE_KEY = "settings";
const ALERTS_KEY_NAME = "helios.field.alertsKey";

function defaults(): Settings {
  let lang: LangCode = "en";
  try {
    lang = pickLang(getLocales().flatMap((l) => [l.languageTag, l.languageCode]));
  } catch {
    // The phone did not report its languages; English is used.
  }
  return { apiBase: configuredApiBase(), lang, placeId: DEFAULT_PLACE_ID, role: "resident", areaCode: "", clientId: "" };
}

const Ctx = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings>(defaults);
  const [alertsKey, setKey] = useState("");
  const [ready, setReady] = useState(false);
  const voter = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const saved = await loadJson<Partial<Settings>>(STORE_KEY);
      const base = defaults();
      const next: Settings = {
        apiBase: (typeof saved?.apiBase === "string" && normaliseBaseUrl(saved.apiBase)) || base.apiBase,
        lang: isLangCode(saved?.lang) ? saved.lang : base.lang,
        placeId: placeById(saved?.placeId).id,
        role: saved?.role === "officer" ? "officer" : "resident",
        areaCode: typeof saved?.areaCode === "string" ? saved.areaCode : "",
        clientId: typeof saved?.clientId === "string" && saved.clientId ? saved.clientId : Crypto.randomUUID(),
      };
      const key = await SecureStore.getItemAsync(ALERTS_KEY_NAME).catch(() => null);
      voter.current = Platform.OS === "web" ? null : await SecureStore.getItemAsync(VOTER_KEY_NAME).catch(() => null);
      if (!alive) return;
      setSettings(next);
      setKey(key ?? "");
      setReady(true);
      await saveJson(STORE_KEY, next);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const update = useCallback((change: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...change };
      void saveJson(STORE_KEY, next);
      return next;
    });
  }, []);

  const setAlertsKey = useCallback(async (key: string) => {
    const k = key.trim();
    setKey(k);
    if (k) await SecureStore.setItemAsync(ALERTS_KEY_NAME, k).catch(() => {});
    else await SecureStore.deleteItemAsync(ALERTS_KEY_NAME).catch(() => {});
  }, []);

  const api = useMemo(
    () =>
      createApi({
        baseUrl: settings.apiBase,
        // In a browser the page's own fetch keeps the site's cookie; on a phone Expo's fetch is used.
        fetchImpl: (Platform.OS === "web" ? globalThis.fetch.bind(globalThis) : expoFetch) as unknown as FetchLike,
        alertsKey: alertsKey || null,
        voterCookie:
          Platform.OS === "web"
            ? undefined
            : {
                get: () => voter.current,
                set: (v) => {
                  voter.current = v;
                  SecureStore.setItemAsync(VOTER_KEY_NAME, v).catch(() => {});
                },
              },
      }),
    [settings.apiBase, alertsKey]
  );

  const value = useMemo(() => ({ settings, ready, alertsKey, update, setAlertsKey, api }), [settings, ready, alertsKey, update, setAlertsKey, api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings(): SettingsContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSettings must be used inside SettingsProvider");
  return v;
}
