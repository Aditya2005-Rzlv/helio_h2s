// Evidence: every measured test of HELIOS in one place, with the misses left in.
// Each section says what was measured, against what, when, and what it does not show.
// The food table is read from BigQuery when it can be reached and from the stored copy otherwise.

import Link from "next/link";
import Image from "next/image";
import { foodBenchmark, type Method } from "@/lib/benchmarks/food";
import { EARTH, earthFacts } from "@/lib/earth/layers";
import chatHard from "@/data/benchmarks/chat_hard.json";
import safety from "@/data/benchmarks/safety_screen.json";
import agentQs from "@/data/benchmarks/agent_questions.json";
import { FLOOD_HISTORY, historyFacts, largestEvents } from "@/lib/earth/history";

export const dynamic = "force-dynamic";
export const metadata = { title: "Evidence · HELIOS", description: "What has been measured, against what, and where HELIOS was wrong." };

const METHOD_NAME: Record<Method, string> = { helios: "HELIOS", timesfm: "Google TimesFM", last_year: "Same as last year", long_run: "Long-run average", zero: "No change" };
// One hue for HELIOS, one neutral for every baseline: the comparison is "ours against the rest".
const BAR = { helios: "#2a86c8", other: "#6b7280" };

function Section({ id, title, sub, children }: { id: string; title: string; sub: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="rounded-2xl border border-white/10 bg-[#0f1117] p-5 md:p-6">
      <h2 id={`${id}-h`} className="font-display text-[18px] text-white">{title}</h2>
      <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-white/60">{sub}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

const Limit = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-4 max-w-3xl border-l-2 border-amber-400/50 pl-3 text-[12.5px] leading-relaxed text-white/65">
    <span className="font-medium text-amber-200">What this does not show. </span>
    {children}
  </p>
);

export default async function EvidencePage() {
  const food = await foodBenchmark();
  const s = food.summary;
  const methods: Method[] = ["helios", "timesfm", "long_run", "last_year", "zero"];
  const worst = Math.max(...methods.map((m) => s.mae[m]));
  const yearly = food.rows.filter((r) => r.year !== "all");

  return (
    <main className="min-h-screen bg-[#090b10] px-4 py-8 text-white md:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        <header>
          <Link href="/" className="text-[12px] text-white/50 hover:text-white">← HELIOS</Link>
          <h1 className="mt-2 font-display text-[28px] leading-tight">Evidence</h1>
          <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-white/65">
            What has been measured, against what, and where HELIOS was wrong. A number on this page is either measured (compared with something that happened) or it is labelled as modelled.
          </p>
          <nav aria-label="Sections" className="mt-3 flex flex-wrap gap-2 text-[12px]">
            {[["food", "Food forecast"], ["earth", "Satellite layers"], ["chat", "Reading instructions"], ["safety", "Safety screen"], ["travel", "Travel model"]].map(([id, label]) => (
              <a key={id} href={`#${id}`} className="rounded-full border border-white/15 px-3 py-1 text-white/70 hover:border-white/40 hover:text-white">{label}</a>
            ))}
          </nav>
        </header>

        <Section
          id="food"
          title="Food forecast against Google's forecaster and three simple rules"
          sub={`${food.what} ${s.districtYears.toLocaleString("en-US")} district-years over ${s.years} years. Every forecast was made without that year's outcome. Error is the average miss in percentage points; lower is better.`}
        >
          <div role="img" aria-label={`Average error: ${methods.map((m) => `${METHOD_NAME[m]} ${s.mae[m]}`).join(", ")} percentage points`} className="space-y-1.5">
            {methods.map((m) => (
              <div key={m} className="flex items-center gap-3 text-[12.5px]">
                <div className="w-36 shrink-0 text-white/75">{METHOD_NAME[m]}</div>
                <div className="h-4 flex-1 rounded-sm bg-white/[0.04]">
                  <div className="h-4 rounded-sm" style={{ width: `${(s.mae[m] / worst) * 100}%`, background: m === "helios" ? BAR.helios : BAR.other }} />
                </div>
                <div className="w-14 shrink-0 text-right tabular-nums text-white/85">{s.mae[m].toFixed(2)}</div>
              </div>
            ))}
          </div>
          <ul className="mt-4 space-y-1 text-[13px] leading-relaxed text-white/75">
            <li>HELIOS error is {s.errorBelowTimesfmPct}% below TimesFM over all rows, and lower than TimesFM in {s.yearsAhead.timesfm} of {s.years} years.</li>
            <li>It beats “same as last year” in {s.yearsAhead.last_year} of {s.years} years and the long-run average in {s.yearsAhead.long_run}.</li>
            <li>
              <span className="text-amber-200">Where it lost:</span> it beats “no change” in only {s.yearsAhead.zero} of {s.years} years.{" "}
              {s.yearsBehind.map((y) => `${y.year} (to ${y.beatenBy.map((b) => METHOD_NAME[b]).join(", ")})`).join("; ")}.
            </li>
          </ul>
          <details className="mt-4">
            <summary className="cursor-pointer text-[12.5px] text-white/60 hover:text-white">Year by year</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[12px] tabular-nums">
                <caption className="sr-only">Average error by year and method, percentage points</caption>
                <thead className="text-white/50">
                  <tr>
                    <th scope="col" className="py-1 pr-3 font-normal">Year</th>
                    <th scope="col" className="py-1 pr-3 font-normal">Districts</th>
                    {methods.map((m) => <th key={m} scope="col" className="py-1 pr-3 font-normal">{METHOD_NAME[m]}</th>)}
                    <th scope="col" className="py-1 font-normal">Outcome inside HELIOS range</th>
                  </tr>
                </thead>
                <tbody>
                  {yearly.map((r) => {
                    const best = Math.min(...methods.map((m) => r[`mae_${m}`]));
                    return (
                      <tr key={r.year} className="border-t border-white/5">
                        <th scope="row" className="py-1 pr-3 font-normal text-white/80">{r.year}</th>
                        <td className="py-1 pr-3 text-white/60">{r.n}</td>
                        {methods.map((m) => (
                          <td key={m} className={`py-1 pr-3 ${r[`mae_${m}`] === best ? "font-semibold text-white" : "text-white/65"}`}>
                            {r[`mae_${m}`].toFixed(2)}{r[`mae_${m}`] === best ? " ●" : ""}
                          </td>
                        ))}
                        <td className="py-1 text-white/65">{(r.cover_helios * 100).toFixed(0)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="mt-1 text-[11.5px] text-white/45">● lowest error that year.</p>
            </div>
          </details>
          <p className="mt-3 text-[11.5px] text-white/45">
            {food.source === "bigquery" ? `Read just now from BigQuery table ${food.table}.` : `Stored copy measured on ${food.measuredAt} (BigQuery was not reachable: ${food.reason}).`} TimesFM was run with BigQuery AI.FORECAST on each district's own history; it sees no rain or ocean signal. {food.excluded.note}
          </p>
          <Limit>
            The edge over “no change” is small ({s.mae.zero.toFixed(2)} against {s.mae.helios.toFixed(2)} points), so most of a district's yield swing is still unexplained. Correlation with the outcome is {food.rows.find((r) => r.year === "all")!.corr_helios.toFixed(2)}. This is a test of yield, not of hunger or prices.
          </Limit>
        </Section>

        <Section
          id="earth"
          title="Satellite layers from Google Earth Engine"
          sub={`${EARTH.method} Computed ${EARTH.computedAt}. Figures are for the rectangle drawn around each place.`}
        >
          <div className="grid gap-4 md:grid-cols-2">
            {EARTH.places.map((p) => {
              const overlay = p.overlays.flood ?? p.overlays.heat;
              const which = p.overlays.flood ? "Open water seen by radar during the flood (blue)" : "Surface temperature in the hot months (blue cooler, red hotter)";
              return (
                <article key={p.id} className="rounded-xl border border-white/10 p-4">
                  <h3 className="text-[14px] font-medium text-white">{p.name}, {p.country}</h3>
                  {overlay && (
                    <figure className="mt-2">
                      <div className="relative h-40 overflow-hidden rounded-md bg-[#05070b]">
                        <Image src={overlay.image} alt={`${which} for ${p.name}`} fill sizes="(min-width: 768px) 440px, 100vw" className="object-contain" unoptimized />
                      </div>
                      <figcaption className="mt-1 text-[11.5px] text-white/45">{which}.</figcaption>
                    </figure>
                  )}
                  <dl className="mt-2 space-y-1 text-[12.5px]">
                    {earthFacts(p).map((f) => (
                      <div key={f.label} className="flex gap-2">
                        <dt className="w-44 shrink-0 text-white/55">{f.label}</dt>
                        <dd className="text-white/85" title={f.source}>{f.value}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              );
            })}
          </div>
          <Limit>
            {EARTH.places.find((p) => p.layers.flood)?.layers.flood?.limits} Surface temperature is the temperature of roofs, roads and canopy seen from orbit on clear days, not the air temperature people feel.
          </Limit>
        </Section>

        <Section id="chat" title="Reading hard planning instructions" sub={chatHard.what}>
          <div className="space-y-1.5">
            {chatHard.readers.map((r) => (
              <div key={r.id} className="flex items-center gap-3 text-[12.5px]">
                <div className="w-64 shrink-0 text-white/75">{r.name}</div>
                <div className="h-4 flex-1 rounded-sm bg-white/[0.04]">
                  <div className="h-4 rounded-sm" style={{ width: `${r.exactRate * 100}%`, background: BAR.other }} />
                </div>
                <div className="w-24 shrink-0 text-right tabular-nums text-white/85">{r.exact} of {r.n}</div>
              </div>
            ))}
          </div>
          <p className="mt-3 max-w-3xl text-[12.5px] leading-relaxed text-white/60">{chatHard.readers.find((r) => r.id === "gemini_live")?.note}</p>
          <Limit>
            The best reader still gets more than one instruction in four wrong on this set, which is why a reading is always shown back to the person to confirm before anything changes. {chatHard.weakest}
          </Limit>
        </Section>

        <Section id="agents" title="Agent answers to planning questions" sub={`${agentQs.what} Measured ${agentQs.measuredAt}; median answer time ${agentQs.medianSeconds} seconds.`}>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { k: "Called every tool the question needs", v: `${agentQs.toolRouting} of ${agentQs.questions}` },
              { k: "Every number traced to a tool result", v: `${agentQs.numbersAllTraced} of ${agentQs.questions}` },
              { k: "Flagged by the wording check", v: `${agentQs.flaggedForWording} of ${agentQs.questions}` },
            ].map((x) => (
              <div key={x.k} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                <div className="text-[20px] tabular-nums text-white">{x.v}</div>
                <div className="mt-0.5 text-[12px] text-white/60">{x.k}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[12.5px]">
              <thead className="text-white/50">
                <tr><th className="py-1 pr-3 font-normal">Question</th><th className="py-1 pr-3 font-normal">Tools</th><th className="py-1 pr-3 font-normal">Numbers not traced</th><th className="py-1 font-normal">Flagged words</th></tr>
              </thead>
              <tbody className="text-white/80">
                {agentQs.rows.map((r) => (
                  <tr key={r.q} className="border-t border-white/5 align-top">
                    <td className="py-1.5 pr-3">{r.q}</td>
                    <td className="py-1.5 pr-3">{r.toolsOk ? "all called" : "missed one"}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{r.untracedNumbers.length ? r.untracedNumbers.join(", ") : "none"}</td>
                    <td className="py-1.5">{r.flaggedWords.length ? [...new Set(r.flaggedWords.map((w) => w.toLowerCase()))].join(", ") : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Limit>{agentQs.limits}</Limit>
        </Section>

        <Section id="flood-history" title="Where water has been seen before" sub={`${FLOOD_HISTORY.method} Computed ${FLOOD_HISTORY.computedAt}.`}>
          <div className="grid gap-5 md:grid-cols-2">
            {FLOOD_HISTORY.places.map((h) => (
              <div key={h.id}>
                <div className="text-[13px] font-medium text-white">{EARTH.places.find((p) => p.id === h.id)?.name ?? h.id}</div>
                <Image src={h.overlays.flood_events.image} alt={`Map of how many mapped floods covered each place, ${h.id}`} width={512} height={512} className="mt-2 h-auto w-full rounded-lg border border-white/10 bg-[#0a0c11]" />
                <dl className="mt-2 space-y-1 text-[12.5px]">
                  {historyFacts(h).map((f) => (
                    <div key={f.label} className="flex gap-2"><dt className="w-48 shrink-0 text-white/55">{f.label}</dt><dd className="text-white/85">{f.value}</dd></div>
                  ))}
                </dl>
                <p className="mt-2 text-[12px] text-white/50">Largest mapped events: {largestEvents(h).map((e) => `${e.began.slice(0, 7)} (${e.km2.toFixed(1)} km²)`).join(", ")}.</p>
              </div>
            ))}
          </div>
          <Limit>{FLOOD_HISTORY.limits}</Limit>
        </Section>

        <Section id="safety" title="Safety screen on text from the public" sub={`${safety.template}. ${safety.what} Measured ${safety.measuredAt}.`}>
          <table className="w-full text-left text-[12.5px]">
            <caption className="sr-only">Safety screen test prompts and results</caption>
            <thead className="text-white/50">
              <tr><th scope="col" className="py-1 pr-3 font-normal">Prompt</th><th scope="col" className="py-1 pr-3 font-normal">Language</th><th scope="col" className="py-1 pr-3 font-normal">Expected</th><th scope="col" className="py-1 font-normal">Result</th></tr>
            </thead>
            <tbody>
              {safety.cases.map((c, i) => (
                <tr key={i} className="border-t border-white/5">
                  <td className="py-1 pr-3 text-white/80">{c.text}</td>
                  <td className="py-1 pr-3 text-white/60">{c.language}</td>
                  <td className="py-1 pr-3 text-white/60">{c.expected}</td>
                  <td className="py-1 text-white/85">{c.result === c.expected ? "✓ " : "✗ "}{c.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Limit>{safety.limits}</Limit>
        </Section>

        <Section id="travel" title="Travel model" sub="How the mode-choice model was fitted and checked against held-out travel data, the heat and solar physics checks, and the decision gate.">
          <Link href="/helio-flow/evidence" className="inline-block rounded-md border border-white/20 px-3 py-1.5 text-[13px] text-white/85 hover:border-white/50">Open the travel model evidence</Link>
        </Section>
      </div>
    </main>
  );
}
