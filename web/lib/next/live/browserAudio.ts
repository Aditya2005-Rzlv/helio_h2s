// Browser audio for the live voice session: microphone capture through an AudioWorklet and
// gapless playback of the model's audio. Everything here needs a real browser (AudioContext,
// getUserMedia), so it sits behind the small LiveAudio interface that session.ts talks to; the
// arithmetic (resampling, PCM conversion) lives in audio.ts where it is unit-tested.

import { LIVE_INPUT_RATE, LIVE_OUTPUT_RATE, StreamResampler } from "./audio";

/** What the session needs from an audio device. */
export interface LiveAudio {
  /** Create and resume the audio context. Must be called from a user gesture. */
  unlock(): Promise<void>;
  /** Start the microphone. `onChunk` receives mono float samples at 16 kHz. Rejects when the microphone cannot be used. */
  startMic(onChunk: (samples: Float32Array) => void): Promise<void>;
  stopMic(): void;
  readonly micActive: boolean;
  /** Queue model audio (mono float samples at 24 kHz) for playback. */
  play(samples: Float32Array): void;
  /** Stop playback now and drop everything queued. */
  flush(): void;
  readonly playing: boolean;
  /** Called when the last queued audio has finished playing or was flushed. */
  onIdle: (() => void) | null;
  close(): void;
}

export const WORKLET_URL = "/next/live/pcm-worklet.js";

/**
 * Lead time before the first chunk of an utterance plays. Chunks arrive in bursts over the
 * network; starting a little late lets the next ones arrive before the queue runs dry, so
 * speech does not stutter. The same lead is applied again after an underrun.
 */
export const JITTER_BUFFER_S = 0.15;

export interface LiveSupport {
  ok: boolean;
  webSocket: boolean;
  audio: boolean;
  mic: boolean;
  /** Plain reason when something is missing. */
  reason: string | null;
}

/** What this browser can do. The microphone also needs a secure page (https or localhost). */
export function liveSupport(): LiveSupport {
  if (typeof window === "undefined") return { ok: false, webSocket: false, audio: false, mic: false, reason: "Live voice runs in the browser." };
  const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext;
  const webSocket = typeof WebSocket !== "undefined";
  const audio = !!AC;
  const worklet = audio && typeof AudioWorkletNode !== "undefined";
  const mic = worklet && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext !== false;
  const reason = !webSocket
    ? "This browser cannot open a live connection."
    : !audio
      ? "This browser cannot play live audio."
      : !mic
        ? window.isSecureContext === false
          ? "The microphone only works on a secure page (https). You can still type."
          : "This browser cannot capture the microphone. You can still type."
        : null;
  return { ok: webSocket && audio, webSocket, audio, mic, reason };
}

/** Plain words for a getUserMedia failure. */
export function micErrorMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "The microphone is blocked for this page. Allow it in the browser's site settings, or type your question instead.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found on this device. You can type your question instead.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is in use by another app or could not be started. You can type your question instead.";
  return "The microphone could not be started. You can type your question instead.";
}

export class BrowserAudio implements LiveAudio {
  onIdle: (() => void) | null = null;
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micNode: AudioWorkletNode | null = null;
  private micSink: GainNode | null = null;
  private workletLoaded = false;
  private sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;

  constructor(private readonly workletUrl = WORKLET_URL) {}

  async unlock(): Promise<void> {
    if (!this.ctx) {
      const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext;
      if (!AC) throw new Error("This browser cannot play live audio.");
      const ctx: AudioContext = new AC({ latencyHint: "interactive" });
      this.ctx = ctx;
      this.out = ctx.createGain();
      this.out.connect(ctx.destination);
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  get micActive(): boolean {
    return !!this.micNode;
  }

  async startMic(onChunk: (samples: Float32Array) => void): Promise<void> {
    if (this.micNode) return;
    await this.unlock();
    const ctx = this.ctx!;
    // Echo cancellation matters: without it the model hears itself through the speakers and
    // the server treats its own voice as the user interrupting.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    try {
      if (!this.workletLoaded) {
        await ctx.audioWorklet.addModule(this.workletUrl);
        this.workletLoaded = true;
      }
      const resampler = new StreamResampler(ctx.sampleRate, LIVE_INPUT_RATE);
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "pcm-capture", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = (e: MessageEvent) => {
        if (e.data instanceof Float32Array) onChunk(resampler.process(e.data));
      };
      // The worklet writes nothing to its output; the silent path to the destination only keeps
      // the node in the rendered graph on every browser.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(node);
      node.connect(sink);
      sink.connect(ctx.destination);
      this.stream = stream;
      this.micSource = source;
      this.micNode = node;
      this.micSink = sink;
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }

  stopMic(): void {
    try {
      this.micNode?.port.postMessage("stop");
    } catch {}
    if (this.micNode) this.micNode.port.onmessage = null;
    this.micSource?.disconnect();
    this.micNode?.disconnect();
    this.micSink?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.micSource = null;
    this.micNode = null;
    this.micSink = null;
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  play(samples: Float32Array): void {
    const ctx = this.ctx;
    if (!ctx || !this.out || !samples.length) return;
    // The buffer keeps the model's 24 kHz rate; the context resamples it to the device rate.
    const buffer = ctx.createBuffer(1, samples.length, LIVE_OUTPUT_RATE);
    buffer.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.out);
    const now = ctx.currentTime;
    if (this.nextTime < now + 0.01) this.nextTime = now + JITTER_BUFFER_S;
    src.start(this.nextTime);
    this.nextTime += buffer.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      src.disconnect();
      if (!this.sources.size) this.onIdle?.();
    };
  }

  flush(): void {
    const had = this.sources.size > 0;
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {}
      src.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
    if (had) this.onIdle?.();
  }

  close(): void {
    this.stopMic();
    this.flush();
    const ctx = this.ctx;
    this.ctx = null;
    this.out = null;
    this.workletLoaded = false;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  }
}
