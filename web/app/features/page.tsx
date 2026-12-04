// Feature list: every feature of HELIOS on one page, grouped by what it is for.
// The rows are read from data/next/feature_list.json. The page stands alone: a skip link,
// a section menu and tables with row and column headers, so it reads well with a screen reader.

import list from "@/data/next/feature_list.json";

export const metadata = { title: "Features · HELIOS", description: "Every feature of HELIOS, grouped by what it is for." };

interface Row {
  name: string;
  detail: string;
}
interface Section {
  title: string;
  rows: Row[];
}

const SECTIONS = list.sections as Section[];
const TOTAL = SECTIONS.reduce((n, s) => n + s.rows.length, 0);
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export default function FeaturesPage() {
  return (
    <div className="min-h-screen bg-[#0b0d12] text-white">
      <a href="#feature-list" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-white focus:px-4 focus:py-2 focus:text-black">
        Skip to the feature list
      </a>
      <main className="mx-auto max-w-5xl px-4 pb-24 pt-10 md:px-6">
        <p className="text-[12px] uppercase tracking-[0.3em] text-amber-300">HELIOS</p>
        <h1 className="mt-2 font-display text-[32px] leading-tight md:text-[40px]">Feature list</h1>
        <p className="mt-3 max-w-3xl text-[16px] leading-relaxed text-white/80">
          {TOTAL} features in {SECTIONS.length} groups. HELIOS simulates a place year by year, lets you change it, and carries the decision through rules, residents, proof on site and payment.
        </p>

        <nav aria-label="Feature groups" className="mt-8 rounded-2xl border border-white/15 bg-[#11141b] p-5">
          <h2 className="text-[15px] font-semibold">Groups</h2>
          <ul className="mt-3 grid gap-x-6 gap-y-1 text-[15px] sm:grid-cols-2">
            {SECTIONS.map((s) => (
              <li key={s.title}>
                <a href={`#${slug(s.title)}`} className="inline-block py-1 text-sky-300 underline underline-offset-4 hover:text-sky-200">
                  {s.title} <span className="text-white/60 no-underline">({s.rows.length})</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div id="feature-list">
          {SECTIONS.map((s) => {
            const id = slug(s.title);
            return (
              <section key={s.title} aria-labelledby={id} className="mt-12">
                <h2 id={id} className="scroll-mt-6 border-t-2 border-amber-400 pt-3 font-display text-[22px]">
                  {s.title}
                </h2>
                <table className="mt-3 w-full border-collapse text-left text-[15px] leading-relaxed">
                  <caption className="sr-only">
                    {s.title}: {s.rows.length} features
                  </caption>
                  <thead className="sr-only">
                    <tr>
                      <th scope="col">Feature</th>
                      <th scope="col">What it does</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={r.name} className="block border-b border-white/15 py-3 md:table-row md:py-0">
                        <th scope="row" className="block align-top font-semibold text-white md:table-cell md:w-[32%] md:py-3 md:pr-6">
                          {r.name}
                        </th>
                        <td className="block align-top text-white/80 md:table-cell md:py-3">{r.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            );
          })}
        </div>
      </main>
    </div>
  );
}
