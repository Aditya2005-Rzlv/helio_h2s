// verify-next-a11y.ts — a static accessibility scan of the panel source (components/next, components/food).
// Run: npx tsx scripts/verify-next-a11y.ts            exits non-zero if anything is found outside the allowlist
//      npx tsx scripts/verify-next-a11y.ts --list     also prints every finding
//      npx tsx scripts/verify-next-a11y.ts --root DIR scans DIR/components/... instead (used to count a saved copy)
//
// WHAT THIS IS. Two static passes over the TSX source:
//   1. eslint-plugin-jsx-a11y (already in node_modules, a dependency of eslint-config-next): its
//      recommended rules plus control-has-associated-label, run through the ESLint API with an inline
//      config, so package.json and the project's lint setup are untouched.
//   2. A few checks on the TypeScript syntax tree that the plugin has no rule for, or skips for SVG and
//      table elements: form fields with no label, <canvas> with no text alternative, `outline-none`
//      with no visible focus style in its place, and click handlers on things that are not controls.
//
// WHAT THIS IS NOT. It reads source, not the rendered page. It cannot see computed accessible names,
// focus order, colour contrast, live-region behaviour, or anything behind a prop or a child
// component. axe-core is in node_modules too, but it needs a DOM to run against; a real axe run needs
// a browser driver (for example @axe-core/playwright with playwright) or jsdom, neither of which is
// installed. Passing this scan is not a conformance claim.

import { rovingTarget } from "../lib/next/a11y";
import fs from "fs";
import path from "path";
import ts from "typescript";
import { ESLint } from "eslint";

const args = process.argv.slice(2);
const LIST = args.includes("--list");
const rootArg = args.indexOf("--root");
const ROOT = rootArg >= 0 ? path.resolve(args[rootArg + 1]) : process.cwd();
const DIRS = ["components/next", "components/food"];

interface Finding {
  file: string;
  line: number;
  rule: string;
  message: string;
  source: string;
}

/**
 * Findings that are accepted, each with the reason. Keep this short: a new entry needs a reason a
 * reviewer would accept, and the fix is nearly always cheaper than the entry.
 * `match` is a substring of the source line, so an entry survives line-number changes.
 */
const ALLOW: { file: string; rule: string; match: string; why: string }[] = [
  // (filled in below as ALLOWLIST so the reasons sit next to the entries)
];

const ALLOWLIST: typeof ALLOW = [
  ...ALLOW,
  { file: "components/food/FoodExplorer.tsx", rule: "click-needs-keyboard", match: "onClick={() => setLgd(d.lgd)}", why: "753 map dots would be 753 tab stops; the labelled search box under the map picks any district by keyboard" },
  { file: "components/food/FoodExplorer.tsx", rule: "click-needs-keyboard", match: "onClick={() => setYear(p.year)}", why: "the labelled Year slider above the chart sets the same year, and the chart's label lists every value" },
  { file: "components/food/TriggerPanel.tsx", rule: "click-needs-keyboard", match: "onClick={() => set(s.thresholdPct)}", why: "the labelled threshold slider sets the same value, and a table of the chart's figures follows it" },
  { file: "components/next/IndiaEarlyWarning.tsx", rule: "click-needs-keyboard", match: "onClick={() => onSelect(c.id)}", why: "the 'Choose a cell' select under the map picks any cell by keyboard, with its band in words" },
  { file: "components/next/IndiaEarlyWarning.tsx", rule: "click-needs-keyboard", match: "onClick={() => onDay(i)}", why: "the labelled forecast-day slider under the map sets the same day" },
  { file: "components/next/WarningTriggerPanel.tsx", rule: "click-needs-keyboard", match: "onClick={() => set(s.threshold)}", why: "the labelled threshold slider sets the same value, and the table under the chart offers each threshold as a button" },
  { file: "components/next/TabletopPanel.tsx", rule: "click-needs-keyboard", match: "onClick={pickCorner}", why: "a fallback only: the corner marks are found automatically, and pointing at a spot in a live camera picture has no keyboard equivalent yet" },
  { file: "components/next/ChatEditor.tsx", rule: "jsx-a11y/no-noninteractive-tabindex", match: 'role="log"', why: "a scrolling region must be focusable so that it can be scrolled with the keyboard" },
  { file: "components/next/TalkToCityPanel.tsx", rule: "jsx-a11y/no-noninteractive-tabindex", match: 'role="log"', why: "a scrolling region must be focusable so that it can be scrolled with the keyboard" },
];

