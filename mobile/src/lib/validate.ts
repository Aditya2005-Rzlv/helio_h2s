// Small runtime validators for server responses. Each validator takes an unknown value and
// either returns it typed or throws a ValidationError that names the field that was wrong.
// Unknown extra fields are ignored, so the server can add fields without breaking the app.

export class ValidationError extends Error {
  readonly path: string;
  constructor(path: string, expected: string, got: unknown) {
    super(`${path || "response"}: expected ${expected}, got ${describe(got)}`);
    this.name = "ValidationError";
    this.path = path;
  }
}

function describe(x: unknown): string {
  if (x === null) return "null";
  if (Array.isArray(x)) return "a list";
  return typeof x === "object" ? "an object" : typeof x;
}

export type Validator<T> = (x: unknown, path?: string) => T;
export type Infer<V> = V extends Validator<infer T> ? T : never;

export const str: Validator<string> = (x, path = "") => {
  if (typeof x !== "string") throw new ValidationError(path, "text", x);
  return x;
};

export const num: Validator<number> = (x, path = "") => {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new ValidationError(path, "a number", x);
  return x;
};

export const bool: Validator<boolean> = (x, path = "") => {
  if (typeof x !== "boolean") throw new ValidationError(path, "true or false", x);
  return x;
};

export const unknown: Validator<unknown> = (x) => x;

/** Accepts a missing field (undefined) and returns undefined for it. */
export const optional = <T>(v: Validator<T>): Validator<T | undefined> => (x, path = "") => (x === undefined ? undefined : v(x, path));

/** Accepts null or a missing field, and returns null for both. */
export const nullable = <T>(v: Validator<T>): Validator<T | null> => (x, path = "") => (x === null || x === undefined ? null : v(x, path));

export const oneOf = <const T extends readonly string[]>(values: T): Validator<T[number]> => (x, path = "") => {
  if (typeof x !== "string" || !values.includes(x)) throw new ValidationError(path, `one of ${values.join(", ")}`, x);
  return x as T[number];
};

export const array = <T>(v: Validator<T>): Validator<T[]> => (x, path = "") => {
  if (!Array.isArray(x)) throw new ValidationError(path, "a list", x);
  return x.map((item, i) => v(item, `${path}[${i}]`));
};

export const record = <T>(v: Validator<T>): Validator<Record<string, T>> => (x, path = "") => {
  if (x === null || typeof x !== "object" || Array.isArray(x)) throw new ValidationError(path, "an object", x);
  const out: Record<string, T> = {};
  for (const [k, val] of Object.entries(x as Record<string, unknown>)) out[k] = v(val, `${path}.${k}`);
  return out;
};

type Shape = Record<string, Validator<unknown>>;
type Undefinable<S extends Shape> = { [K in keyof S]: undefined extends Infer<S[K]> ? K : never }[keyof S];
export type ObjectOf<S extends Shape> = { [K in Exclude<keyof S, Undefinable<S>>]: Infer<S[K]> } & { [K in Undefinable<S>]?: Infer<S[K]> };

export const object = <S extends Shape>(shape: S): Validator<ObjectOf<S>> => (x, path = "") => {
  if (x === null || typeof x !== "object" || Array.isArray(x)) throw new ValidationError(path, "an object", x);
  const src = x as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(shape)) {
    const value = shape[key](src[key], path ? `${path}.${key}` : key);
    if (value !== undefined) out[key] = value;
  }
  return out as ObjectOf<S>;
};

/** Runs a validator and reports the outcome instead of throwing. */
export function check<T>(v: Validator<T>, x: unknown): { ok: true; value: T } | { ok: false; error: string } {
  try {
    return { ok: true, value: v(x) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
