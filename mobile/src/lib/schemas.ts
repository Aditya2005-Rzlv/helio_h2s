// The shapes of the server answers this app reads. Each mirrors a route in the HELIOS web app
// (web/app/api/...). Only the fields the app shows are checked; the rest are ignored.

import { array, bool, nullable, num, object, oneOf, optional, record, str, unknown, type Infer } from "./validate";

// ---- Reports (POST and GET /api/next/reports) ----------------------------------------------------

export const REPORT_KINDS = ["flood", "heat"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_STATUSES = ["accepted", "needs_review", "rejected"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const reportReading = object({
  summary: str,
  waterDepthCm: optional(nullable(num)),
  roadBlocked: optional(nullable(bool)),
  peopleNeedHelp: optional(nullable(bool)),
  quotes: array(str),
  dropped: array(str),
});
export type ReportReading = Infer<typeof reportReading>;

export const serverReport = object({
  id: str,
  at: str,
  kind: oneOf(REPORT_KINDS),
  lat: num,
  lng: num,
  status: oneOf(REPORT_STATUSES),
  reading: reportReading,
  transcript: optional(nullable(str)),
  screen: optional(nullable(object({ state: str }))),
});
export type ServerReport = Infer<typeof serverReport>;

export const reportResponse = object({ report: serverReport });

export const nearbyReport = object({ id: str, at: str, kind: oneOf(REPORT_KINDS), lat: num, lng: num, status: oneOf(REPORT_STATUSES), summary: str });
export type NearbyReport = Infer<typeof nearbyReport>;
export const reportsListResponse = object({ reports: array(nearbyReport) });

// ---- Voice (POST /api/next/voice) ----------------------------------------------------------------

export const voiceSource = object({ title: str, url: str });
export const voiceResponse = object({
  transcript: optional(nullable(str)),
  answer: str,
  sources: optional(nullable(array(voiceSource))),
  audioBase64: optional(nullable(str)),
  audioMimeType: optional(nullable(str)),
});
export type VoiceAnswer = Infer<typeof voiceResponse>;

// ---- Alerts (GET /api/next/alerts) ---------------------------------------------------------------

export const ALERT_STATES = ["draft", "approved", "sent", "cancelled"] as const;
export type AlertState = (typeof ALERT_STATES)[number];
export const ALERT_ROLES = ["resident", "officer"] as const;
export type AlertRole = (typeof ALERT_ROLES)[number];

export const alertLangText = object({
  text: str,
  ok: bool,
  missing: optional(array(str)),
  extra: optional(array(str)),
  origin: optional(str),
  note: optional(nullable(str)),
});
export type AlertLangText = Infer<typeof alertLangText>;

export const alertView = object({
  id: str,
  createdAt: str,
  updatedAt: str,
  state: oneOf(ALERT_STATES),
  stateWords: str,
  areaId: str,
  areaName: str,
  role: oneOf(ALERT_ROLES),
  kind: optional(str),
  fired: optional(bool),
  manual: optional(bool),
  issuer: object({ name: str, office: str, contact: str }),
  english: str,
  texts: record(alertLangText),
  sent: nullable(object({ at: str })),
  cancelledAt: optional(nullable(str)),
});
export type AlertView = Infer<typeof alertView>;

export const alertsResponse = object({ alerts: array(alertView) });

/** The whole alerts answer: the channel residents subscribe to, how many receive it, and the alerts. */
export const alertsOverview = object({
  connection: optional(object({ connected: bool, botUsername: optional(nullable(str)), error: optional(nullable(str)) })),
  audience: optional(object({ recipients: num, optedOut: optional(num), inactive: optional(num) })),
  alerts: array(alertView),
});
export type AlertsOverview = Infer<typeof alertsOverview>;

// ---- Translate (POST /api/next/translate) --------------------------------------------------------

export const translateResponse = object({
  translation: str,
  lang: str,
  check: object({ ok: bool, missing: array(unknown), extra: array(unknown) }),
  cached: optional(bool),
});
export type Translation = Infer<typeof translateResponse>;

// ---- Site check (POST /api/next/built-check with dual: true) -------------------------------------

export const VERDICTS = ["built", "partly_built", "not_visible", "cannot_judge"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const CHECK_RESULTS = ["pass", "flag", "not_available"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const integrityCheck = object({ id: str, label: str, result: oneOf(CHECK_RESULTS), reason: str, blocks: optional(bool), heuristic: optional(bool) });
export type IntegrityCheck = Infer<typeof integrityCheck>;

export const readerView = object({ id: str, label: str, model: optional(str), ok: bool, verdict: nullable(oneOf(VERDICTS)), reason: str });

export const builtCheckResponse = object({
  result: object({ verdict: oneOf(VERDICTS), seen: array(str), reason: str, photoProblems: array(str) }),
  importance: oneOf(["high", "medium", "low"] as const),
  importanceReason: str,
  summary: str,
  expected: object({ kindLabel: str, items: array(str), photoTip: str, question: optional(nullable(str)) }),
  disclaimer: str,
  recorded: optional(nullable(object({ at: str }))),
  dual: optional(
    object({
      outcome: str,
      outcomeWords: str,
      items: array(object({ item: str, agreed: str })),
      readers: array(readerView),
      triggers: array(str),
      independenceNote: optional(str),
    })
  ),
  coverage: optional(object({ items: array(object({ item: str, evidenced: bool })), missing: array(str), complete: bool, request: nullable(str) })),
  integrity: optional(array(integrityCheck)),
});
export type BuiltCheck = Infer<typeof builtCheckResponse>;

// ---- India early warning (GET /api/next/india-warning) -------------------------------------------

const dayForecast = object({ date: str, tMax: nullable(num), apparentMax: nullable(num), rainMm: nullable(num), rainProb: nullable(num) });
const bounds = object({ north: num, south: num, east: num, west: num });

export const warningCell = object({
  id: str,
  lat: num,
  lng: num,
  bounds,
  elevationM: nullable(num),
  lowLying: bool,
  likelyWater: bool,
  days: array(dayForecast),
  heat: object({ band: str, level: num, score: num, peakDate: nullable(str), peakValue: nullable(num) }),
  rain: object({ band: str, level: num, score: num, peak24hMm: num, peak72hMm: num, peakDate: nullable(str), lowLying: bool }),
  combined: object({ score: num, level: num }),
  rank: nullable(num),
});
export type WarningCell = Infer<typeof warningCell>;

export const warningPayload = object({
  city: object({ id: str, name: str, bounds }),
  scenario: str,
  generatedAt: str,
  source: object({ name: str, kind: str, note: str }),
  cells: array(warningCell),
  caveats: array(str),
  stale: optional(bool),
  ageMinutes: optional(num),
  staleReason: optional(str),
});
export type WarningPayload = Infer<typeof warningPayload>;

// ---- Earth Engine facts (GET /api/earth?place=) --------------------------------------------------

export const earthFact = object({ label: str, value: str, source: str });
export type EarthFact = Infer<typeof earthFact>;
export const earthResponse = object({
  computedAt: optional(nullable(str)),
  method: optional(nullable(str)),
  place: object({ id: str, name: str, country: optional(str) }),
  facts: array(earthFact),
});
export type EarthPlaceFacts = Infer<typeof earthResponse>;

// ---- Resident vote on a shared plan (GET and POST /api/next/consult/<id>) -----------------------
// Mirrors ConsultView in web/lib/next/consult/store.ts.

export const STANCES = ["support", "oppose"] as const;
export type Stance = (typeof STANCES)[number];

export const consultChange = object({ id: str, label: str, kind: str, kindLabel: str, line: str, lon: num, lat: num });
export type ConsultChange = Infer<typeof consultChange>;

export const changeTally = object({
  changeId: str,
  support: num,
  oppose: num,
  supportShare: num,
  comments: array(object({ stance: oneOf(STANCES), text: str, at: str })),
  concerns: array(object({ id: str, label: str, count: num })),
});
export type ChangeTally = Infer<typeof changeTally>;

export const consultView = object({
  id: str,
  areaName: str,
  year: num,
  createdAt: str,
  expiresAt: str,
  closed: bool,
  changes: array(consultChange),
  tallies: object({ voters: num, changes: array(changeTally) }),
  mine: record(object({ stance: oneOf(STANCES), comment: str })),
});
export type ConsultView = Infer<typeof consultView>;
export const consultResponse = object({ consult: consultView });


// ---- Paid site check (web/app/api/next/pay/tasks/[id]) ------------------------------------
// The builder's view of one paid check: what to photograph, the pay, and how each photo fared.

export const PAY_STATES = ["unfunded", "open", "review", "payout", "paid", "voided"] as const;
export type PayState = (typeof PAY_STATES)[number];
export const GATE_RESULTS = ["pass", "person", "reject"] as const;
export const RECOMMENDATIONS = ["pay", "person", "reject"] as const;

export const payGate = object({ id: str, label: str, result: oneOf(GATE_RESULTS), detail: str });
export type PayGate = Infer<typeof payGate>;

export const payAttempt = object({
  n: num,
  at: optional(str),
  gates: array(payGate),
  verdict: nullable(oneOf(VERDICTS)),
  reason: nullable(str),
  modelNote: nullable(str),
  decision: object({ recommendation: oneOf(RECOMMENDATIONS), reasons: array(str) }),
  person: nullable(object({ action: oneOf(["approved", "rejected"] as const) })),
  coverageRequest: optional(nullable(str)),
});
export type PayAttempt = Infer<typeof payAttempt>;

export const payTask = object({
  id: str,
  state: oneOf(PAY_STATES),
  mode: oneOf(["sandbox", "simulated"] as const),
  areaName: str,
  label: str,
  kind: nullable(str),
  expected: object({ items: array(str), photoTip: str }),
  payCents: num,
  firstHalf: optional(nullable(object({ cents: num, status: oneOf(["pending", "waiting", "paid", "failed"] as const) }))),
  payeeFixed: optional(bool),
  deadline: str,
  attemptsLeft: num,
  attempts: array(payAttempt),
  paid: nullable(object({ cents: num, status: nullable(str) })),
  payout: nullable(object({ cents: num, status: nullable(str), failed: bool })),
});
export type PayTask = Infer<typeof payTask>;
export const payTaskResponse = object({ task: payTask });
export const paySessionResponse = object({ nonce: str, seconds: num });
export type PaySession = Infer<typeof paySessionResponse>;
