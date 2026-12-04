// Export the decision brief as a real PowerPoint (.pptx). Runs in the browser,
// generates and downloads a self-contained file with no external calls.
// The planner leaves with a committee-ready deck.

import type { DecisionBrief } from "./decisionBrief";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import calib from "@/data/assumptions/calibration.json";
import { DEFAULT_BRAND, type Brand } from "@/lib/next/brand";

const BG = "0B0D12";
const PANEL = "141821";
const LINE = "2A303C";
const FONT = "Arial";
/** Accent of the organisation the deck is made for; set at the start of each export. */
let ACCENT = DEFAULT_BRAND.accent;
const WHITE = "FFFFFF";
const MUTED = "9AA0A6";
const GREEN = "34D399";

/** Extra decision data computed in the panel, folded into the deck. */
export interface DeckExtras {
  verdictHeadline: string;
  /** Deferred packages don't get a tonnes-avoided headline. */
  verdictDeferred?: boolean;
  verdictReasons: string[];
  verdictConditions: string[];
  socialNpvUsd: number;
  cashNpvUsd: number;
  cashPaybackYear: number | null;
  mcCo2Low: number;
  mcCo2High: number;
  mcProbPositive: number;
  gridHeadline: string;
  materialTonnes: number;
  recyclablePct: number;
  cradleToGraveTonnes: number;
  fleetSummary: string | null;
}

