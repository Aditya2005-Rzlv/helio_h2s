// The fine-tuned reader, run inside this browser tab (Transformers.js on ONNX Runtime Web).
// It turns one plan instruction into tool calls, exactly as the server reader does
// (ml/chat-intent/serve.py), but nothing leaves the device: the weights are downloaded once,
// kept in the browser's cache, and every reading after that needs no network.
//
// The model only chooses tools and arguments. Finding the place, validating and refusing stay
// in chat.ts, the same as for every other reader.

import { sanitiseCalls, type ToolCall } from "@/lib/next/chat";

const BASE = "/api/next/reader-model/";
const VENDOR = "/vendor/transformers/";
const RUNTIME = `${VENDOR}transformers.min.js`;
const MAX_NEW_TOKENS = 160;

export type BrowserReaderStatus =
  | { state: "idle" }
  | { state: "loading"; loadedMb: number; totalMb: number }
  | { state: "ready"; device: "webgpu" | "wasm"; loadMs: number }
  | { state: "error"; message: string };

export interface BrowserReading {
  calls: ToolCall[];
  /** False when the output was not a JSON list of calls. */
  valid: boolean;
  ms: number;
  device: "webgpu" | "wasm";
  tokensIn: number;
  tokensOut: number;
}

interface Manifest {
  version: string;
  base: string;
  precision: string;
  dataBytes: number;
  maxTokens: number;
  promptHeader: string;
}

interface Loaded {
  manifest: Manifest;
  tokenizer: any;
  model: any;
  device: "webgpu" | "wasm";
  loadMs: number;
}

let loading: Promise<Loaded> | null = null;
let status: BrowserReaderStatus = { state: "idle" };
const listeners = new Set<(s: BrowserReaderStatus) => void>();

function setStatus(s: BrowserReaderStatus): void {
  status = s;
  listeners.forEach((f) => f(s));
}

export function browserReaderStatus(): BrowserReaderStatus {
  return status;
}

export function onBrowserReaderStatus(f: (s: BrowserReaderStatus) => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** Whether this deployment carries the browser model at all. */
export async function browserReaderAvailable(): Promise<Manifest | null> {
  try {
    const r = await fetch(`${BASE}manifest.json`, { cache: "no-store" });
    return r.ok ? ((await r.json()) as Manifest) : null;
  } catch {
    return null;
  }
}

async function load(prefer?: "webgpu" | "wasm"): Promise<Loaded> {
  const t0 = performance.now();
  const manifest = await browserReaderAvailable();
  if (!manifest) throw new Error("The browser model is not part of this deployment.");
  // The library is served from this site as a ready-made module (scripts/vendor-reader-runtime.mjs
  // copies it into public/), so the bundler leaves it alone and no other site is contacted.
  const tf: any = await import(/* webpackIgnore: true */ RUNTIME);
  tf.env.backends.onnx.wasm.wasmPaths = VENDOR;
  tf.env.allowLocalModels = false;
  tf.env.allowRemoteModels = true;
  tf.env.remoteHost = `${window.location.origin}/`;
  tf.env.remotePathTemplate = `${BASE.slice(1)}v/${manifest.version}/`;

  const totalMb = manifest.dataBytes / 1024 ** 2;
  const seen = new Map<string, number>();
  const progress = (p: any) => {
    if (p?.status !== "progress" || typeof p.file !== "string" || !p.file.endsWith("_data")) return;
    seen.set(p.file, Number(p.loaded) || 0);
    setStatus({ state: "loading", loadedMb: (seen.get(p.file) ?? 0) / 1024 ** 2, totalMb });
  };
  setStatus({ state: "loading", loadedMb: 0, totalMb });

  const tokenizer = await tf.AutoTokenizer.from_pretrained("helios-reader");
  const dtype = manifest.precision === "int8" ? "q8" : "q4";
  const order: ("webgpu" | "wasm")[] = prefer ? [prefer] : "gpu" in navigator ? ["webgpu", "wasm"] : ["wasm"];
  let lastError: unknown = null;
  for (const device of order) {
    try {
      const model = await tf.AutoModelForCausalLM.from_pretrained("helios-reader", { dtype, device, progress_callback: progress });
      const loaded: Loaded = { manifest, tokenizer, model, device, loadMs: Math.round(performance.now() - t0) };
      // One known instruction decides whether this device computes the model correctly; a
      // graphics driver that returns wrong numbers fails here and the next device is tried.
      const probe = await generate(loaded, "add a bus stop near jurong east mrt", []);
      if (!probe.valid || probe.calls[0]?.name !== "add_change") throw new Error(`the model gave an unusable answer on ${device}`);
      setStatus({ state: "ready", device, loadMs: loaded.loadMs });
      return loaded;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The model could not be started in this browser.");
}

/** Download (first time) and start the model. Safe to call more than once. */
export function loadBrowserReader(prefer?: "webgpu" | "wasm"): Promise<Loaded> {
  if (!loading) {
    loading = load(prefer).catch((e) => {
      loading = null;
      setStatus({ state: "error", message: e instanceof Error ? e.message : "The model could not be started." });
      throw e;
    });
  }
  return loading;
}

function parseCalls(text: string): { calls: ToolCall[]; valid: boolean } {
  try {
    const data = JSON.parse(text.trim());
    if (!Array.isArray(data)) return { calls: [], valid: false };
    return { calls: sanitiseCalls(data), valid: true };
  } catch {
    return { calls: [], valid: false };
  }
}

async function generate(m: Loaded, text: string, changes: { label: string; kind: string }[]): Promise<BrowserReading> {
  const plan = changes.map((c) => `${c.label} (${c.kind})`).join("; ") || "empty";
  const prompt = `<bos><start_of_turn>user\n${m.manifest.promptHeader}\nPlan: ${plan}\nInstruction: ${text}<end_of_turn>\n<start_of_turn>model\n`;
  const inputs = await m.tokenizer(prompt, { add_special_tokens: false });
  const tokensIn: number = inputs.input_ids.dims[1];
  if (tokensIn + MAX_NEW_TOKENS > m.manifest.maxTokens) throw new Error("The instruction and plan are too long for the browser model.");
  const t = performance.now();
  const out = await m.model.generate({ ...inputs, max_new_tokens: MAX_NEW_TOKENS, do_sample: false });
  const ms = Math.round(performance.now() - t);
  const all: number[] = Array.from(out.tolist()[0] as (number | bigint)[], Number);
  const fresh = all.slice(tokensIn);
  const decoded: string = m.tokenizer.decode(fresh, { skip_special_tokens: true });
  return { ...parseCalls(decoded), ms, device: m.device, tokensIn, tokensOut: fresh.length };
}

let queue: Promise<unknown> = Promise.resolve();

/** Read one instruction in this tab. Loads the model first if it is not loaded yet. */
export function readInBrowser(text: string, changes: { label: string; kind: string }[]): Promise<BrowserReading> {
  // one generation at a time
  const run = queue.then(async () => generate(await loadBrowserReader(), text.slice(0, 400), changes.slice(0, 40)));
  queue = run.catch(() => undefined);
  return run;
}
