// Funding form agent: reading a form and typing into it.
//
// Nothing here knows any particular form. readForm walks a document and returns what a person would
// see: each control's question, its type, its choices and its limits. setField writes one value the
// way a browser does when a person types, then reports back what the control now holds.

export type FieldType = "text" | "number" | "date" | "email" | "tel" | "url" | "select" | "radio" | "checkbox" | "textarea" | "file" | "other";

export interface FormField {
  /** Stable within one reading: also written on the control as data-agent-key. */
  key: string;
  name: string;
  label: string;
  type: FieldType;
  /** The heading or legend the control sits under. */
  section: string;
  required: boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  hint?: string;
}

export interface FormReading {
  title: string;
  fields: FormField[];
  /** The text on the button that would send the form, when there is one. The agent never presses it. */
  submitLabel: string | null;
}

export const KEY_ATTR = "data-agent-key";
export const MAX_FIELDS = 80;

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").replace(/\s*\*+\s*$/, "").replace(/[:：]\s*$/, "").trim();
const num = (s: string | null) => (s !== null && s !== "" && Number.isFinite(Number(s)) ? Number(s) : undefined);

const INPUT_TYPES: Record<string, FieldType> = { text: "text", search: "text", number: "number", range: "number", date: "date", email: "email", tel: "tel", url: "url", checkbox: "checkbox", radio: "radio", file: "file" };
const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "password"]);

/** The text of an element without the text of any form control inside it. */
function ownText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll("input, select, textarea, button, .hint, [data-hint]").forEach((n) => n.remove());
  return clean(copy.textContent);
}

function labelFor(el: Element, doc: Document): string {
  const id = el.getAttribute("id");
  if (id) {
    const byFor = Array.from(doc.querySelectorAll("label")).find((l) => l.getAttribute("for") === id);
    if (byFor && ownText(byFor)) return ownText(byFor);
  }
  const wrap = el.closest("label");
  if (wrap && ownText(wrap)) return ownText(wrap);
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const text = clean(by.split(/\s+/).map((i) => doc.getElementById(i)?.textContent ?? "").join(" "));
    if (text) return text;
  }
  if (clean(el.getAttribute("aria-label"))) return clean(el.getAttribute("aria-label"));
  // A table row: the question is in the cell before the control's cell.
  const cell = el.closest("td, th");
  const before = cell?.previousElementSibling;
  if (before && clean(before.textContent)) return clean(before.textContent);
  if (clean(el.getAttribute("placeholder"))) return clean(el.getAttribute("placeholder"));
  if (clean(el.getAttribute("title"))) return clean(el.getAttribute("title"));
  return clean((el.getAttribute("name") ?? "").replace(/[_\-.[\]]+/g, " "));
}

function sectionOf(el: Element): string {
  for (let p: Element | null = el.parentElement; p; p = p.parentElement) {
    const h = Array.from(p.children).find((c) => /^H[1-6]$/.test(c.tagName));
    if (h && clean(h.textContent)) return clean(h.textContent);
  }
  return "";
}

function hintOf(el: Element, doc: Document): string | undefined {
  const by = el.getAttribute("aria-describedby");
  const described = by ? clean(by.split(/\s+/).map((i) => doc.getElementById(i)?.textContent ?? "").join(" ")) : "";
  const near = clean(el.parentElement?.querySelector(".hint, [data-hint], small")?.textContent);
  const out = described || near;
  return out ? out.slice(0, 200) : undefined;
}

