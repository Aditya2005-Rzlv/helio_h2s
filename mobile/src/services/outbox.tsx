// Runs the report outbox: keeps it on the phone, sends what is due when there is a connection,
// and deletes each photo and voice note as soon as its report has been sent or discarded.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Crypto from "expo-crypto";
import * as Network from "expo-network";
import { ApiError, errorText, type Api, type ReportBody } from "@/lib/api";
import { EMPTY_QUEUE, dueItems, filesOf, nextWakeAt, queueReducer, type QueueItem, type QueueState, type ReportDraft } from "@/lib/queue";
import { deleteFile, fileBase64, fileExists } from "./files";
import { useSettings } from "./settings";
import { loadJson, saveJson } from "./storage";

const STORE_KEY = "outbox";

interface OutboxContextValue {
  state: QueueState;
  online: boolean;
  ready: boolean;
  /** Adds a report to the outbox and returns its local id. */
  enqueue: (draft: ReportDraft) => string;
  retry: (localId: string) => void;
  remove: (localId: string) => void;
}

const Ctx = createContext<OutboxContextValue | null>(null);

async function bodyFor(item: QueueItem, clientId: string): Promise<ReportBody> {
  const d = item.draft!;
  const body: ReportBody = { kind: d.kind, lat: d.lat, lng: d.lng, capturedAt: d.capturedAt, clientId };
  if (d.text) body.text = d.text;
  if (d.lang) body.lang = d.lang;
  if (d.accuracyM != null) body.accuracyM = d.accuracyM;
  if (d.photoUri) {
    if (!fileExists(d.photoUri)) throw new ApiError("rejected", "The photo for this report is no longer on the phone. Delete the report and make it again.");
    body.photoBase64 = await fileBase64(d.photoUri);
  }
  if (d.audioUri) {
    if (!fileExists(d.audioUri)) throw new ApiError("rejected", "The voice note for this report is no longer on the phone. Delete the report and make it again.");
    body.audioBase64 = await fileBase64(d.audioUri);
    body.audioMimeType = d.audioMimeType;
  }
  return body;
}

export function OutboxProvider({ children }: { children: React.ReactNode }) {
  const { api, settings, ready: settingsReady } = useSettings();
  const [state, dispatch] = useReducer(queueReducer, EMPTY_QUEUE);
  const [ready, setReady] = useState(false);
  const [tick, setTick] = useState(0);
  const network = Network.useNetworkState();
  // Unknown counts as online: the attempt itself will say if the server cannot be reached.
  const online = network.isConnected !== false && network.isInternetReachable !== false;

  const apiRef = useRef<Api>(api);
  apiRef.current = api;
  const clientIdRef = useRef(settings.clientId);
  clientIdRef.current = settings.clientId;
  const stateRef = useRef(state);
  stateRef.current = state;
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    loadJson<QueueItem[]>(STORE_KEY).then((items) => {
      if (!alive) return;
      if (Array.isArray(items)) dispatch({ type: "hydrate", items });
      setReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (ready) void saveJson(STORE_KEY, state.items);
  }, [ready, state]);

  // Send everything that is due, one report at a time.
  useEffect(() => {
    if (!ready || !settingsReady || busy.current) return;
    const due = dueItems(state, Date.now(), online);
    if (!due.length) return;
    busy.current = true;
    (async () => {
      for (const item of due) {
        // Skip a report the person deleted while an earlier one was being sent.
        if (!stateRef.current.items.some((it) => it.localId === item.localId)) continue;
        dispatch({ type: "start", localId: item.localId });
        try {
          const result = await apiRef.current.sendReport(await bodyFor(item, clientIdRef.current));
          filesOf(item).forEach(deleteFile);
          dispatch({ type: "succeed", localId: item.localId, result, now: Date.now() });
        } catch (e) {
          dispatch({ type: "fail", localId: item.localId, error: errorText(e), retryable: e instanceof ApiError ? e.retryable : true, now: Date.now(), backoff: { random: Math.random } });
        }
      }
    })().finally(() => {
      busy.current = false;
      setTick((t) => t + 1);
    });
  }, [ready, settingsReady, state, online, tick]);

  // Wake up when the next retry is due, and when the app comes back to the front.
  useEffect(() => {
    const at = nextWakeAt(state);
    if (at == null) return;
    const timer = setTimeout(() => setTick((t) => t + 1), Math.max(250, at - Date.now()));
    return () => clearTimeout(timer);
  }, [state, tick]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") setTick((t) => t + 1);
    });
    return () => sub.remove();
  }, []);

  const enqueue = useCallback((draft: ReportDraft) => {
    const localId = Crypto.randomUUID();
    dispatch({ type: "enqueue", localId, draft, now: Date.now() });
    return localId;
  }, []);

  const retry = useCallback((localId: string) => dispatch({ type: "retry", localId, now: Date.now() }), []);

  const remove = useCallback((localId: string) => {
    const item = stateRef.current.items.find((it) => it.localId === localId);
    if (item) filesOf(item).forEach(deleteFile);
    dispatch({ type: "remove", localId });
  }, []);

  const value = useMemo(() => ({ state, online, ready, enqueue, retry, remove }), [state, online, ready, enqueue, retry, remove]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useOutbox(): OutboxContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useOutbox must be used inside OutboxProvider");
  return v;
}
