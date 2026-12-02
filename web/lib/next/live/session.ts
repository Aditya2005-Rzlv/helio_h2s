// Talk to the city: the browser side of a live two-way voice session with Gemini Live.
//
// Written against the official documentation as read on 2026-11-29 (the pages moved from
// ai.google.dev to aistudio.google.com; the old URLs redirect):
//   - Overview, audio formats (input 16-bit PCM 16 kHz, output 16-bit PCM 24 kHz, little-endian):
//       https://aistudio.google.com/docs/live-api
//   - Raw WebSocket protocol (endpoints, setup, realtimeInput, serverContent, toolCall/toolResponse):
//       https://aistudio.google.com/docs/live-api/get-started-websocket
//       https://aistudio.google.com/api-reference/live
//       https://aistudio.google.com/api-reference/live/bidi-generate-content
//   - Ephemeral tokens (POST /v1beta/auth_tokens, the BidiGenerateContentConstrained endpoint,
//     `access_token` query parameter, `bidiGenerateContentSetup` and `fieldMask`):
//       https://aistudio.google.com/docs/live-api/ephemeral-tokens
//       https://aistudio.google.com/api-reference/live#ephemeral-auth-tokens
//   - Model comparison, transcription, interruptions, limits, supported languages:
//       https://aistudio.google.com/docs/live-api/capabilities
//   - Function calling, BLOCKING and NON_BLOCKING behaviour:
//       https://aistudio.google.com/docs/live-api/tools
//   - Connection lifetime (about 10 minutes), GoAway, session resumption, context compression:
//       https://aistudio.google.com/docs/live-api/session-management
//   - Model: gemini-3.8-live  https://aistudio.google.com/docs/models/gemini-3.8-live
//   - Request shape of the token call, cross-checked with the official JS SDK source
//     (googleapis/js-genai, src/tokens.ts and src/converters/_tokens_converters.ts), because the
//     guide's REST example and the API reference name the setup field differently.
//
// No Google SDK is used: the app does not depend on @google/genai, so this file speaks the
// documented JSON-over-WebSocket protocol directly.
//
// Shape of a session:
//   1. The page asks our server for a single-use token (app/api/next/live/token). The token
//      carries the model, the system instruction and the tools; the API key never reaches here.
//   2. A WebSocket is opened with the token. The first message is `setup`; the server answers
//      `setupComplete`.
//   3. Microphone audio is streamed as `realtimeInput.audio`; typed text as `realtimeInput.text`.
//      The server detects speech, answers with audio parts and transcripts of both sides, and
//      may ask for a function call, which is answered through the injected `onToolCall`.
//   4. The server ends each connection after about 10 minutes (it sends `goAway` first). The
//      session then gets a new token and reconnects, passing the resumption handle so the
//      conversation continues.

import { audioFrame, decodeAudioPart, meterLevel, rms } from "./audio";
import { micErrorMessage, type LiveAudio } from "./browserAudio";
import { SpeechGuard, type SpokenTurnCheck } from "./guard";
import type { LangCode } from "@/lib/next/lang";

export const LIVE_WS_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

// ---- Events ------------------------------------------------------------------------------------

/** idle: not connected. connecting: token or socket in progress. listening: connected, waiting for the planner. speaking: the model is answering. */
export type LiveState = "idle" | "connecting" | "listening" | "speaking" | "error";

export interface TranscriptEvent {
  /** Stable for one utterance: later events with the same id replace the text. */
  id: string;
  role: "user" | "model";
  text: string;
  final: boolean;
  /** The planner cut the model off before it finished. */
  interrupted?: boolean;
  /** Typed rather than spoken. */
  typed?: boolean;
}

export interface ToolCallEvent {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "done" | "failed" | "cancelled";
  result?: unknown;
}

export type LiveErrorCode = "unsupported" | "token" | "socket" | "setup" | "mic" | "tool" | "idle";

export interface LiveErrorEvent {
  code: LiveErrorCode;
  /** Plain sentence for the user. */
  message: string;
  /** True when the session has ended because of it. */
  fatal: boolean;
  /** HTTP status of the token route, when that is where it failed. */
  status?: number;
}

export interface LiveEvents {
  state: LiveState;
  transcript: TranscriptEvent;
  toolCall: ToolCallEvent;
  error: LiveErrorEvent;
  /** Microphone level for a meter, 0 to 1. */
  level: number;
  /** Result of the number check on one finished model turn. */
  guard: SpokenTurnCheck;
}