/** Read every control a person could fill in. Marks each with data-agent-key so it can be found again. */
export function readForm(doc: Document): FormReading {
  const fields: FormField[] = [];
  const radios = new Map<string, FormField>();
  const controls = Array.from(doc.querySelectorAll("input, select, textarea"));
  for (const el of controls) {
    if (fields.length >= MAX_FIELDS) break;
    const tag = el.tagName.toLowerCase();
    const rawType = (el.getAttribute("type") ?? "text").toLowerCase();
    if (tag === "input" && SKIP_TYPES.has(rawType)) continue;
    if (el.hasAttribute("disabled") || el.hasAttribute("readonly")) continue;
    const name = el.getAttribute("name") ?? "";
    const type: FieldType = tag === "select" ? "select" : tag === "textarea" ? "textarea" : INPUT_TYPES[rawType] ?? "other";

    if (type === "radio") {
      const group = name || `radio-${fields.length}`;
      const choice = { value: el.getAttribute("value") ?? "on", label: labelFor(el, doc) || (el.getAttribute("value") ?? "") };
      const have = radios.get(group);
      if (have) {
        have.options!.push(choice);
        have.required = have.required || el.hasAttribute("required");
        el.setAttribute(KEY_ATTR, have.key);
        continue;
      }
      const legend = clean(el.closest("fieldset")?.querySelector("legend")?.textContent);
      const f: FormField = { key: `f${fields.length}`, name, label: legend || clean(group.replace(/[_\-.]+/g, " ")), type, section: sectionOf(el), required: el.hasAttribute("required"), options: [choice] };
      radios.set(group, f);
      el.setAttribute(KEY_ATTR, f.key);
      fields.push(f);
      continue;
    }

    const f: FormField = { key: `f${fields.length}`, name, label: labelFor(el, doc), type, section: sectionOf(el), required: el.hasAttribute("required") || el.getAttribute("aria-required") === "true" };
    if (type === "select") {
      f.options = Array.from(el.querySelectorAll("option"))
        .map((o) => ({ value: o.getAttribute("value") ?? clean(o.textContent), label: clean(o.textContent) }))
        .filter((o) => o.value !== "")
        .slice(0, 60);
    }
    const min = num(el.getAttribute("min")), max = num(el.getAttribute("max")), step = num(el.getAttribute("step")), maxLength = num(el.getAttribute("maxlength"));
    if (min !== undefined) f.min = min;
    if (max !== undefined) f.max = max;
    if (step !== undefined) f.step = step;
    if (maxLength !== undefined && maxLength > 0) f.maxLength = maxLength;
    const hint = hintOf(el, doc);
    if (hint && hint !== f.label) f.hint = hint;
    el.setAttribute(KEY_ATTR, f.key);
    fields.push(f);
  }
  const submit = doc.querySelector('button[type="submit"], input[type="submit"], form button:not([type])');
  return {
    title: clean(doc.querySelector("h1")?.textContent) || clean(doc.title) || "Form",
    fields,
    submitLabel: submit ? clean(submit.textContent) || clean(submit.getAttribute("value")) || "Submit" : null,
  };
}

export const controlsOf = (doc: Document, key: string): Element[] => Array.from(doc.querySelectorAll(`[${KEY_ATTR}="${key}"]`));

export type SetResult = { ok: true; reported: string } | { ok: false; reason: string };

/** What the control holds now, read from the document. */
export function reportField(doc: Document, field: Pick<FormField, "key" | "type">): string {
  const els = controlsOf(doc, field.key) as HTMLInputElement[];
  if (field.type === "radio") return els.find((e) => e.checked)?.value ?? "";
  if (field.type === "checkbox") return els[0]?.checked ? "checked" : "";
  return els[0]?.value ?? "";
}

/**
 * Write `value` (or the first `chars` characters of it) into the control, firing the events a
 * person's typing fires, and say what the control reports. Files and tick boxes are never set.
 */
export function setField(doc: Document, field: Pick<FormField, "key" | "type">, value: string, chars?: number): SetResult {
  const els = controlsOf(doc, field.key);
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!els.length || !win) return { ok: false, reason: "the field is no longer on the page" };
  if (field.type === "file" || field.type === "checkbox") return { ok: false, reason: "left for a person" };
  const fire = (el: Element, ...names: string[]) => names.forEach((n) => el.dispatchEvent(new win.Event(n, { bubbles: true })));

  if (field.type === "radio") {
    const pick = (els as HTMLInputElement[]).find((e) => e.value === value);
    if (!pick) return { ok: false, reason: "that choice is not offered" };
    pick.checked = true;
    fire(pick, "input", "change");
    return { ok: true, reported: reportField(doc, field) };
  }
  const el = els[0] as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  if (field.type === "select") {
    if (!Array.from((el as HTMLSelectElement).options).some((o) => o.value === value)) return { ok: false, reason: "that choice is not offered" };
    el.value = value;
    fire(el, "input", "change");
    return { ok: true, reported: el.value };
  }
  const text = chars === undefined ? value : value.slice(0, chars);
  // Frameworks that track input values patch the element's own setter; the prototype's is the browser's.
  const proto = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, text);
  else el.value = text;
  fire(el, "input");
  if (chars === undefined || chars >= value.length) {
    fire(el, "change");
    const bad = typeof el.checkValidity === "function" && !el.checkValidity();
    if (bad) return { ok: false, reason: (el as HTMLInputElement).validationMessage || "the form refused the value" };
  }
  return { ok: true, reported: el.value };
}
