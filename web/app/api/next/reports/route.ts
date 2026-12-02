import { NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
import { REPORT_KINDS, REPORT_LIMITS, checkModelReading, inBbox, parseBbox, publicReport, readReportInput, readWithRules, reportPrompt, statusFor, summaryFor, type Reading, type ReportKind } from "@/lib/next/reports/rules";
import { auditRow, coarse, recordAudit } from "@/lib/next/auditLog";
import { listReports, saveReport, senderTag } from "@/lib/next/reports/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Resident reports of flooding and heat (lib/next/reports/rules.ts).
//
// POST { kind, text?, audioBase64?, audioMimeType?, lang?, lat, lng, accuracyM?, capturedAt, photoBase64?, clientId }
//   → { report: { id, at, kind, lat, lng, status, reading: { summary, waterDepthCm?, roadBlocked?, peopleNeedHelp?, quotes, dropped }, transcript?, screen? } }
//   A voice note is transcribed first. The words are screened, then read: a model proposes claims
//   with the exact words they rest on, and a claim is kept only when those words are in the report.
//   With no model, fixed patterns read the words. The photo and the audio are not stored.
// GET ?bbox=w,s,e,n&kind=flood|heat&sinceHours=48 → { reports: [{ id, at, kind, lat, lng, status, summary, depthCm? }] }
//   Positions are rounded to about 110 m. No words from a reporter are returned.

const MODEL = "gemini-3.8-flash";
const WINDOW_MS = 10 * 60_000;
const MAX_PER_SENDER = 6;
const MAX_PER_ADDRESS = 30;
const hits = new Map<string, number[]>();
function limited(key: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return recent.length > max;
}

const textOf = (data: any): string => (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").trim();

/** Writes down what was said in a voice note, in the language spoken. Returns "" when it cannot. */
async function transcribe(audio: { base64: string; mimeType: string }, key: string): Promise<string> {
  try {
    const res = await geminiFetch(
      MODEL,
      "generateContent",
      {
        contents: [{ parts: [{ inlineData: { mimeType: audio.mimeType, data: audio.base64 } }, { text: "Write down exactly what is said in this recording, in the language spoken. Output the words only. If nothing is said, output nothing." }] }],
        generationConfig: { temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(25_000) },
    );
    if (!res.ok) return "";
    return textOf(await res.json()).replace(/\s+/g, " ").slice(0, REPORT_LIMITS.maxTextChars);
  } catch {
    return "";
  }
}

async function readWords(kind: ReportKind, words: string, key: string): Promise<Reading> {
  const rules = readWithRules(kind, words);
  if (!words || !geminiConfigured(key)) return rules;
  try {
    const res = await geminiFetch(
      MODEL,
      "generateContent",
      { contents: [{ parts: [{ text: reportPrompt(kind, words) }] }], generationConfig: { temperature: 0, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } } },
      { key, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) return rules;
    const model = checkModelReading(kind, words, JSON.parse(textOf(await res.json())));
    // The fixed patterns never lose a claim the model missed: both must quote the report.
    for (const k of rules.kept) if (!model.kept.some((m) => m.claim === k.claim)) model.kept.push(k);
    return model;
  } catch {
    return rules;
  }
}

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  const tooMany = () => NextResponse.json({ error: "Too many reports in a short time. Try again in a few minutes." }, { status: 429, headers: { "Retry-After": "300" } });
  if (limited(`ip:${ip}`, MAX_PER_ADDRESS)) return tooMany();
  const raw = await req.text();
  if (raw.length > REPORT_LIMITS.maxBodyChars) return NextResponse.json({ error: "request too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const read = readReportInput(body);
  if ("error" in read) return NextResponse.json({ error: read.error }, { status: read.status });
  const input = read.input;
  const tag = senderTag(input.clientId);
  if (limited(`sender:${tag}`, MAX_PER_SENDER)) return tooMany();

  const key = process.env.GEMINI_API_KEY ?? "";
  let transcript = "";
  if (input.audio) {
    if (!geminiConfigured(key)) {
      if (!input.text && !input.photo) return NextResponse.json({ error: "Voice notes cannot be read on this server. Type the report instead." }, { status: 503 });
    } else transcript = await transcribe(input.audio, key);
  }
  const words = [input.text, transcript].filter(Boolean).join(". ").slice(0, REPORT_LIMITS.maxTextChars * 2);

  const screen = await screenText(words);
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen).replace("sent to the model", "accepted"), screen: screenNote(screen) }, { status: 422 });

  const reading = await readWords(input.kind, words, key);
  const status = statusFor(reading.kept, input.accuracyM);
  const summary = summaryFor(input.kind, reading.kept, !!input.photo);
  let report;
  try {
    report = await saveReport({ kind: input.kind, lat: input.lat, lng: input.lng, accuracyM: input.accuracyM, capturedAt: input.capturedAt, status, summary, claims: reading.kept, dropped: reading.dropped, readBy: reading.source, hasPhoto: !!input.photo, spoken: !!transcript, senderTag: tag });
  } catch {
    return NextResponse.json({ error: "The report could not be saved. Try again." }, { status: 503 });
  }
  void recordAudit(auditRow("resident_report", { id: report.id, at: report.at, outcome: status, detail: { kind: report.kind, lat: coarse(report.lat), lng: coarse(report.lng), claims: reading.kept.map((k) => k.claim), dropped: reading.dropped.length, readBy: reading.source, hasPhoto: !!input.photo } }));
  const has = (c: string) => reading.kept.some((k) => k.claim === c);
  const depth = reading.kept.find((k) => k.claim === "waterDepth")?.depthCm;
  return NextResponse.json({
    report: {
      id: report.id,
      at: report.at,
      kind: report.kind,
      lat: report.lat,
      lng: report.lng,
      status,
      reading: {
        summary,
        ...(depth != null ? { waterDepthCm: depth } : {}),
        ...(has("roadBlocked") ? { roadBlocked: true } : {}),
        ...(has("peopleNeedHelp") ? { peopleNeedHelp: true } : {}),
        ...(has("powerOut") ? { powerOut: true } : {}),
        ...(has("feelsUnwell") ? { feelsUnwell: true } : {}),
        quotes: reading.kept.map((k) => k.quote),
        dropped: reading.dropped.map((d) => `${d.claim}: ${d.reason}`),
        readBy: reading.source,
      },
      ...(transcript ? { transcript } : {}),
      screen: screenNote(screen),
    },
  });
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const bbox = parseBbox(q.get("bbox"));
  if (!bbox) return NextResponse.json({ error: "bbox must be w,s,e,n in degrees, at most 5 degrees a side" }, { status: 400 });
  const kind = q.get("kind");
  if (kind && !(REPORT_KINDS as readonly string[]).includes(kind)) return NextResponse.json({ error: 'kind must be "flood" or "heat"' }, { status: 400 });
  const sinceHours = Math.min(Math.max(Number(q.get("sinceHours")) || 48, 1), REPORT_LIMITS.keepDays * 24);
  const all = await listReports({ sinceHours });
  const reports = all.filter((r) => inBbox(r, bbox) && (!kind || r.kind === kind)).map(publicReport);
  return NextResponse.json({ reports, sinceHours }, { headers: { "Cache-Control": "no-store" } });
}
