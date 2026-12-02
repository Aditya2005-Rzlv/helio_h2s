// Classic baseline reader for the plan chat: no network, no model download, no dependencies.
// TF-IDF features and three small linear models choose the tool, the change kind and the event;
// rules fill the remaining arguments (places, target, year, length, factor) from the words.
//
// The model file (data/next/intent_baseline.json) is trained and exported by
// ml/chat-intent/baseline.py. This file mirrors ml/chat-intent/intent_core.py step for step;
// scripts/verify-next-intent.ts checks that the two give the same calls. Change both together.
//
// It only CHOOSES calls, like the keyword reader and the language model: the caller still runs
// them through runCalls in ./chat, which finds places, validates and refuses.

import bundled from "../../data/next/intent_baseline.json";

export interface IntentCall {
  name: string;
  args: Record<string, any>;
}

export interface IntentGuess {
  calls: IntentCall[];
  /** Lowest model probability over the clauses of the instruction (0–1). Low means "ask a better reader". */
  confidence: number;
}

interface LinearModel {
  classes: string[];
  features: string[];
  idf: number[];
  weights: number[][];
  bias: number[];
  scale: number;
}

export interface IntentModel {
  rules: Record<string, any>;
  kindWords: [string, string[]][];
  kindCaps: string[];
  defaultShape: Record<string, string>;
  models: Record<string, LinearModel>;
}

const YEAR_SRC = "(?<![0-9a-z])(20[2-4]\\d)(?![0-9a-z])";
const YEAR_TAIL = "20[2-4]\\d(?![0-9a-z])";
const alt = (words: string[]) => words.join("|");
const num = (x: number) => Math.round(x * 1e6) / 1e6;
const normAlnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const afterFirstWord = (s: string) => {
  const i = s.indexOf(" ");
  return i >= 0 ? s.slice(i + 1) : "";
};

/** Tokens the features are built from: years and numbers become placeholders. */
function featureText(low: string): string[] {
  const t = low
    .replace(new RegExp(YEAR_SRC, "g"), " yearnum ")
    .replace(/\d+(?:\.\d+)?/g, " num ")
    .replace(/%/g, " pct ")
    .replace(/[^a-z]+/g, " ")
    .trim();
  return t ? t.split(" ") : [];
}

/** Feature counts: word unigrams and bigrams, character 2–4 grams within padded words, plan features. */
function ngrams(tokens: string[], extra: string[]): Map<string, number> {
  const c = new Map<string, number>();
  const add = (k: string) => c.set(k, (c.get(k) ?? 0) + 1);
  tokens.forEach((w, i) => {
    add(w);
    if (i + 1 < tokens.length) add(`${w} ${tokens[i + 1]}`);
    const p = ` ${w} `;
    for (const n of [2, 3, 4]) for (let j = 0; j + n <= p.length; j++) add(`#${p.slice(j, j + n)}`);
  });
  extra.forEach(add);
  return c;
}