/**
 * Files this pass was not allowed to edit because other work was in progress in them. Their findings
 * are printed as pending and do not fail the scan unless --strict is given. Empty this set once the
 * fixes listed for those files have been made.
 */
const PENDING_FILES = new Set(["TalkToCityPanel.tsx", "OutcomeContractPanel.tsx", "BuiltCheckPanel.tsx", "PaidCheckPanel.tsx"]);
const STRICT = process.argv.includes("--strict");

// ---- Pass 1: eslint-plugin-jsx-a11y --------------------------------------------------------------

const HOVER = { hoverInHandlers: ["onMouseOver", "onMouseEnter", "onPointerEnter"], hoverOutHandlers: ["onMouseOut", "onMouseLeave", "onPointerLeave"] };

async function eslintFindings(files: string[]): Promise<Finding[]> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const plugin = require("eslint-plugin-jsx-a11y");
  const recommended: Record<string, unknown> = { ...(plugin.configs?.recommended?.rules ?? {}) };
  const eslint = new ESLint({
    useEslintrc: false,
    cwd: process.cwd(),
    resolvePluginsRelativeTo: process.cwd(),
    // Source comments must not be able to switch a rule off: exceptions live in ALLOWLIST, with a reason.
    allowInlineConfig: false,
    overrideConfig: {
      parser: "@typescript-eslint/parser",
      parserOptions: { ecmaVersion: 2022, sourceType: "module", ecmaFeatures: { jsx: true } },
      plugins: ["jsx-a11y"],
      rules: {
        ...(recommended as Record<string, "error">),
        // Buttons, links and other controls with no accessible name (icon-only buttons with no aria-label).
        "jsx-a11y/control-has-associated-label": ["error", { ignoreElements: ["audio", "canvas", "embed", "input", "textarea", "select", "option", "tr", "td", "th", "video"], depth: 6 }],
        "jsx-a11y/mouse-events-have-key-events": ["error", HOVER],
        "jsx-a11y/tabindex-no-positive": "error",
        // autoFocus inside a dialog that the user has just opened is the expected behaviour.
        "jsx-a11y/no-autofocus": "off",
        // Click handlers on things that are not controls are checked in pass 2 instead (click-needs-keyboard):
        // the plugin's rules skip SVG elements and table rows, where this code base has most of them.
        "jsx-a11y/click-events-have-key-events": "off",
        "jsx-a11y/no-static-element-interactions": "off",
        "jsx-a11y/no-noninteractive-element-interactions": "off",
      },
    } as ESLint.Options["overrideConfig"],
  });
  const out: Finding[] = [];
  for (const r of await eslint.lintFiles(files)) {
    const lines = (r.source ?? fs.readFileSync(r.filePath, "utf8")).split("\n");
    for (const m of r.messages) {
      out.push({ file: path.relative(ROOT, r.filePath), line: m.line ?? 0, rule: m.ruleId ?? "parse-error", message: m.message, source: (lines[(m.line ?? 1) - 1] ?? "").trim() });
    }
  }
  return out;
}

// ---- Pass 2: checks on the syntax tree ----------------------------------------------------------

const attr = (el: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined =>
  el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
const attrText = (a: ts.JsxAttribute | undefined): string | null => {
  if (!a) return null;
  if (!a.initializer) return "";
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  return a.initializer.getText();
};
const tagOf = (el: ts.JsxOpeningLikeElement) => el.tagName.getText();
const NATIVE_CONTROLS = new Set(["button", "input", "select", "textarea", "summary", "label", "option", "details"]);
const hasSpread = (el: ts.JsxOpeningLikeElement) => el.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p));