// ---- Options -----------------------------------------------------------------------------------

export interface LiveToken {
  token: string;
  model: string;
  /** ISO time after which the server rejects messages sent with this token. */
  expiresAt?: string;
}

/** Thrown by `fetchToken` so the session can report the route's own message and status. */
export class LiveTokenError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "LiveTokenError";
  }
}

export interface SocketLike {
  readyState: number;
  binaryType?: string;
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface LiveSessionOptions {
  /** Get a fresh single-use token from the server. `resumeHandle` continues an earlier connection. */
  fetchToken: (resumeHandle: string | null) => Promise<LiveToken>;
  /** Run one function call and return its result (any JSON value). Rejections are reported to the model as a failed action. */
  onToolCall: (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown;
  lang: LangCode;
  /** Audio device. Omit for a session with no sound and no microphone (typed text in, transcript out). */
  audio?: LiveAudio | null;
  /** Start the microphone on connect. Default true when `audio` is given. */
  mic?: boolean;
  /** Stop the session after this long with nothing said by either side, so a forgotten tab does not keep a microphone and a paid connection open. Default 5 minutes; 0 disables. */
  idleMs?: number;
  /** Stop playback as soon as the planner's voice is heard, without waiting for the server's signal. Default true. */
  localBargeIn?: boolean;
  createSocket?: (url: string) => SocketLike;
  /** The guard to record figures in. One is created when omitted. */
  guard?: SpeechGuard;
}

const SETUP_TIMEOUT_MS = 12_000;
const TOOL_TIMEOUT_MS = 20_000;
const MAX_RECONNECTS = 3;
/** Microphone level above which the planner is taken to be speaking over the model. */
const BARGE_IN_RMS = 0.06;
const BARGE_IN_CHUNKS = 3;
/** After a local barge-in, incoming audio is dropped this long while the server's own interruption signal is awaited. */
const BARGE_IN_HOLD_MS = 700;
const OPEN = 1;

type Listener<K extends keyof LiveEvents> = (payload: LiveEvents[K]) => void;

/** "12s" / "12.5s" (protobuf Duration as JSON) → milliseconds. */
export function durationMs(d: unknown): number | null {
  if (typeof d === "string") {
    const m = d.match(/^(-?\d+(?:\.\d+)?)s$/);
    return m ? Math.round(parseFloat(m[1]) * 1000) : null;
  }
  if (d && typeof d === "object") {
    const s = Number((d as any).seconds ?? 0), n = Number((d as any).nanos ?? 0);
    return Number.isFinite(s) && Number.isFinite(n) ? Math.round(s * 1000 + n / 1e6) : null;
  }
  return null;
}

/** A WebSocket frame as text. The service sends JSON in binary frames to browsers. */
function frameText(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data as ArrayBufferView);
  return null;
}

export class LiveSession {
  readonly guard: SpeechGuard;
  private listeners: { [K in keyof LiveEvents]?: Set<Listener<K>> } = {};
  private _state: LiveState = "idle";
  private ws: SocketLike | null = null;
  /** Increments on every connect and on stop; stale callbacks compare against it and quit. */
  private generation = 0;
  private ready = false;
  private active = false;
  private handle: string | null = null;
  private model = "";
  private reconnects = 0;
  private connectedAt = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private userEntry: TranscriptEvent | null = null;
  private modelEntry: TranscriptEvent | null = null;
  private generating = false;
  private cancelled = new Set<string>();
  private pendingText: string[] = [];
  private loudChunks = 0;
  private dropAudioUntil = 0;
  private micWanted = false;

  constructor(private readonly opts: LiveSessionOptions) {
    this.guard = opts.guard ?? new SpeechGuard();
    if (opts.audio) opts.audio.onIdle = () => this.refreshState();
  }

  // ---- public API ------------------------------------------------------------------------------

  get state(): LiveState {
    return this._state;
  }
  get micActive(): boolean {
    return !!this.opts.audio?.micActive;
  }
  /** True between start() and stop(), including while reconnecting. */
  get running(): boolean {
    return this.active;
  }