export function createIntentPredictor(model: IntentModel) {
  const r = model.rules;
  const u: string = r.units;
  const models = Object.fromEntries(
    Object.entries(model.models).map(([name, md]) => [name, { ...md, index: new Map(md.features.map((f, i) => [f, i] as [string, number])) }])
  );
  const kindRes = model.kindWords.map(([kind, words]) => [kind, words.map((w) => new RegExp(`(?<![a-z])${w.replace(/[-\s]/g, "[-\\s]?")}s?(?![a-z])`))] as [string, RegExp[]]);
  const caps = new Set(model.kindCaps);
  const verb = (key: string) => new RegExp(`(?:^|\\s)(${alt(r[key])})\\s+(.+)$`);

  const reYear = new RegExp(YEAR_SRC);
  const reSplit = new RegExp(`\\s*(?:;|\\.\\s+|,?\\s*\\band then\\b|,?\\s*\\bthen\\b|,?\\s*\\bafter that\\b|,?\\s+and\\s+(?=(?:also\\s+)?(?:${alt(r.splitVerbs)})\\b))\\s*`, "i");
  const reLead = new RegExp(`^(?:(?:${alt(r.lead)})[\\s,]+)+`);
  const reTrailP = /[\s,.!?]+$/;
  const reTrailW = new RegExp(`(?:^|[\\s,]+)(?:${alt(r.trail)})$`);
  const reYearPhrase = new RegExp(`(?:^|\\s+)(?:(?:${alt(r.yearLead)})\\s+)?${YEAR_TAIL}\\s*,?`);
  const reLen = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${u})(?![a-z0-9])`);
  const reLenPhrase = new RegExp(`(?:\\s+(?:that is|about|around|of))?\\s*\\d+(?:\\.\\d+)?\\s*(?:${u})(?![a-z0-9])(?:\\s+(?:long|in length|of)(?![a-z]))?`);
  const reFromTo = /(?:^|\s)(?:from|between)\s+(.+?)\s+(?:to|and)\s+(.+?)(?:\s*,|$)/;
  const reSelected = new RegExp(`(?:^|\\s)(?:${alt(r.selected)})(?=\\s|,|$)`);
  const reWhere = new RegExp(`(?:^|\\s)(?:${alt(r.wherePreps)})\\s+(.+?)(?:\\s*,|$)`);
  const reZone = new RegExp(`(?<![a-z])(?:${r.zoneWords})(?![a-z])`);
  const reDet = new RegExp(`(?<![a-z])(?:${r.determiners})(?![a-z])`);
  const reRemove = verb("removeVerbs"), reMove = verb("moveVerbs"), reResize = verb("resizeVerbs"), reTiming = verb("timingVerbs"), reView = verb("viewVerbs");
  const reViewBare = new RegExp(`(?:^|\\s)(${alt(r.viewVerbs)})$`);
  const reRename = new RegExp(`(?:^|\\s)(?:${alt(r.renameVerbs)})\\s+(.+?)\\s+(?:to|as)\\s+(.+)$`);
  const reMoveDist = new RegExp(`^(.+?)\\s+(\\d+(?:\\.\\d+)?)\\s*(${u})\\s+(?:to the |further |more )?(north|south|east|west)$`);
  const reMoveDist2 = new RegExp(`^(.+?)\\s+(north|south|east|west)\\s+by\\s+(\\d+(?:\\.\\d+)?)\\s*(${u})$`);
  const reMoveTo = new RegExp(`^(.+?)\\s+(?:${alt(r.movePreps)})\\s+(.+)$`);
  const reResizeCut = /\s+(?:to|by|in half|twice|double|half|as|a bit|slightly|much|longer|shorter|bigger|smaller|larger|long)(?![a-z])|\s+\d/;
  const reTimingCut = new RegExp(`\\s+(?:${alt(r.timingPreps)})\\s+${YEAR_TAIL}`);
  const reTimes = /(\d+(?:\.\d+)?)\s*(?:times|x)(?![a-z])/;
  const rePct = /(\d+(?:\.\d+)?)\s*%\s*(longer|bigger|larger|shorter|smaller)/;
  const reViewYear = new RegExp(`(?:^|\\s+)(?:(?:in|at)\\s+)?${YEAR_TAIL}`);
  const metres = (n: string, unit: string) => parseFloat(n) * (unit.startsWith("k") ? 1000 : 1);

  /** Port of kindsInText in ./chat: most specific phrase first; matched words are consumed. */
  function kindsInText(text: string): string[] {
    let t = ` ${normAlnum(text)} `;
    const out: string[] = [];
    for (const [kind, res] of kindRes)
      for (const re of res)
        if (re.test(t)) {
          if (!out.includes(kind)) out.push(kind);
          t = t.replace(re, " ");
        }
    return out;
  }

  /** Best class and its probability (softmax over the linear scores). */
  function classify(name: string, counts: Map<string, number>): [string, number] {
    const md = models[name];
    const vals: [number, number][] = [];
    for (const f of [...counts.keys()].sort()) {
      const i = md.index.get(f);
      if (i !== undefined) vals.push([i, (1 + Math.log(counts.get(f)!)) * md.idf[i]]);
    }
    let sq = 0;
    for (const [, v] of vals) sq += v * v;
    const norm = Math.sqrt(sq) || 1;
    let best = 0, bestS = -Infinity;
    const scores: number[] = [];
    for (let c = 0; c < md.classes.length; c++) {
      const w = md.weights[c];
      let s = 0;
      for (const [i, v] of vals) s += w[i] * v;
      s = md.bias[c] + s / (norm * md.scale);
      scores.push(s);
      if (s > bestS) [best, bestS] = [c, s];
    }
    let z = 0;
    for (const x of scores) z += Math.exp(x - bestS);
    return [md.classes[best], 1 / z];
  }

  /** Does the clause point at something already in the plan ("the bus stop")? */
  function planFeatures(s: string, tokens: string[], changes: { label: string; kind: string }[]): string[] {
    const det = reDet.test(s);
    let hit = false;
    if (changes.length) {
      const padded = ` ${normAlnum(s)} `;
      for (const c of changes) {
        const lab = normAlnum(String(c.label ?? ""));
        const i = lab ? padded.indexOf(` ${lab} `) : -1;
        if (i >= 0) {
          const before = padded.slice(0, i).split(" ");
          if (!r.notExisting.includes(before[before.length - 1])) hit = true;
        }
      }
      if (!hit && det) {
        const planKinds = new Set(changes.map((c) => String(c.kind ?? "")));
        hit = kindsInText(s).some((k) => planKinds.has(k));
      }
    }
    const tag = hit ? "zzplanhit" : det ? "zzplanmiss" : "zzplannone";
    return [tag, `${tag}|${tokens[0] ?? ""}`, `${tag}|${tokens.includes("yearnum") ? "year" : "noyear"}`];
  }

  function split(text: string): string[] {
    return text.replace(/[“”"]/g, "").replace(/\s+/g, " ").trim().split(reSplit).map((c) => (c ?? "").trim()).filter(Boolean);
  }

  /** Drop polite openers and closers. Returns [lower-case text, the same span as typed]. */
  function strip(rawIn: string): [string, string] {
    const low = rawIn.toLowerCase();
    const raw = low.length === rawIn.length ? rawIn : low;
    let a = 0, b = low.length;
    for (;;) {
      const seg = low.slice(a, b);
      let m = reTrailP.exec(seg);
      if (m) {
        b = a + m.index;
        continue;
      }
      m = reTrailW.exec(seg);
      if (m && m.index > 0) {
        b = a + m.index;
        continue;
      }
      m = reLead.exec(seg);
      if (m && m[0].length < seg.length) {
        a += m[0].length;
        continue;
      }
      break;
    }
    return [low.slice(a, b), raw.slice(a, b)];
  }

  function predictClause(clause: string, changes: { label: string; kind: string }[]): [IntentCall | null, number] {
    const low = clause.toLowerCase();
    const tokens = featureText(low);
    const counts = ngrams(tokens, planFeatures(low, tokens, changes));
    const [tool, toolP] = classify("tool", counts);
    let conf = toolP;
    if (tool === "none") return [null, conf];
    const [s, raw] = strip(clause);
    const ym = reYear.exec(s);
    const year = ym ? parseInt(ym[1], 10) : null;
    const args: Record<string, any> = {};
    const has = (rx: string) => new RegExp(`(?<![a-z])(?:${rx})(?![a-z])`).test(s);
    const cutAt = (text: string, m: RegExpExecArray) => `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;

    if (tool === "add_change") {
      const [k, kindP] = classify("kind", counts);
      let kind = k;
      conf = Math.min(conf, kindP);
      let t = year !== null ? s.replace(reYearPhrase, " ").trim() : s;
      const lm = reLen.exec(t);
      let length: number | null = null;
      if (lm) {
        length = metres(lm[1], lm[2]);
        t = t.replace(reLenPhrase, " ").replace(/\s+/g, " ").trim();
      }
      let place: Record<string, string> = {};
      let rest = t;
      let m = reFromTo.exec(t);
      if (m) {
        place = { from: m[1].trim(), to: m[2].trim() };
        rest = cutAt(t, m);
      } else if ((m = reSelected.exec(t))) {
        place = { where: "selected" };
        rest = cutAt(t, m);
      } else if ((m = reWhere.exec(t)) && m[1].trim()) {
        place = { where: m[1].trim() };
        rest = cutAt(t, m);
      }
      const found = kindsInText(rest).filter((x) => caps.has(x));
      let also: string[] = [];
      if (caps.has(kind) && found.length >= 2) [kind, also] = [found[0], found.slice(1)];
      args.kind = kind;
      if (also.length) args.also = also;
      if (place.where !== undefined) args.where = place.where;
      if (place.from !== undefined) {
        args.from = place.from;
        args.to = place.to;
      }
      if (reZone.test(rest) && (model.defaultShape[kind] ?? "point") !== "point") args.shape = "zone";
      if (length !== null && place.from === undefined) args.lengthM = num(length);
      if (year !== null) args.builtYear = year;
    } else if (tool === "remove_change") {
      const m = reRemove.exec(s);
      args.target = (m ? m[2] : afterFirstWord(s)).trim();
    } else if (tool === "move_change") {
      const m = reMove.exec(s);
      const rest = (m ? m[2] : afterFirstWord(s)).trim();
      const d = reMoveDist.exec(rest);
      const d2 = d ? null : reMoveDist2.exec(rest);
      if (d || d2) {
        const [target, n, unit, way] = d ? [d[1], d[2], d[3], d[4]] : [d2![1], d2![3], d2![4], d2![2]];
        const dist = metres(n, unit);
        args.target = target.trim();
        if (way === "north" || way === "south") args.northM = num(way === "north" ? dist : -dist);
        else args.eastM = num(way === "east" ? dist : -dist);
      } else {
        const mt = reMoveTo.exec(rest);
        if (mt) {
          args.target = mt[1].trim();
          args.to = mt[2].trim();
        } else args.target = rest;
      }
    } else if (tool === "resize_change") {
      const m = reResize.exec(s);
      const v = m ? m[1] : "";
      const rest = (m ? m[2] : afterFirstWord(s)).trim().replace(/^(?:the length of|the size of)\s+/, "");
      const cut = reResizeCut.exec(rest);
      args.target = (cut ? rest.slice(0, cut.index) : rest).trim() || "it";
      const times = reTimes.exec(s), pct = rePct.exec(s), lm = reLen.exec(s);
      if (times) args.factor = num(parseFloat(times[1]));
      else if (has("twice|double")) args.factor = 2;
      else if (has("triple")) args.factor = 3;
      else if (has("half|halve")) args.factor = 0.5;
      else if (pct) {
        const p = parseFloat(pct[1]) / 100;
        args.factor = num(["longer", "bigger", "larger"].includes(pct[2]) ? 1 + p : 1 - p);
      } else if (lm && has("by")) args.extendByM = num(r.shrinkVerbs.includes(v) ? -metres(lm[1], lm[2]) : metres(lm[1], lm[2]));
      else if (lm) args.lengthM = num(metres(lm[1], lm[2]));
      else if (has("longer|bigger|larger")) args.factor = 1.5;
      else if (has("shorter|smaller")) args.factor = 0.67;
      else if (r.growBare.includes(v)) args.factor = 1.5;
      else if (r.shrinkBare.includes(v)) args.factor = 0.67;
    } else if (tool === "update_change") {
      const m = reRename.exec(s);
      if (m) {
        args.target = m[1].trim();
        args.label = raw.slice(raw.length - m[2].length).trim();
      } else {
        const mt = reTiming.exec(s);
        const rest = (mt ? mt[2] : afterFirstWord(s)).trim();
        const cut = reTimingCut.exec(rest);
        args.target = (cut ? rest.slice(0, cut.index) : rest.replace(reViewYear, "")).trim() || "it";
        if (year !== null) args.builtYear = year;
      }
    } else if (tool === "add_shock" || tool === "remove_shock") {
      const [type, shockP] = classify("shock", counts);
      args.type = type;
      conf = Math.min(conf, shockP);
      if (tool === "add_shock" && year !== null) args.startYear = year;
    } else if (tool === "set_view") {
      const m = reView.exec(s);
      const rest = (m ? m[2] : reViewBare.test(s) ? "" : afterFirstWord(s)).replace(reViewYear, "").trim();
      if (year !== null) args.year = year;
      if (rest) args.lookAt = rest;
    }
    return [{ name: tool, args }, conf];
  }

  return {
    /** Read one instruction. `changes` are the plan's changes (label and kind), as for the keyword reader. */
    predict(text: string, changes: { label: string; kind: string }[] = []): IntentGuess {
      const calls: IntentCall[] = [];
      let confidence = 1;
      for (const clause of split(text).slice(0, 8)) {
        const [call, c] = predictClause(clause, changes);
        confidence = Math.min(confidence, c);
        if (call) calls.push(call);
      }
      return { calls, confidence };
    },
  };
}

let shared: ReturnType<typeof createIntentPredictor> | null = null;

/** Read one instruction with the bundled model. The first call builds the predictor. */
export function predictIntent(text: string, changes: { label: string; kind: string }[] = []): IntentGuess {
  shared ??= createIntentPredictor(bundled as unknown as IntentModel);
  return shared.predict(text, changes);
}
