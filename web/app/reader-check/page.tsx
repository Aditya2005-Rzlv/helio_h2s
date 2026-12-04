"use client";

// Checks the browser copy of the fine-tuned reader on this device: loads it, reads a few
// instructions and shows the calls, the time each took and which device computed them.

import { useEffect, useState } from "react";
import { loadBrowserReader, onBrowserReaderStatus, readInBrowser, type BrowserReaderStatus } from "@/lib/next/browserReader";

const CASES = ["add a bus stop near jurong east mrt", "plant trees along boon lay way", "put ev chargers at the jem car park", "add a heatwave in 2029", "what is the weather today", "undo"];

export default function ReaderCheck() {
  const [status, setStatus] = useState<BrowserReaderStatus>({ state: "idle" });
  const [rows, setRows] = useState<{ text: string; out: string; ms: number }[]>([]);
  const [done, setDone] = useState(false);
  useEffect(() => onBrowserReaderStatus(setStatus), []);

  const run = async (prefer?: "webgpu" | "wasm") => {
    setRows([]);
    setDone(false);
    try {
      await loadBrowserReader(prefer);
      for (const text of CASES) {
        const r = await readInBrowser(text, []);
        setRows((x) => [...x, { text, out: r.valid ? JSON.stringify(r.calls) : "not valid JSON", ms: r.ms }]);
      }
    } catch (e) {
      setRows((x) => [...x, { text: "error", out: e instanceof Error ? e.message : String(e), ms: 0 }]);
    }
    setDone(true);
  };

  return (
    <main className="mx-auto max-w-3xl p-6 text-white">
      <h1 className="text-lg">Reader in this browser</h1>
      <p className="mt-1 text-sm text-white/60">Loads our fine-tuned Gemma in this tab and reads six instructions. Nothing is sent to a server.</p>
      <div className="mt-3 flex gap-2">
        <button type="button" className="v2-btn-primary" onClick={() => run()}>Load and run</button>
        <button type="button" className="v2-btn" onClick={() => run("wasm")}>Run on the processor only</button>
      </div>
      <p id="reader-status" className="mono mt-3 text-xs text-white/70" aria-live="polite">{JSON.stringify(status)}{done ? " · done" : ""}</p>
      <table className="mt-3 w-full text-left text-xs">
        <thead><tr className="text-white/50"><th className="py-1">Instruction</th><th>Calls</th><th>ms</th></tr></thead>
        <tbody>{rows.map((r, i) => (<tr key={i} className="border-t border-white/10 align-top"><td className="py-1 pr-2">{r.text}</td><td className="mono pr-2 break-all">{r.out}</td><td>{r.ms}</td></tr>))}</tbody>
      </table>
    </main>
  );
}