export async function exportDecisionDeck(brief: DecisionBrief, currency: CurrencyCode, extras?: DeckExtras, brand: Brand = DEFAULT_BRAND) {
  ACCENT = brand.accent;
  const own = brand.id === DEFAULT_BRAND.id;
  const PptxGenJS = (await import("pptxgenjs")).default;
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "HELIOS", width: 13.33, height: 7.5 });
  pptx.layout = "HELIOS";
  const money = (usd: number) => formatMoney(usd, currency);
  const tonnes = (t: number) => Math.round(t).toLocaleString("en-SG");
  const h = brief.headline;
  const who = own ? "HELIOS" : brand.name;
  const M = 0.6; // side margin
  const W = 13.33 - M * 2; // content width
  let page = 0;

  // Building blocks. Each call makes fresh option objects: the library changes them in place.
  const text = (sl: any, t: string | any[], o: Record<string, unknown>) => sl.addText(t, { fontFace: FONT, margin: 0, valign: "top", isTextBox: true, ...o });
  const card = (sl: any, x: number, y: number, w: number, hgt: number, fill = PANEL) => sl.addShape(pptx.ShapeType.roundRect, { x, y, w, h: hgt, rectRadius: 0.1, fill: { color: fill }, line: { color: LINE, width: 0.75 } });
  const label = (sl: any, t: string, x: number, y: number, w: number, color = MUTED) => text(sl, t.toUpperCase(), { x, y, w, h: 0.25, fontSize: 9, color, bold: true, charSpacing: 1.5 });
  const chip = (sl: any, t: string, x: number, y: number, color = ACCENT): number => {
    const w = Math.min(4.2, 0.36 + t.length * 0.085);
    sl.addShape(pptx.ShapeType.roundRect, { x, y, w, h: 0.34, rectRadius: 0.17, fill: { color: BG }, line: { color, width: 1 } });
    text(sl, t, { x, y, w, h: 0.34, fontSize: 10, color, align: "center", valign: "middle" });
    return w;
  };
  /** A slide with the organisation's header, a title, a one-line lead and a numbered footer. */
  const slide = (kicker: string, title: string, lead?: string) => {
    const sl = pptx.addSlide();
    page++;
    sl.background = { color: BG };
    sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.07, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
    if (brand.logo) sl.addImage({ path: brand.logo, x: M, y: 0.36, w: 0.34, h: 0.34 });
    text(sl, `${who} · Decision brief`.toUpperCase(), { x: brand.logo ? M + 0.46 : M, y: 0.43, w: 6, h: 0.25, fontSize: 9, color: MUTED, bold: true, charSpacing: 2 });
    text(sl, kicker.toUpperCase(), { x: 13.33 - M - 4, y: 0.43, w: 4, h: 0.25, fontSize: 9, color: ACCENT, bold: true, charSpacing: 2, align: "right" });
    text(sl, title, { x: M, y: 0.95, w: W, h: 0.6, fontSize: 28, color: WHITE, bold: true });
    if (lead) text(sl, lead, { x: M, y: 1.62, w: W, h: 0.35, fontSize: 13, color: MUTED });
    sl.addShape(pptx.ShapeType.line, { x: M, y: 6.95, w: W, h: 0, line: { color: LINE, width: 0.75 } });
    text(sl, own ? "HELIOS" : `${brand.name} · prepared with HELIOS`, { x: M, y: 7.05, w: 6, h: 0.25, fontSize: 9, color: MUTED });
    text(sl, String(page).padStart(2, "0"), { x: 13.33 - M - 1, y: 7.05, w: 1, h: 0.25, fontSize: 9, color: MUTED, align: "right" });
    return sl;
  };
  /** A tile with a small label, one large figure and a line under it. */
  const stat = (sl: any, x: number, y: number, w: number, lab: string, val: string, sub: string, lit = false) => {
    card(sl, x, y, w, 1.75);
    sl.addShape(pptx.ShapeType.rect, { x: x + 0.22, y: y + 0.24, w: 0.34, h: 0.05, fill: { color: lit ? ACCENT : LINE }, line: { color: lit ? ACCENT : LINE, width: 0 } });
    label(sl, lab, x + 0.22, y + 0.42, w - 0.44);
    text(sl, val, { x: x + 0.22, y: y + 0.72, w: w - 0.44, h: 0.6, fontSize: val.length > 11 ? 22 : 30, color: WHITE, bold: true, valign: "middle" });
    text(sl, sub, { x: x + 0.22, y: y + 1.36, w: w - 0.44, h: 0.25, fontSize: 10, color: MUTED });
  };
  const rowsIn = (sl: any, x: number, y: number, w: number, rows: [string, string][], step = 0.5, max = 8) => {
    rows.slice(0, max).forEach(([a, b], i) => {
      const yy = y + i * step;
      if (i > 0) sl.addShape(pptx.ShapeType.line, { x, y: yy - 0.08, w, h: 0, line: { color: LINE, width: 0.5 } });
      text(sl, a, { x, y: yy, w: w * 0.62, h: step - 0.14, fontSize: 12, color: WHITE, valign: "middle" });
      text(sl, b, { x: x + w * 0.62, y: yy, w: w * 0.38, h: step - 0.14, fontSize: 11, color: MUTED, align: "right", valign: "middle" });
    });
  };

  // 1. The decision
  const deferred = !!extras?.verdictDeferred;
  let s = slide("The decision", extras?.verdictHeadline ?? "Fund this package", deferred ? undefined : `${tonnes(h.co2Tonnes)} tonnes of CO₂ avoided over ten years`);
  const gap = 0.2, sw = (W - gap * 3) / 4;
  stat(s, M, 2.3, sw, "Net cost after grants", money(h.netCapexAfterGrantsUsd), `gross ${money(h.capexUsd)}`, true);
  stat(s, M + (sw + gap), 2.3, sw, "Net CO₂ after build carbon", `${tonnes(h.netCo2Tonnes)} t`, "whole life");
  stat(s, M + (sw + gap) * 2, 2.3, sw, "Cost per tonne", h.costPerTonneUsd !== null ? money(h.costPerTonneUsd) : "n/a", "against the carbon tax");
  stat(s, M + (sw + gap) * 3, 2.3, sw, "Cash payback", h.moneyPaybackYear ? String(h.moneyPaybackYear) : "Public good", h.moneyPaybackYear ? "pays for itself" : "valued on its benefits");
  if (extras?.verdictReasons.length) {
    label(s, "Why", M, 4.45, 3);
    let cx = M, cy = 4.8;
    for (const r of extras.verdictReasons.slice(0, 6)) {
      const w = Math.min(4.2, 0.36 + r.length * 0.085);
      if (cx + w > M + W) { cx = M; cy += 0.46; }
      cx += chip(s, r, cx, cy, deferred ? "FB7185" : GREEN) + 0.14;
    }
  }
  if (extras?.verdictConditions.length) {
    label(s, "Conditions", M, 5.85, 3);
    text(s, extras.verdictConditions.slice(0, 2).join("   ·   "), { x: M, y: 6.15, w: W, h: 0.5, fontSize: 12, color: WHITE });
  }

  // 2. Value and confidence
  if (extras) {
    s = slide("Value and confidence", "How sure, and is it worth it", "The result is a range from 1,000 runs, and the value is today's money over ten years.");
    card(s, M, 2.25, 6.4, 4.4);
    label(s, "Net CO₂ avoided, tonnes", M + 0.3, 2.45, 5);
    // The range as three drawn bars, so it looks the same in every slide program.
    const vals: [string, number, boolean][] = [["Low (P10)", extras.mcCo2Low, false], ["Expected", Math.round(h.netCo2Tonnes), true], ["High (P90)", extras.mcCo2High, false]];
    const top = Math.max(1, ...vals.map((v) => v[1]));
    const baseY = 5.6, maxH = 2.3, bw = 1.25, bx = M + 0.75;
    s.addShape(pptx.ShapeType.line, { x: M + 0.3, y: baseY, w: 5.8, h: 0, line: { color: LINE, width: 1 } });
    vals.forEach(([name, v, lit], i) => {
      const bh = Math.max(0.08, (Math.max(0, v) / top) * maxH), x = bx + i * 1.85;
      s.addShape(pptx.ShapeType.roundRect, { x, y: baseY - bh, w: bw, h: bh, rectRadius: 0.05, fill: { color: lit ? ACCENT : "3A4252" }, line: { color: lit ? ACCENT : "3A4252", width: 0 } });
      text(s, tonnes(v), { x: x - 0.3, y: baseY - bh - 0.42, w: bw + 0.6, h: 0.36, fontSize: lit ? 20 : 15, color: WHITE, bold: true, align: "center", valign: "bottom" });
      text(s, name, { x: x - 0.3, y: baseY + 0.08, w: bw + 0.6, h: 0.26, fontSize: 10.5, color: MUTED, align: "center" });
    });
    text(s, `${extras.mcProbPositive}% chance the plan avoids more carbon than it costs to build`, { x: M + 0.3, y: 6.05, w: 5.8, h: 0.4, fontSize: 12, color: GREEN, bold: true });
    const rx = M + 6.6, rw = W - 6.6;
    stat(s, rx, 2.25, rw, "Social value (government view)", money(extras.socialNpvUsd), "carbon and energy, less cost, in today's money", true);
    stat(s, rx, 2.25 + 1.95, rw / 2 - 0.1, "Cash value (operator view)", money(extras.cashNpvUsd), extras.cashPaybackYear ? `cash payback ${extras.cashPaybackYear}` : "energy margin only");
    stat(s, rx + rw / 2 + 0.1, 2.25 + 1.95, rw / 2 - 0.1, "Range", `${tonnes(extras.mcCo2Low)} to ${tonnes(extras.mcCo2High)} t`, "P10 to P90");
    text(s, extras.fleetSummary ? `Fleet: ${extras.fleetSummary}` : "", { x: rx, y: 6.25, w: rw, h: 0.4, fontSize: 11, color: MUTED });
  }

  // 3. Rollout
  s = slide("Delivery", "Rollout plan", "What is built, and when.");
  const phases = brief.rollout.slice(0, 4);
  const pw = (W - gap * (phases.length - 1)) / Math.max(1, phases.length);
  s.addShape(pptx.ShapeType.line, { x: M + 0.15, y: 2.62, w: W - 0.3, h: 0, line: { color: LINE, width: 1.5 } });
  phases.forEach((ph, i) => {
    const x = M + i * (pw + gap);
    s.addShape(pptx.ShapeType.ellipse, { x: x + 0.02, y: 2.48, w: 0.28, h: 0.28, fill: { color: i === 0 ? ACCENT : BG }, line: { color: ACCENT, width: 1.5 } });
    text(s, String(ph.year), { x, y: 2.95, w: pw, h: 0.5, fontSize: 26, color: WHITE, bold: true });
    card(s, x, 3.6, pw, Math.min(3.05, 0.5 + Math.min(5, ph.items.length) * 0.48));
    text(s, ph.items.slice(0, 5).map((t, j, a) => ({ text: t, options: { bullet: { indent: 12 }, breakLine: j < a.length - 1, paraSpaceAfter: 6 } })), { x: x + 0.22, y: 3.8, w: pw - 0.44, h: 2.65, fontSize: 13, color: WHITE });
  });

  // 4. Funding and suppliers
  s = slide("Money and makers", "Funding and suppliers", "Grants that offset the cost, and who can build it.");
  const half = (W - gap) / 2;
  card(s, M, 2.25, half, 3.0);
  label(s, "Grants", M + 0.25, 2.42, 3, ACCENT);
  rowsIn(s, M + 0.25, 2.8, half - 0.5, brief.grants.map((g) => [g.name, g.offsetUsd > 0 ? `−${money(g.offsetUsd)}` : ""] as [string, string]), 0.48, 5);
  card(s, M + half + gap, 2.25, half, 3.0);
  label(s, "Suppliers and builders", M + half + gap + 0.25, 2.42, 4, ACCENT);
  rowsIn(s, M + half + gap + 0.25, 2.8, half - 0.5, brief.suppliers.map((v) => [v.name, v.circular.length ? `second-life · ${v.type}` : v.type] as [string, string]), 0.48, 5);
  card(s, M, 5.42, W, 1.3);
  label(s, "Ready to procure", M + 0.25, 5.56, 4, ACCENT);
  text(s, brief.procurement.slice(0, 3).map((pr) => `${pr.kind.replace(/_/g, " ")}: land ${pr.land}; permit ${pr.permit}`).join("\n"), { x: M + 0.25, y: 5.88, w: W - 0.5, h: 0.75, fontSize: 11, color: WHITE });

  // 5. Risks, goals and what gets measured
  s = slide("Assurance", "Risks, goals and what gets measured");
  card(s, M, 1.85, half, 4.85);
  label(s, "Risks to manage", M + 0.25, 2.02, 4, ACCENT);
  const risks = brief.risks.slice(0, 4);
  if (!risks.length) text(s, "None flagged", { x: M + 0.25, y: 2.45, w: half - 0.5, h: 0.4, fontSize: 13, color: WHITE });
  risks.forEach((r, i) => {
    const y = 2.45 + i * 1.02;
    s.addShape(pptx.ShapeType.ellipse, { x: M + 0.27, y: y + 0.07, w: 0.14, h: 0.14, fill: { color: r.severity === "high" ? "FB7185" : "FBBF24" }, line: { color: BG, width: 0 } });
    text(s, r.label, { x: M + 0.55, y, w: half - 0.8, h: 0.3, fontSize: 13, color: WHITE, bold: true });
    text(s, r.detail, { x: M + 0.55, y: y + 0.32, w: half - 0.8, h: 0.6, fontSize: 10.5, color: MUTED });
  });
  const rx2 = M + half + gap;
  card(s, rx2, 1.85, half, 1.6);
  label(s, "Sustainable Development Goals", rx2 + 0.25, 2.02, 5, ACCENT);
  let gx = rx2 + 0.25, gy = 2.4;
  for (const g of brief.sdgs.slice(0, 6)) {
    const t = `SDG ${g.goal} ${g.label}`;
    const w = Math.min(4.2, 0.36 + t.length * 0.085);
    if (gx + w > rx2 + half - 0.2) { gx = rx2 + 0.25; gy += 0.44; }
    gx += chip(s, t, gx, gy, GREEN) + 0.12;
  }
  card(s, rx2, 3.65, half, 3.05);
  label(s, "What gets measured after it is built", rx2 + 0.25, 3.82, 5, ACCENT);
  text(s, brief.monitoring.slice(0, 5).map((t, j, a) => ({ text: t, options: { bullet: { indent: 12 }, breakLine: j < a.length - 1, paraSpaceAfter: 6 } })), { x: rx2 + 0.25, y: 4.2, w: half - 0.5, h: 2.35, fontSize: 12, color: WHITE });

  // 6. Materials and the grid
  if (extras) {
    s = slide("Whole life", "Materials and the grid", "What it is made of, where it goes at end of life, and whether the grid can take it.");
    const third = (W - gap * 2) / 3;
    stat(s, M, 2.4, third, "Materials", `${extras.materialTonnes.toLocaleString("en-SG")} t`, "in the build", true);
    stat(s, M + third + gap, 2.4, third, "Recyclable", `${extras.recyclablePct}%`, "at end of life");
    stat(s, M + (third + gap) * 2, 2.4, third, "Cradle to grave", `${extras.cradleToGraveTonnes} t CO₂`, "build, use and disposal");
    card(s, M, 4.4, W, 1.6);
    label(s, "Grid readiness", M + 0.25, 4.58, 4, ACCENT);
    text(s, extras.gridHeadline, { x: M + 0.25, y: 4.95, w: W - 0.5, h: 0.85, fontSize: 16, color: WHITE, bold: true, valign: "middle" });
  }

  /** The first clause of a long figure, so a row stays on two lines. */
  const lead = (t: string) => { const a = t.split(";")[0].trim(); return a.length > 120 ? `${a.slice(0, a.lastIndexOf(" ", 116))}…` : a; };
  // 7. Checked against measured Singapore data: four to a slide.
  const checks = (calib as any).checks as { metric: string; model: string; measured: string; verdict: string }[];
  const PER_SLIDE = 4;
  const pages = Math.ceil(checks.length / PER_SLIDE);
  for (let p = 0; p < pages; p++) {
    s = slide("Evidence", pages > 1 ? `Checked against measured Singapore data (${p + 1}/${pages})` : "Checked against measured Singapore data", "Each model figure beside the figure measured on the ground.");
    checks.slice(p * PER_SLIDE, (p + 1) * PER_SLIDE).forEach((c, i) => {
      const y = 2.2 + i * 1.16;
      card(s, M, y, W, 1.04);
      text(s, c.metric, { x: M + 0.25, y: y + 0.16, w: 3.3, h: 0.72, fontSize: 14, color: WHITE, bold: true, valign: "middle" });
      label(s, "Model", M + 3.8, y + 0.14, 2);
      text(s, lead(c.model), { x: M + 3.8, y: y + 0.4, w: 3.5, h: 0.56, fontSize: 11, color: ACCENT, bold: true, fit: "shrink" });
      label(s, "Measured", M + 7.6, y + 0.14, 2);
      text(s, lead(c.measured), { x: M + 7.6, y: y + 0.4, w: W - 7.85, h: 0.56, fontSize: 11, color: WHITE, fit: "shrink" });
    });
  }

  await pptx.writeFile({ fileName: `${own ? "HELIOS" : brand.name.replace(/[^A-Za-z0-9]+/g, "_")}_decision_brief.pptx` });
}
