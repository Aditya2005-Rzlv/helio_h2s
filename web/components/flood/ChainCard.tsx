"use client";

// What a flood sets off: fields, harvest, price, food within reach, and what people do.
// Every link shows its figure, its range, and whether it is modelled, measured or assumed.
import { useState } from "react";
import { ArrowDown, Loader2, Sparkles } from "lucide-react";
import PeopleField from "@/components/v2/PeopleField";
import { PERSON_STATES, plainAccount, type Basis, type Chain, type PersonState } from "@/lib/cascade/chain";

export const STATE_PAINT: Record<PersonState, [number, number, number]> = {
  home_dry: [148, 163, 184],
  left_shelter: [94, 234, 212],
  left_elsewhere: [45, 212, 191],
  cut_off_with_food: [251, 146, 60],
  cut_off_short_of_food: [217, 70, 239],
  needs_rescue: [244, 63, 94],
};
const BASIS_TEXT: Record<Basis, string> = { modelled: "modelled", measured: "measured", assumed: "assumed", mixed: "modelled, with assumed settings" };
const BASIS_STYLE: Record<Basis, string> = { modelled: "border-signal-300/50 text-signal-300", measured: "border-emerald-400/50 text-emerald-200", assumed: "border-amber-300/50 text-amber-100", mixed: "border-sky-300/50 text-sky-200" };
const n = (x: number) => Math.round(x).toLocaleString("en-US");

export default function ChainCard({ chain, hourNow, eventName }: { chain: Chain; hourNow: number | null; eventName: string }) {
  const [account, setAccount] = useState<{ text: string; by: "model" | "rules" } | null>(null);
  const [busy, setBusy] = useState(false);
  const step = hourNow === null ? null : chain.timeline.reduce((a, t) => (Math.abs(t.hour - hourNow) < Math.abs(a.hour - hourNow) ? t : a), chain.timeline[0]);
  const total = step ? PERSON_STATES.reduce((s, x) => s + step.counts[x.id], 0) : 0;

  const explain = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/cascade/narrate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: eventName, sentences: chain.links.map((l) => l.says), facts: chain.facts }) });
      const j = res.ok ? await res.json() : null;
      setAccount(j?.text ? { text: j.text, by: j.by === "model" ? "model" : "rules" } : { text: plainAccount(chain), by: "rules" });
    } catch {
      setAccount({ text: plainAccount(chain), by: "rules" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <ol className="space-y-1">
        {chain.links.map((l, i) => (
          <li key={l.id}>
            {i > 0 && <div className="flex justify-center py-0.5 text-white/35" aria-hidden><ArrowDown size={14} /></div>}
            <div className="rounded-[6px] border border-white/12 bg-white/[0.03] px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-[13px] font-medium text-white">{l.title}</h4>
                <span className={`rounded-full border px-1.5 py-px text-[10.5px] ${BASIS_STYLE[l.basis]}`}>{BASIS_TEXT[l.basis]}</span>
              </div>
              <p className="mt-1 text-[12.5px] leading-snug text-white/85">{l.says}</p>
              <details className="mt-1">
                <summary className="cursor-pointer text-[11.5px] text-white/55 hover:text-white/80">How this was worked out</summary>
                <p className="mt-1 text-[11.5px] leading-snug text-white/65">{l.how}</p>
              </details>
            </div>
          </li>
        ))}
      </ol>

      {step && total > 0 && (
        <div className="mt-3">
          <PeopleField
            title={`People at this time step, of the ${n(total)} who live where the water reaches`}
            unit="people"
            basis="modelled"
            groups={PERSON_STATES.map((s) => ({ id: s.id, label: s.label, colour: `rgb(${STATE_PAINT[s.id].join(",")})`, count: step.counts[s.id] }))}
            before={{ home_dry: total }}
            note="Ringed dots are people the flood has moved or cut off."
          />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={explain} disabled={busy} className="inline-flex items-center gap-1.5 rounded-[4px] border border-signal-300/50 px-2.5 py-1 text-[12px] text-signal-300 hover:bg-signal-300/10 disabled:opacity-60">
          {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Sparkles size={13} aria-hidden />} Explain this in plain words
        </button>
        <span className="text-[11px] text-white/50">The account may use only the figures above; one that adds a number is thrown away.</span>
      </div>
      {account && (
        <div className="mt-2 rounded-[6px] border border-white/12 bg-white/[0.03] px-3 py-2">
          <p className="text-[12.5px] leading-snug text-white/85">{account.text}</p>
          <p className="mt-1 text-[10.5px] text-white/45">{account.by === "model" ? "Written by a language model from the figures above, and checked against them." : "Built from the figures above by fixed rules; no language model was used."}</p>
        </div>
      )}

      <details className="mt-3">
        <summary className="cursor-pointer text-[12px] text-white/70 hover:text-white">The models behind this chain</summary>
        <table className="mt-1.5 w-full text-left text-[11.5px]">
          <thead><tr className="text-white/45"><th className="pr-2 font-normal">Model</th><th className="pr-2 font-normal">Method</th><th className="font-normal">Checked against</th></tr></thead>
          <tbody>
            {chain.models.map((m) => (
              <tr key={m.name} className="border-t border-white/10 align-top"><td className="py-1 pr-2 text-white/90">{m.name}</td><td className="py-1 pr-2 text-white/70">{m.method}</td><td className="py-1 text-white/70">{m.checkedAgainst}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