  on<K extends keyof LiveEvents>(type: K, fn: Listener<K>): () => void {
    const set = (this.listeners[type] ??= new Set() as any) as Set<Listener<K>>;
    set.add(fn);
    return () => set.delete(fn);
  }

  /**
   * Open the session. Call from a click or key press: browsers only let audio start, and only
   * show the microphone prompt reliably, in response to a user gesture.
   */
  async start(): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.reconnects = 0;
    this.micWanted = !!this.opts.audio && this.opts.mic !== false;
    this.setState("connecting");
    const audio = this.opts.audio;
    // Unlock audio and ask for the microphone first, while the gesture is still current.
    const mic = audio
      ? audio
          .unlock()
          .then(() => (this.micWanted ? audio.startMic((chunk) => this.onMicChunk(chunk)) : undefined))
          .catch((e) => {
            this.micWanted = false;
            this.emit("error", { code: "mic", message: micErrorMessage(e), fatal: false });
          })
      : Promise.resolve();
    await Promise.all([mic, this.connect(null)]);
  }

  /** Close everything. Safe to call at any time and more than once. */
  stop(): void {
    const was = this.active;
    this.active = false;
    this.generation++;
    this.ready = false;
    this.clearTimers();
    this.closeSocket(1000);
    this.opts.audio?.stopMic();
    this.opts.audio?.flush();
    this.finishTurn(false);
    this.pendingText = [];
    this.generating = false;
    if (was || this._state !== "error") this.setState("idle");
    this.emit("level", 0);
  }

  /** stop(), and release the audio device and every listener. The session cannot be used afterwards. */
  dispose(): void {
    this.stop();
    this.opts.audio?.close();
    this.listeners = {};
  }

  /** Send typed text into the conversation. It is queued if the connection is still opening. */
  sendText(text: string): boolean {
    const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
    if (!t || !this.active) return false;
    this.finishUserEntry();
    const entry: TranscriptEvent = { id: this.nextId("u"), role: "user", text: t, final: true, typed: true };
    this.guard.addUserText(t, this.opts.lang);
    this.emit("transcript", entry);
    // Typing over the model is an interruption too: stop what is playing.
    this.opts.audio?.flush();
    this.touch();
    if (this.ready) this.send({ realtimeInput: { text: t } });
    else this.pendingText.push(t);
    return true;
  }

  /** Turn the microphone on or off inside a running session. */
  async setMic(on: boolean): Promise<boolean> {
    const audio = this.opts.audio;
    if (!audio || !this.active) return false;
    if (!on) {
      this.micWanted = false;
      audio.stopMic();
      // Tells the server no more audio is coming, so it can close the current utterance.
      if (this.ready) this.send({ realtimeInput: { audioStreamEnd: true } });
      this.emit("level", 0);
      return true;
    }
    try {
      await audio.startMic((chunk) => this.onMicChunk(chunk));
      this.micWanted = true;
      return true;
    } catch (e) {
      this.emit("error", { code: "mic", message: micErrorMessage(e), fatal: false });
      return false;
    }
  }

  // ---- connection ------------------------------------------------------------------------------

