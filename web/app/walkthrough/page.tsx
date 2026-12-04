"use client";

// Start of the guided run: lists the people and what each does, and starts at any of them.

import { useRouter } from "next/navigation";
import { hrefOf, readSaved, WALK_KEY, WALK_STEPS } from "@/lib/next/walkthrough";

export default function WalkthroughPage() {
  const router = useRouter();
  const start = (index: number) => {
    const step = WALK_STEPS[index];
    try {
      window.sessionStorage.setItem(WALK_KEY, JSON.stringify({ on: true, index }));
    } catch {
      // the first page still opens; the bar needs storage to follow
    }
    router.push(hrefOf(step, readSaved(window.localStorage)).href);
  };
  return (
    <main className="min-h-screen bg-bg text-white px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-3xl font-semibold">The guide, step by step</h1>
        <p className="mt-2 text-white/65">Every step of the guide, in order. Start at any of them; → moves to the next step, ← goes back, Esc closes the guide.</p>
        <ol className="mt-8 space-y-3">
          {WALK_STEPS.map((s, i) => (
            <li key={s.id}>
              <button type="button" onClick={() => start(i)} className="w-full text-left rounded-xl border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] hover:border-white/25 px-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300">
                <span className="font-mono text-[11px] text-white/45">{i + 1}</span>
                <span className="ml-3 text-lg font-medium">{s.title}</span>
                <span className="ml-2 text-white/50 text-sm">{s.place}</span>
                <span className="mt-1 block text-sm text-white/70">{s.doing.join(" → ")}</span>
              </button>
            </li>
          ))}
        </ol>
        <button type="button" onClick={() => start(0)} autoFocus className="mt-8 rounded-full bg-amber-300 text-black font-medium px-5 py-2.5">Start with the planner</button>
      </div>
    </main>
  );
}
