// HELIOS Food: the forecast against Google TimesFM and against "no change", in a few sentences.
// Pure code: it reads the answer of GET /api/benchmarks/food (lib/benchmarks/food.ts) and writes
// the sentences. It never computes a score, and it returns null rather than guess when the answer
// does not hold the figures it needs.

import type { FoodBenchmark } from "@/lib/benchmarks/food";

export const BENCHMARK_URL = "/api/benchmarks/food";
export const EVIDENCE_LINK = "/evidence#food";

export interface BenchmarkNote {
  /** Two or three plain sentences carrying the measured figures, losses included. */
  sentences: string[];
  /** Where the figures were read from, in words. */
  sourceText: string;
  source: FoodBenchmark["source"];
  measuredAt: string;
  /** Years lost to each of the two methods compared, oldest first. */
  lostToTimesfm: string[];
  lostToNoChange: string[];
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function listYears(years: string[]): string {
  if (years.length <= 1) return years.join("");
  return `${years.slice(0, -1).join(", ")} and ${years[years.length - 1]}`;
}

/** The note for a benchmark answer, or null when the answer is not usable. */
export function benchmarkNote(answer: unknown): BenchmarkNote | null {
  const b = answer as Partial<FoodBenchmark> | null;
  const s = b?.summary;
  if (!b || !s || !s.mae || !s.yearsAhead || !Array.isArray(s.yearsBehind)) return null;
  const { helios, timesfm, zero } = s.mae;
  if (![helios, timesfm, zero, s.years, s.districtYears, s.yearsAhead.timesfm, s.yearsAhead.zero].every(isNum) || !(s.years > 0)) return null;
  if (b.source !== "bigquery" && b.source !== "stored") return null;
  const lost = (m: "timesfm" | "zero") => s.yearsBehind.filter((y) => y && typeof y.year === "string" && Array.isArray(y.beatenBy) && y.beatenBy.includes(m)).map((y) => y.year).sort();
  const lostToTimesfm = lost("timesfm"), lostToNoChange = lost("zero");
  const versus = (name: string, other: number, ahead: number, lostYears: string[]) => {
    const head = helios < other ? `Against ${name} (${other.toFixed(2)} points) HELIOS was closer overall` : helios > other ? `Against ${name} (${other.toFixed(2)} points) HELIOS was further off overall` : `Against ${name} (${other.toFixed(2)} points) the two were level overall`;
    const tail = lostYears.length === 0 ? "and did not lose a year." : `but lost in ${lostYears.length} ${lostYears.length === 1 ? "year" : "years"}: ${listYears(lostYears)}.`;
    return `${head}, ahead in ${ahead} of ${s.years} years, ${tail}`;
  };
  return {
    sentences: [
      `On ${s.districtYears.toLocaleString("en-IN")} district forecasts over ${s.years} years, the HELIOS forecast missed by ${helios.toFixed(2)} points on average.`,
      versus("Google TimesFM", timesfm, s.yearsAhead.timesfm, lostToTimesfm),
      versus('"no change", the rule that the harvest will be on trend', zero, s.yearsAhead.zero, lostToNoChange),
    ],
    sourceText: b.source === "bigquery" ? "Read live from the BigQuery results table." : `Read from the copy stored with the app${typeof b.measuredAt === "string" && b.measuredAt ? `, measured on ${b.measuredAt}` : ""}. The live table could not be reached.`,
    source: b.source,
    measuredAt: typeof b.measuredAt === "string" ? b.measuredAt : "",
    lostToTimesfm,
    lostToNoChange,
  };
}