  private async connect(handle: string | null): Promise<void> {
    const gen = ++this.generation;
    this.ready = false;
    this.clearTimers();
    this.closeSocket(1000);
    // Anything half-said on the previous connection is closed off before the new one starts.
    if (this.modelEntry || this.userEntry) this.finishTurn(false);
    this.opts.audio?.flush();
    this.setState("connecting");

    let token: LiveToken;
    try {
      token = await this.opts.fetchToken(handle);
    } catch (e) {
      if (gen !== this.generation) return;
      const status = e instanceof LiveTokenError ? e.status : undefined;
      // Worth another attempt: the server could not be reached, or Google answered with an error.
      // Not worth one: voice is not configured (501, 503), the address is rate limited (429), or
      // the request was refused (4xx). A second attempt drops the resumption handle in case
      // the handle is what was refused.
      const retryable = status === undefined || (status >= 500 && status !== 501 && status !== 503);
      if (retryable && this.retry(this.reconnects >= 1 ? null : handle)) return;
      return this.fail({ code: "token", message: e instanceof Error && e.message ? e.message : "A voice session could not be started.", fatal: true, status });
    }
    if (gen !== this.generation) return;
    this.model = token.model;

    let ws: SocketLike;
    try {
      const url = `${LIVE_WS_URL}?access_token=${encodeURIComponent(token.token)}`;
      ws = this.opts.createSocket ? this.opts.createSocket(url) : (new WebSocket(url) as unknown as SocketLike);
    } catch {
      return this.fail({ code: "socket", message: "A live connection could not be opened from this browser.", fatal: true });
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let setupDone = false;

    const setupTimer = this.timer(() => {
      if (gen !== this.generation || setupDone) return;
      this.closeSocket(1000);
      if (!this.retry(null)) this.fail({ code: "setup", message: "The voice service did not answer in time.", fatal: true });
    }, SETUP_TIMEOUT_MS);

    ws.onopen = () => {
      if (gen !== this.generation) return;
      // The token already fixes the whole setup; the model name is repeated because a setup
      // message is required as the first frame.
      this.send({ setup: { model: token.model.startsWith("models/") ? token.model : `models/${token.model}` } });
    };

    ws.onmessage = (ev: any) => {
      if (gen !== this.generation) return;
      const text = frameText(ev?.data);
      if (text === null) {
        // A Blob (when binaryType was not honoured). Order is kept by chaining on the read.
        if (ev?.data && typeof ev.data.text === "function") void ev.data.text().then((t: string) => gen === this.generation && this.onFrame(t, gen, () => { setupDone = true; this.clearTimer(setupTimer); }));
        return;
      }
      this.onFrame(text, gen, () => {
        setupDone = true;
        this.clearTimer(setupTimer);
      });
    };

    ws.onerror = () => {
      // The close event that follows carries the detail; nothing to do here.
    };

    ws.onclose = (ev: any) => {
      if (gen !== this.generation) return;
      this.clearTimer(setupTimer);
      this.ready = false;
      this.ws = null;
      if (!this.active) return;
      const reason = String(ev?.reason ?? "").slice(0, 200);
      const code = Number(ev?.code) || 0;
      if (!setupDone) {
        // Refused before the session began. With a resumption handle, try once more without it:
        // an expired handle should cost the conversation's memory, not the whole session.
        if (this.retry(null)) return;
        return this.fail({ code: "setup", message: `The voice service closed the connection before the session began${reason ? `: ${reason}` : code ? ` (code ${code})` : ""}.`, fatal: true });
      }
      // An established connection ended (the server does this about every 10 minutes). Resume it.
      if (!this.retry(this.handle)) this.fail({ code: "socket", message: `The live connection was lost${reason ? `: ${reason}` : ""}.`, fatal: true });
    };

    // Reconnect shortly before the token stops being accepted, in case no GoAway came first.
    const expires = token.expiresAt ? new Date(token.expiresAt).getTime() : NaN;
    if (Number.isFinite(expires)) {
      const inMs = expires - Date.now() - 20_000;
      if (inMs > 0) this.timer(() => gen === this.generation && this.active && void this.connect(this.handle), inMs);
    }
  }

  /** Schedule another connection attempt. Returns false when the attempts are used up. */
  private retry(handle: string | null): boolean {
    if (!this.active) return true;
    // A connection that held for a while earns a fresh set of attempts.
    if (this.connectedAt && Date.now() - this.connectedAt > 30_000) this.reconnects = 0;
    this.connectedAt = 0;
    if (this.reconnects >= MAX_RECONNECTS) return false;
    const delay = [200, 1000, 2500][this.reconnects++] ?? 2500;
    this.ready = false;
    this.setState("connecting");
    const gen = this.generation;
    this.timer(() => gen === this.generation && this.active && void this.connect(handle), delay);
    return true;
  }

  private fail(error: LiveErrorEvent): void {
    this.active = false;
    this.generation++;
    this.ready = false;
    this.clearTimers();
    this.closeSocket(1000);
    this.opts.audio?.stopMic();
    this.opts.audio?.flush();
    this.finishTurn(false);
    this.setState("error");
    this.emit("level", 0);
    this.emit("error", error);
  }

  private closeSocket(code: number): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try {
      ws.close(code);
    } catch {}
  }

  private send(message: unknown): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return false;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  // ---- server messages -------------------------------------------------------------------------