function customFindings(file: string): Finding[] {
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split("\n");
  const out: Finding[] = [];
  const add = (node: ts.Node, rule: string, message: string) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    out.push({ file: path.relative(ROOT, file), line, rule, message, source: (lines[line - 1] ?? "").trim() });
  };
  // ids that some <label htmlFor="…"> in this file points at
  const labelled = new Set<string>();
  const collect = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && tagOf(n) === "label") {
      const f = attrText(attr(n, "htmlFor"));
      if (f) labelled.add(f);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const insideLabel = (n: ts.Node): boolean => {
    for (let p = n.parent; p; p = p.parent) if (ts.isJsxElement(p) && tagOf(p.openingElement) === "label") return true;
    return false;
  };

  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = tagOf(n);
      if (tag === "input" || tag === "select" || tag === "textarea") {
        const type = attrText(attr(n, "type"));
        const hidden = type === "hidden" || attr(n, "hidden") !== undefined || attrText(attr(n, "aria-hidden")) === "true" || attrText(attr(n, "aria-hidden")) === "";
        const id = attrText(attr(n, "id"));
        const named = attr(n, "aria-label") || attr(n, "aria-labelledby") || (id !== null && labelled.has(id)) || insideLabel(n) || hasSpread(n);
        // A placeholder or a title is not a label: a placeholder disappears on typing and neither is announced reliably.
        if (!hidden && !named) add(n, "field-has-label", `<${tag}> has no label (no <label>, aria-label or aria-labelledby)`);
      }
      if (tag === "canvas") {
        const self = ts.isJsxSelfClosingElement(n);
        const fallback = !self && ts.isJsxElement(n.parent) && n.parent.children.some((c) => !ts.isJsxText(c) || c.getText().trim().length > 0);
        const ok = attr(n, "aria-label") || attr(n, "aria-labelledby") || attr(n, "aria-hidden") || attr(n, "aria-describedby") || fallback || hasSpread(n);
        if (!ok) add(n, "canvas-has-alternative", "<canvas> has no text alternative (aria-label with role=\"img\", fallback content, or aria-hidden when the same content is given as text next to it)");
      }
      // A click handler on something that is not a control: a keyboard user cannot reach or press it
      // unless it has a role, a place in the Tab order and a key handler.
      if (/^[a-z]/.test(tag) && attr(n, "onClick") && !NATIVE_CONTROLS.has(tag) && !(tag === "a" && attr(n, "href"))) {
        const keyboard = attr(n, "role") && attr(n, "tabIndex") && (attr(n, "onKeyDown") || attr(n, "onKeyUp") || attr(n, "onKeyPress"));
        // A row or card that is clickable as a whole is fine when a real control inside it does the same thing.
        let inner = false;
        if (ts.isJsxOpeningElement(n)) {
          const look = (c: ts.Node) => {
            if ((ts.isJsxOpeningElement(c) || ts.isJsxSelfClosingElement(c)) && c !== n && (tagOf(c) === "button" || tagOf(c) === "a") && attr(c, "onClick")) inner = true;
            if (!inner) ts.forEachChild(c, look);
          };
          look(n.parent);
        }
        if (!keyboard && !inner && !hasSpread(n)) add(n, "click-needs-keyboard", `<${tag} onClick> is not a control: it needs role, tabIndex and a key handler, or the same action must be offered by a real control`);
      }
    }
    // Class strings wherever they are written: in a className, or in a constant used as one.
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
      const c = n.getText();
      if (/(^|[\s"'`:])outline-none\b/.test(c) && !/focus-visible:(ring|outline|border)|focus:(ring|outline)-|focus-within:(ring|outline)/.test(c)) {
        add(n, "focus-visible-replaced", "outline-none removes the focus ring and nothing clearly visible replaces it (add focus-visible:ring-* or focus-visible:outline-*)");
      }
      if (ts.isTemplateExpression(n)) return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

// ---- Run -----------------------------------------------------------------------------------------

async function main() {
  const files = DIRS.flatMap((d) => {
    const dir = path.join(ROOT, d);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".tsx")).sort().map((f) => path.join(dir, f)) : [];
  });
  if (!files.length) {
    console.log(`No .tsx files under ${DIRS.join(", ")} in ${ROOT}`);
    process.exit(1);
  }
  const all = [...(await eslintFindings(files)), ...files.flatMap(customFindings)].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));

  const used = new Set<number>();
  const allowed: Finding[] = [];
  const open: Finding[] = [];
  for (const f of all) {
    const k = ALLOWLIST.findIndex((a) => f.file.endsWith(a.file) && a.rule === f.rule && f.source.includes(a.match));
    if (k >= 0) {
      used.add(k);
      allowed.push(f);
    } else open.push(f);
  }

  const byRule = new Map<string, number>();
  for (const f of open) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1);
  const byFile = new Map<string, number>();
  for (const f of open) byFile.set(f.file, (byFile.get(f.file) ?? 0) + 1);

  console.log(`Static accessibility scan: ${files.length} files under ${DIRS.join(", ")}`);
  console.log(`Findings: ${open.length} open, ${allowed.length} allowlisted (${ALLOWLIST.length} allowlist ${ALLOWLIST.length === 1 ? "entry" : "entries"})`);
  if (byRule.size) {
    console.log("\nBy rule:");
    for (const [rule, n] of [...byRule].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${rule}`);
    console.log("\nBy file:");
    for (const [file, n] of [...byFile].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${file}`);
  }
  if (LIST || (open.length > 0 && open.length <= 40)) {
    console.log("\nOpen findings:");
    for (const f of open) console.log(`  ${f.file}:${f.line}  [${f.rule}]  ${f.message}\n      ${f.source.slice(0, 160)}`);
  }
  if (allowed.length) {
    console.log("\nAllowlisted:");
    for (const a of ALLOWLIST) console.log(`  ${a.file}  [${a.rule}]  "${a.match}"\n      why: ${a.why}`);
  }
  const stale = ALLOWLIST.filter((_, i) => !used.has(i));
  if (stale.length) {
    console.log("\nAllowlist entries that match nothing (remove them):");
    for (const a of stale) console.log(`  ${a.file}  [${a.rule}]  "${a.match}"`);
  }
  const MAX_ALLOW = 12;
  if (ALLOWLIST.length > MAX_ALLOW) console.log(`\nThe allowlist has ${ALLOWLIST.length} entries; the limit is ${MAX_ALLOW}.`);
  if (ALLOWLIST.some((a) => a.why.trim().length < 20)) console.log("\nEvery allowlist entry needs a real reason.");

  const pending = STRICT ? [] : open.filter((f) => PENDING_FILES.has(path.basename(f.file)));
  const mine = open.length - pending.length;
  if (pending.length) console.log(`\n${pending.length} of the open findings are in files this pass could not edit (${[...PENDING_FILES].join(", ")}). They are pending, not accepted; --strict makes them fail.`);
  // The tab-strip key rule (pure part of lib/next/a11y.ts).
  const ids = ["a", "b", "c"] as const;
  const keyChecks: [string, boolean][] = [
    ["Right moves to the next tab", rovingTarget("ArrowRight", ids, "a") === "b"],
    ["Right wraps from the last tab to the first", rovingTarget("ArrowRight", ids, "c") === "a"],
    ["Left wraps from the first tab to the last", rovingTarget("ArrowLeft", ids, "a") === "c"],
    ["Home and End jump to the ends", rovingTarget("Home", ids, "b") === "a" && rovingTarget("End", ids, "b") === "c"],
    ["Up and Down are used only by a vertical strip", rovingTarget("ArrowDown", ids, "a") === null && rovingTarget("ArrowDown", ids, "a", "vertical") === "b"],
    ["other keys are left alone", rovingTarget("Tab", ids, "a") === null && rovingTarget("x", ids, "a") === null],
  ];
  console.log("\nTab-strip keys:");
  for (const [name, ok] of keyChecks) console.log(`  ${ok ? "✓" : "✗"} ${name}`);
  const keysFail = keyChecks.some(([, ok]) => !ok);
  const fail = keysFail || mine > 0 || stale.length > 0 || ALLOWLIST.length > MAX_ALLOW || ALLOWLIST.some((a) => a.why.trim().length < 20);
  console.log(`\n${fail ? "FAIL" : "PASS"}: ${open.length} open findings${pending.length ? ` (${pending.length} pending in files not editable in this pass)` : ""}.`);
  console.log("This is a source scan against mechanical rules. It is not an audit of the rendered page and not a conformance claim.");
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
