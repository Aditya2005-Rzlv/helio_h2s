// PayPal for paid photo checks. Ported from the team's own Groundtruth project (MIT) and cut down
// to the five moves this feature needs: hold, read the hold, capture, void, pay out.
//
// SANDBOX ONLY. The client refuses to start unless PAYPAL_ENV is "sandbox"; there is no code path
// to PayPal's live API in this feature. Without sandbox credentials a simulated client is used and
// every record it produces is marked `simulated`, so the UI can say so.
//
// Every write carries a deterministic PayPal-Request-Id, so a retry can never apply twice, and every
// write is followed by a read-back in lib/next/pay/service.ts: only the read-back changes a task.

const SANDBOX = "https://api-m.sandbox.paypal.com";

export interface Money {
  currency_code: string;
  value: string;
}
export interface PPAuthorization {
  id: string;
  /** CREATED = money held. */
  status: "CREATED" | "CAPTURED" | "DENIED" | "PARTIALLY_CAPTURED" | "VOIDED" | "PENDING";
  amount: Money;
  expiration_time?: string;
}
export interface PPCapture {
  id: string;
  status: "COMPLETED" | "DECLINED" | "PARTIALLY_REFUNDED" | "PENDING" | "REFUNDED" | "FAILED";
  amount: Money;
}
export interface PPOrder {
  id: string;
  status: string;
  purchase_units?: { payments?: { authorizations?: PPAuthorization[] } }[];
}
export interface PPPayout {
  batchId: string;
  batchStatus: string;
  items: { payout_item_id: string; transaction_status: string; amount?: string; error?: string }[];
}

export class PayPalError extends Error {
  constructor(message: string, readonly status: number, readonly debugId?: string) {
    super(message);
  }
}

export interface PayApi {
  /** "sandbox" talks to PayPal's sandbox; "simulated" never leaves this server. */
  readonly mode: "sandbox" | "simulated";
  /** Order with intent AUTHORIZE on the saved wallet. */
  createHoldOrder(input: { amountCents: number; customId: string; description: string }, requestId: string): Promise<PPOrder>;
  authorizeOrder(orderId: string, requestId: string): Promise<PPOrder>;
  getAuthorization(id: string): Promise<PPAuthorization>;
  captureAuthorization(id: string, requestId: string): Promise<PPCapture>;
  getCapture(id: string): Promise<PPCapture>;
  voidAuthorization(id: string, requestId: string): Promise<void>;
  createPayout(input: { senderBatchId: string; senderItemId: string; receiverEmail: string; amountCents: number; note: string }): Promise<{ batchId: string; batchStatus: string }>;
  getPayout(batchId: string): Promise<PPPayout>;
}

export const toValue = (cents: number) => (cents / 100).toFixed(2);
export const toCents = (m: Money | undefined) => (m ? Math.round(Number(m.value) * 100) : 0);
export const authFrom = (o: PPOrder): PPAuthorization | null => o.purchase_units?.[0]?.payments?.authorizations?.[0] ?? null;

// ---- Sandbox client ----------------------------------------------------------------------------