  private onFrame(text: string, gen: number, onSetup: () => void): void {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.setupComplete) {
      onSetup();
      this.ready = true;
      this.connectedAt = Date.now();
      this.refreshState();
      this.touch();
      for (const t of this.pendingText.splice(0)) this.send({ realtimeInput: { text: t } });
    }

    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable && typeof u.newHandle === "string" && u.newHandle) this.handle = u.newHandle;
    }

    if (msg.goAway) {
      // The server is about to end this connection. Move to a new one before it does.
      const left = durationMs(msg.goAway.timeLeft) ?? 0;
      const wait = Math.max(0, Math.min(left - 1500, 4000));
      this.timer(() => gen === this.generation && this.active && void this.connect(this.handle), this.generating ? wait : 0);
    }

    if (msg.toolCallCancellation && Array.isArray(msg.toolCallCancellation.ids)) {
      for (const id of msg.toolCallCancellation.ids) this.cancelled.add(String(id));
    }

    if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) void this.runToolCalls(msg.toolCall.functionCalls, gen);

    if (msg.serverContent) this.onServerContent(msg.serverContent);
  }

  private onServerContent(sc: any): void {
    // One message can carry several things at once (audio, a transcript, a flag): read them all.
    const userText = sc.inputTranscription?.text;
    if (typeof userText === "string" && userText) {
      if (!this.userEntry) this.userEntry = { id: this.nextId("u"), role: "user", text: "", final: false };
      this.userEntry.text += userText;
      this.emit("transcript", { ...this.userEntry, text: this.userEntry.text.trim() });
      this.touch();
    }

    const parts: any[] = Array.isArray(sc.modelTurn?.parts) ? sc.modelTurn.parts : [];
    for (const p of parts) {
      const data = p?.inlineData?.data;
      if (typeof data !== "string" || !data) continue;
      if (!/^audio\//.test(String(p.inlineData.mimeType ?? "audio/pcm"))) continue;
      this.generating = true;
      if (this.opts.audio && Date.now() >= this.dropAudioUntil) this.opts.audio.play(decodeAudioPart(data));
    }

    const modelText = sc.outputTranscription?.text;
    if (typeof modelText === "string" && modelText) {
      this.generating = true;
      if (!this.modelEntry) this.modelEntry = { id: this.nextId("m"), role: "model", text: "", final: false };
      this.modelEntry.text += modelText;
      this.emit("transcript", { ...this.modelEntry, text: this.modelEntry.text.trim() });
      this.touch();
    }
    if (parts.length || modelText) this.refreshState();

    if (sc.interrupted) {
      // The planner spoke over the model: stop the sound now and drop what was queued.
      this.opts.audio?.flush();
      this.dropAudioUntil = 0;
      this.finishTurn(true);
    }
    if (sc.turnComplete) this.finishTurn(false);
  }

  /** Close the open transcript entries and run the number check on what the model said. */
  private finishTurn(interrupted: boolean): void {
    this.generating = false;
    this.dropAudioUntil = 0;
    this.finishUserEntry();
    const m = this.modelEntry;
    this.modelEntry = null;
    if (m) {
      const text = m.text.trim();
      if (text) {
        this.emit("transcript", { ...m, text, final: true, ...(interrupted ? { interrupted: true } : {}) });
        // Detect and flag: this runs after the words were spoken. See guard.ts.
        this.emit("guard", this.guard.checkTurn(text, this.opts.lang));
      }
    }
    this.refreshState();
  }

  private finishUserEntry(): void {
    const u = this.userEntry;
    this.userEntry = null;
    if (!u) return;
    const text = u.text.trim();
    if (!text) return;
    this.guard.addUserText(text, this.opts.lang);
    this.emit("transcript", { ...u, text, final: true });
  }

  // ---- tools -----------------------------------------------------------------------------------

  private async runToolCalls(calls: any[], gen: number): Promise<void> {
    // The planner's request is complete once the model acts on it.
    this.finishUserEntry();
    const responses: { id?: string; name: string; response: { result: unknown } }[] = [];
    // One at a time, in order: plan edits build on each other.
    for (const fc of calls) {
      const name = String(fc?.name ?? "");
      const args: Record<string, unknown> = fc?.args && typeof fc.args === "object" && !Array.isArray(fc.args) ? fc.args : {};
      const id = typeof fc?.id === "string" && fc.id ? fc.id : this.nextId("call");
      this.emit("toolCall", { id, name, args, status: "running" });
      let result: unknown;
      let failed = false;
      try {
        result = await withTimeout(Promise.resolve(this.opts.onToolCall(name, args)), TOOL_TIMEOUT_MS);
        if (result === undefined) result = { ok: true };
      } catch (e) {
        failed = true;
        result = { ok: false, message: `The action could not be completed (${e instanceof Error ? e.message : "error"}). Nothing was changed.` };
      }
      if (gen !== this.generation) return; // the connection this call belonged to is gone
      if (this.cancelled.delete(id)) {
        this.emit("toolCall", { id, name, args, status: "cancelled" });
        continue;
      }
      // Every figure the model receives is recorded, so the spoken turn can be checked against it.
      this.guard.addToolResult(result);
      responses.push({ ...(typeof fc?.id === "string" ? { id: fc.id } : {}), name, response: { result } });
      this.emit("toolCall", { id, name, args, status: failed || (result as any)?.ok === false ? "failed" : "done", result });
    }
    if (responses.length && gen === this.generation) this.send({ toolResponse: { functionResponses: responses } });
    this.touch();
  }

  // ---- microphone ------------------------------------------------------------------------------

  private onMicChunk(chunk: Float32Array): void {
    if (!this.active || !chunk.length) return;
    const level = rms(chunk);
    this.emit("level", meterLevel(level));
    if (!this.ready) return;
    this.send({ realtimeInput: { audio: audioFrame(chunk) } });

    // Local barge-in. The server decides what counts as an interruption and says so with
    // `interrupted`; that takes a round trip. A clearly loud microphone while the model is
    // playing stops the sound at once, and incoming audio is held back briefly while the
    // server's verdict arrives. If the server does not agree, playback simply resumes.
    if (this.opts.localBargeIn === false || !this.opts.audio?.playing) {
      this.loudChunks = 0;
      return;
    }
    this.loudChunks = level > BARGE_IN_RMS ? this.loudChunks + 1 : 0;
    if (this.loudChunks >= BARGE_IN_CHUNKS) {
      this.loudChunks = 0;
      this.dropAudioUntil = Date.now() + BARGE_IN_HOLD_MS;
      this.opts.audio.flush();
    }
  }

  // ---- state and timers ------------------------------------------------------------------------

  private refreshState(): void {
    if (!this.active || !this.ready) return;
    this.setState(this.generating || this.opts.audio?.playing ? "speaking" : "listening");
  }

  private setState(next: LiveState): void {
    if (this._state === next) return;
    this._state = next;
    this.emit("state", next);
  }

  /** Something was said: restart the idle clock. */
  private touch(): void {
    const ms = this.opts.idleMs ?? 5 * 60_000;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!ms || !this.active) return;
    this.idleTimer = setTimeout(() => {
      if (!this.active) return;
      this.stop();
      this.emit("error", { code: "idle", message: `The voice session was closed after ${Math.round(ms / 60_000)} minutes of silence. Press the microphone to start again.`, fatal: false });
    }, ms);
  }

  private timer(fn: () => unknown, ms: number): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }
  private clearTimer(t: ReturnType<typeof setTimeout>): void {
    clearTimeout(t);
    this.timers.delete(t);
  }
  private clearTimers(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private nextId(prefix: string): string {
    return `${prefix}${++this.seq}`;
  }

  private emit<K extends keyof LiveEvents>(type: K, payload: LiveEvents[K]): void {
    const set = this.listeners[type] as Set<Listener<K>> | undefined;
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch {
        // A listener that throws must not break the audio path.
      }
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no answer in time")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * The default `fetchToken`: asks this app's token route. `body` is called on every (re)connect so
 * the instruction is rebuilt from the plan as it is at that moment.
 */
export function tokenFetcher(body: () => Record<string, unknown>, url = "/api/next/live/token"): (resumeHandle: string | null) => Promise<LiveToken> {
  return async (resumeHandle) => {
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ ...body(), ...(resumeHandle ? { resumeHandle } : {}) }) });
    } catch {
      throw new LiveTokenError("The server could not be reached to start a voice session.");
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || typeof json?.token !== "string" || !json.token) {
      throw new LiveTokenError(typeof json?.error === "string" && json.error ? json.error : `A voice session could not be started (HTTP ${res.status}).`, res.status);
    }
    return { token: json.token, model: String(json.model ?? ""), expiresAt: typeof json.expiresAt === "string" ? json.expiresAt : undefined };
  };
}
