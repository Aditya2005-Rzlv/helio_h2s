// Microphone capture for the live voice session (lib/next/live/session.ts).
//
// Runs on the audio thread. It only collects the first input channel into fixed-size blocks and
// posts them to the page; resampling to 16 kHz and the 16-bit conversion happen on the main
// thread in lib/next/live/audio.ts, where they are unit-tested.

const BLOCK = 2048; // about 43 ms at 48 kHz

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
    this.running = true;
    this.port.onmessage = (e) => {
      if (e.data === "stop") this.running = false;
    };
  }

  process(inputs) {
    if (!this.running) return false;
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    let offset = 0;
    while (offset < channel.length) {
      const n = Math.min(BLOCK - this.filled, channel.length - offset);
      this.block.set(channel.subarray(offset, offset + n), this.filled);
      this.filled += n;
      offset += n;
      if (this.filled === BLOCK) {
        const out = this.block;
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