export class PayPalSandbox implements PayApi {
  readonly mode = "sandbox" as const;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly creds: { clientId: string; clientSecret: string; vaultToken: string }, private readonly fetchImpl: typeof fetch = (i, init) => fetch(i, init)) {}

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - 60_000) return this.token.value;
    const res = await this.fetchImpl(`${SANDBOX}/v1/oauth2/token`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
      cache: "no-store",
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new PayPalError(String(data.error_description ?? "PayPal sandbox sign-in failed"), res.status);
    this.token = { value: String(data.access_token), expiresAt: Date.now() + Number(data.expires_in ?? 3000) * 1000 };
    return this.token.value;
  }

  private async call<T>(method: string, path: string, body?: unknown, opts: { requestId?: string; prefer?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${await this.accessToken()}`, "Content-Type": "application/json", Accept: "application/json" };
    if (opts.requestId) headers["PayPal-Request-Id"] = opts.requestId;
    if (opts.prefer) headers["Prefer"] = opts.prefer;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.fetchImpl(SANDBOX + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(30_000) });
        const text = await res.text();
        const data: any = text ? JSON.parse(text) : {};
        // 5xx and 429: outcome unknown. Resend with the SAME request id, which cannot double-apply.
        if ((res.status >= 500 || res.status === 429) && attempt < 2) {
          lastErr = new PayPalError(data.message ?? `PayPal ${res.status}`, res.status, data.debug_id);
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          continue;
        }
        if (!res.ok) {
          const d = Array.isArray(data.details) && data.details[0] ? `: ${data.details[0].issue ?? ""} ${data.details[0].description ?? ""}`.trim() : "";
          throw new PayPalError(`${data.message ?? data.name ?? `PayPal ${res.status}`}${d}`, res.status, data.debug_id);
        }
        return data as T;
      } catch (e) {
        if (e instanceof PayPalError) throw e;
        lastErr = e;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  createHoldOrder(input: { amountCents: number; customId: string; description: string }, requestId: string) {
    return this.call<PPOrder>(
      "POST",
      "/v2/checkout/orders",
      {
        intent: "AUTHORIZE",
        purchase_units: [{ reference_id: input.customId, custom_id: input.customId, description: input.description.slice(0, 127), amount: { currency_code: "USD", value: toValue(input.amountCents) } }],
        payment_source: { paypal: { vault_id: this.creds.vaultToken } },
      },
      { requestId, prefer: "return=representation" }
    );
  }
  authorizeOrder(orderId: string, requestId: string) {
    return this.call<PPOrder>("POST", `/v2/checkout/orders/${encodeURIComponent(orderId)}/authorize`, {}, { requestId, prefer: "return=representation" });
  }
  getAuthorization(id: string) {
    return this.call<PPAuthorization>("GET", `/v2/payments/authorizations/${encodeURIComponent(id)}`);
  }
  captureAuthorization(id: string, requestId: string) {
    return this.call<PPCapture>("POST", `/v2/payments/authorizations/${encodeURIComponent(id)}/capture`, { final_capture: true }, { requestId, prefer: "return=representation" });
  }
  getCapture(id: string) {
    return this.call<PPCapture>("GET", `/v2/payments/captures/${encodeURIComponent(id)}`);
  }
  async voidAuthorization(id: string, requestId: string) {
    await this.call("POST", `/v2/payments/authorizations/${encodeURIComponent(id)}/void`, undefined, { requestId });
  }
  async createPayout(input: { senderBatchId: string; senderItemId: string; receiverEmail: string; amountCents: number; note: string }) {
    // Payouts de-duplicates on sender_batch_id, so no PayPal-Request-Id is needed here.
    const d = await this.call<any>("POST", "/v1/payments/payouts", {
      sender_batch_header: { sender_batch_id: input.senderBatchId, email_subject: "You were paid for a HELIOS site check", email_message: input.note.slice(0, 255) },
      items: [{ recipient_type: "EMAIL", receiver: input.receiverEmail, amount: { value: toValue(input.amountCents), currency: "USD" }, note: input.note.slice(0, 255), sender_item_id: input.senderItemId }],
    });
    return { batchId: String(d.batch_header?.payout_batch_id), batchStatus: String(d.batch_header?.batch_status ?? "PENDING") };
  }
  async getPayout(batchId: string): Promise<PPPayout> {
    const d = await this.call<any>("GET", `/v1/payments/payouts/${encodeURIComponent(batchId)}`);
    const items: PPPayout["items"] = (d.items ?? []).map((i: any) => ({ payout_item_id: String(i.payout_item_id), transaction_status: String(i.transaction_status), amount: i.payout_item?.amount?.value, error: i.errors?.message ?? i.errors?.name }));
    // The batch listing often leaves out why an item failed; the item itself says.
    for (const it of items) {
      if (it.error || !["FAILED", "RETURNED", "BLOCKED", "DENIED"].includes(it.transaction_status)) continue;
      try {
        const one = await this.call<any>("GET", `/v1/payments/payouts-item/${encodeURIComponent(it.payout_item_id)}`);
        it.error = one.errors?.message ?? one.errors?.name;
      } catch {
        /* the status alone still tells the planner it failed */
      }
    }
    return { batchId, batchStatus: String(d.batch_header?.batch_status ?? ""), items };
  }
}

// ---- Simulated client (tests, and running without credentials) ---------------------------------

/** In-memory PayPal with the same rules that matter here: idempotent writes, one capture, no capture after void. */
export class SimulatedPayPal implements PayApi {
  readonly mode = "simulated" as const;
  private orders = new Map<string, PPOrder>();
  private auths = new Map<string, PPAuthorization>();
  private captures = new Map<string, PPCapture>();
  private payouts = new Map<string, PPPayout>();
  private byRequest = new Map<string, any>();
  private n = 0;
  /** Every write, in order, for tests. */
  readonly writes: { op: string; requestId: string }[] = [];
  /** Set to make the next write of this kind fail (tests). */
  failNext: string | null = null;
  /** How the next payouts end (tests): PayPal settles payouts after the request returns. */
  payoutOutcome: "SUCCESS" | "PENDING" | "FAILED" | "UNCLAIMED" = "SUCCESS";
  /** Settle a pending simulated payout (tests). */
  settlePayout(batchId: string, status: "SUCCESS" | "FAILED") {
    const p = this.payouts.get(batchId);
    if (p) {
      p.batchStatus = status === "SUCCESS" ? "SUCCESS" : "DENIED";
      p.items[0].transaction_status = status;
      if (status === "FAILED") p.items[0].error = "simulated: receiver cannot be paid";
    }
  }

  private id = (p: string) => `SIM-${p}-${(++this.n).toString().padStart(4, "0")}`;
  private once<T>(op: string, requestId: string, make: () => T): T {
    if (this.failNext === op) {
      this.failNext = null;
      throw new PayPalError(`simulated ${op} failure`, 503);
    }
    const k = `${op}:${requestId}`;
    if (this.byRequest.has(k)) return this.byRequest.get(k);
    const v = make();
    this.byRequest.set(k, v);
    this.writes.push({ op, requestId });
    return v;
  }

  async createHoldOrder(input: { amountCents: number; customId: string; description: string }, requestId: string) {
    return this.once("order", requestId, () => {
      const auth: PPAuthorization = { id: this.id("AUTH"), status: "CREATED", amount: { currency_code: "USD", value: toValue(input.amountCents) }, expiration_time: new Date(Date.now() + 29 * 86_400_000).toISOString() };
      this.auths.set(auth.id, auth);
      const order: PPOrder = { id: this.id("ORDER"), status: "COMPLETED", purchase_units: [{ payments: { authorizations: [auth] } }] };
      this.orders.set(order.id, order);
      return order;
    });
  }
  async authorizeOrder(orderId: string) {
    const o = this.orders.get(orderId);
    if (!o) throw new PayPalError("order not found", 404);
    return o;
  }
  async getAuthorization(id: string) {
    const a = this.auths.get(id);
    if (!a) throw new PayPalError("authorization not found", 404);
    return { ...a };
  }
  async captureAuthorization(id: string, requestId: string) {
    return this.once("capture", requestId, () => {
      const a = this.auths.get(id);
      if (!a) throw new PayPalError("authorization not found", 404);
      if (a.status !== "CREATED") throw new PayPalError(`authorization is ${a.status}`, 422);
      a.status = "CAPTURED";
      const c: PPCapture = { id: this.id("CAP"), status: "COMPLETED", amount: a.amount };
      this.captures.set(c.id, c);
      return c;
    });
  }
  async getCapture(id: string) {
    const c = this.captures.get(id);
    if (!c) throw new PayPalError("capture not found", 404);
    return { ...c };
  }
  async voidAuthorization(id: string, requestId: string) {
    this.once("void", requestId, () => {
      const a = this.auths.get(id);
      if (!a) throw new PayPalError("authorization not found", 404);
      if (a.status === "CAPTURED") throw new PayPalError("authorization already captured", 422);
      a.status = "VOIDED";
      return true;
    });
  }
  async createPayout(input: { senderBatchId: string; senderItemId: string; receiverEmail: string; amountCents: number; note: string }) {
    return this.once("payout", input.senderBatchId, () => {
      const o = this.payoutOutcome;
      const p: PPPayout = { batchId: this.id("BATCH"), batchStatus: o === "FAILED" ? "DENIED" : o === "PENDING" ? "PENDING" : "SUCCESS", items: [{ payout_item_id: this.id("ITEM"), transaction_status: o, amount: toValue(input.amountCents), ...(o === "FAILED" ? { error: "simulated: receiver cannot be paid" } : {}) }] };
      this.payouts.set(p.batchId, p);
      return { batchId: p.batchId, batchStatus: p.batchStatus };
    });
  }
  async getPayout(batchId: string) {
    const p = this.payouts.get(batchId);
    if (!p) throw new PayPalError("payout not found", 404);
    return p;
  }
}

// ---- Selection -----------------------------------------------------------------------------------

// Only the simulated client is kept on globalThis: its records live in memory, so a dev-server module
// reload must not forget them. The sandbox client holds nothing but a token and is rebuilt freely.
const G = globalThis as unknown as { __heliosSimPay?: SimulatedPayPal };
let sandbox: PayPalSandbox | null = null;
let override: PayApi | null = null;
/** Tests swap the client in. */
export const setPayApi = (p: PayApi | null) => {
  override = p;
};

/**
 * The client for this server. Sandbox credentials + PAYPAL_ENV=sandbox → PayPal's sandbox.
 * No credentials → simulated. PAYPAL_ENV set to anything but "sandbox" → refuse.
 */
export function payApi(env: Record<string, string | undefined> = process.env): PayApi {
  if (override) return override;
  const mode = (env.PAYPAL_ENV ?? "sandbox").trim().toLowerCase();
  if (mode !== "sandbox") throw new Error(`Paid checks run on the PayPal sandbox only; PAYPAL_ENV is "${mode}".`);
  const clientId = env.PAYPAL_CLIENT_ID?.trim(), clientSecret = env.PAYPAL_CLIENT_SECRET?.trim(), vaultToken = env.PAYPAL_DEMO_VAULT_TOKEN?.trim();
  if (clientId && clientSecret && vaultToken) return (sandbox ??= new PayPalSandbox({ clientId, clientSecret, vaultToken }));
  return (G.__heliosSimPay ??= new SimulatedPayPal());
}
