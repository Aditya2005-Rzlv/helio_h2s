import { NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { MAX_FIELDS, type FormField } from "@/lib/next/fund/form";
import { applyPicks, matchByCode, matchPrompt, type Fact } from "@/lib/next/fund/match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST { fields, facts } → { matches, mode, guard }
//
// Which fact from the plan answers which question on a form. Code matches by wording first. A
// language model is then asked for the same choice, question by question; it returns fact ids
// only, and lib/next/fund/match.ts keeps a choice only when the control accepts that fact. The
// value typed into the form is always the fact's own value: the model writes none of it.
//
// The fields are read from a web page by the browser, so they are treated as data: lengths are
// capped here and the prompt tells the model to ignore instructions inside them.

const MODEL = "gemini-3.8-flash";
const TIMEOUT_MS = 8_000;
const FEATURE = "next.fund-form";

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const hits = new Map<string, number[]>();
function limited(ip: string, now = Date.now()): boolean {
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) return true;
  recent.push(now);
  hits.set(ip, recent);
  return false;
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const TYPES = new Set(["text", "number", "date", "email", "tel", "url", "select", "radio", "checkbox", "textarea", "file", "other"]);
const KINDS = new Set(["text", "number", "year", "email", "choice", "long"]);

function cleanFields(raw: unknown): FormField[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FIELDS) return null;
  const out: FormField[] = [];
  for (const f of raw) {
    if (!f || typeof f !== "object" || !/^f\d{1,3}$/.test((f as any).key) || !TYPES.has((f as any).type)) return null;
    const o = f as any;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    out.push({
      key: o.key, name: str(o.name, 80), label: str(o.label, 200), type: o.type, section: str(o.section, 120), required: o.required === true,
      ...(Array.isArray(o.options) ? { options: o.options.slice(0, 60).map((x: any) => ({ value: str(x?.value, 120), label: str(x?.label, 120) })) } : {}),
      ...(n(o.min) !== undefined ? { min: o.min } : {}), ...(n(o.max) !== undefined ? { max: o.max } : {}), ...(n(o.step) !== undefined ? { step: o.step } : {}), ...(n(o.maxLength) !== undefined ? { maxLength: o.maxLength } : {}),
      ...(str(o.hint, 200) ? { hint: str(o.hint, 200) } : {}),
    });
  }
  return out;
}

function cleanFacts(raw: unknown): Fact[] | null {
  if (!Array.isArray(raw) || raw.length > 60) return null;
  const out: Fact[] = [];
  for (const f of raw) {
    const o = f as any;
    if (!o || typeof o !== "object" || !/^[a-z0-9_]{1,40}$/.test(o.id) || !KINDS.has(o.kind) || typeof o.value !== "string") return null;
    out.push({ id: o.id, label: str(o.label, 120), value: o.value.slice(0, 2000), kind: o.kind, source: o.source === "simulation" || o.source === "you" ? o.source : "plan", aliases: Array.isArray(o.aliases) ? o.aliases.slice(0, 20).map((a: unknown) => str(a, 80)).filter(Boolean) : [] });
  }
  return out;
}

export async function POST(req: Request) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 120_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const fields = cleanFields(body?.fields), facts = cleanFacts(body?.facts);
  if (!fields || !facts) return NextResponse.json({ error: "fields and facts are required" }, { status: 400 });
  if (limited(ipOf(req))) return NextResponse.json({ error: "Too many forms from this address. Try again in a minute." }, { status: 429, headers: { "Retry-After": "60" } });

  const at = new Date().toISOString();
  const base = matchByCode(fields, facts);
  const codeOnly = (note: string) => NextResponse.json({ matches: base, mode: "code", note, guard: { feature: FEATURE, at, source: "code", statementsProduced: 0, statementsKept: 0, statementsDroppedNoSource: 0 } });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return codeOnly("Matched by wording.");
  try {
    const res = await geminiFetch(
      MODEL,
      "generateContent",
      { contents: [{ parts: [{ text: matchPrompt(fields, facts) }] }], generationConfig: { temperature: 0, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } } },
      { key, signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) return codeOnly("Matched by wording.");
    const data = await res.json().catch(() => null);
    const text: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => (p?.thought ? "" : p?.text ?? "")).join("").trim();
    let picks: unknown;
    try {
      picks = JSON.parse(text);
    } catch {
      return codeOnly("Matched by wording.");
    }
    const { matches, tally } = applyPicks(fields, facts, base, picks);
    return NextResponse.json({ matches, mode: "model", guard: { feature: FEATURE, at, source: "model", statementsProduced: tally.produced, statementsKept: tally.kept, statementsDroppedNoSource: tally.dropped } });
  } catch {
    return codeOnly("Matched by wording.");
  }
}
