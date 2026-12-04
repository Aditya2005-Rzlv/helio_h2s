// A home-owner reserves an installer's site survey for a sized roof: PayPal places a hold for the
// survey deposit (sandbox only), and the owner can release it. Nothing is charged here. The
// record is kept in the shared store (store.ts). Same rules as the paid checks: every PayPal write
// has a fixed request id and is followed by a read-back, and only the read-back changes the record.

import { randomBytes, timingSafeEqual } from "crypto";
import path from "path";
import { vendorsForKinds } from "@/lib/compass/act/vendors";
import { authFrom, payApi, PayPalError, SimulatedPayPal, toCents } from "./paypal";
import { recordStore, StoreConflict } from "./store";

export const ROOF_DEPOSIT_CENTS = 5000;

export class RoofOrderError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type RoofOrderState = "unfunded" | "held" | "released";

export interface RoofOrder {
  id: string;
  ownerKey: string;
  createdAt: string;
  installer: string;
  address: string;
  lat: number;
  lng: number;
  kwp: number;
  depositCents: number;
  state: RoofOrderState;
  mode: "sandbox" | "simulated";
  fundingError: string | null;
  paypal: { orderId?: string; authorizationId?: string; authorizationStatus?: string; heldCents?: number; holdExpires?: string };
  events: { at: string; text: string }[];
}

const ID_RE = /^[a-f0-9]{20,40}$/;
const dir = () => process.env.PAY_DATA_DIR || path.join(process.cwd(), ".data", "pay");
const orders = recordStore<RoofOrder>("pay_roof_orders", () => path.join(dir(), "roof"));
const now = () => new Date().toISOString();
const usd = (cents: number) => `US$${(cents / 100).toFixed(2)}`;
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const message = (e: unknown) => (e instanceof PayPalError ? `PayPal: ${e.message}` : e instanceof Error ? e.message : String(e));

/** Installers a Bangkok home-owner can reserve: the checked solar vendors in the directory. */
export const roofInstallers = () => vendorsForKinds(["solar"], { city: "Bangkok" });

async function save(o: RoofOrder) {
  try {
    await orders.save(o);
  } catch (e) {
    if (e instanceof StoreConflict) throw new RoofOrderError("This reservation was changed by another request. Refresh and try again.", 409);
    throw e;
  }
}

async function owned(id: unknown, key: unknown): Promise<RoofOrder> {
  const o = typeof id === "string" && ID_RE.test(id) ? await orders.load(id) : null;
  if (!o) throw new RoofOrderError("Reservation not found.", 404);
  if (typeof key !== "string" || key.length !== o.ownerKey.length || !timingSafeEqual(Buffer.from(key), Buffer.from(o.ownerKey))) throw new RoofOrderError("Only the person who made this reservation can do that.", 403);
  return o;
}

async function hold(o: RoofOrder): Promise<RoofOrder> {
  if (o.state !== "unfunded") return o;
  const api = payApi();
  try {
    if (!o.paypal.authorizationId) {
      let order = await api.createHoldOrder({ amountCents: o.depositCents, customId: `helios-roof:${o.id}`, description: `HELIOS roof survey deposit: ${o.installer}` }, `hr-order-${o.id}`);
      o.paypal.orderId = order.id;
      let auth = authFrom(order);
      if (!auth && ["APPROVED", "CREATED", "SAVED"].includes(order.status)) {
        order = await api.authorizeOrder(order.id, `hr-auth-${o.id}`);
        auth = authFrom(order);
      }
      if (!auth) throw new RoofOrderError(`PayPal order ${order.id} is ${order.status} with no hold.`, 502);
      o.paypal.authorizationId = auth.id;
    }
    const read = await api.getAuthorization(o.paypal.authorizationId!);
    o.paypal.authorizationStatus = read.status;
    o.paypal.heldCents = toCents(read.amount);
    o.paypal.holdExpires = read.expiration_time;
    if (read.status !== "CREATED") throw new RoofOrderError(`PayPal reports the hold as ${read.status}.`, 502);
    if (o.paypal.heldCents !== o.depositCents || read.amount.currency_code !== "USD") {
      await api.voidAuthorization(read.id, `hr-void-mismatch-${o.id}`);
      throw new RoofOrderError(`PayPal held ${read.amount.value} ${read.amount.currency_code}, not ${usd(o.depositCents)}; the hold was released.`, 502);
    }
    o.fundingError = null;
    o.state = "held";
    o.events.push({ at: now(), text: `PayPal holds ${usd(o.paypal.heldCents)} for the survey (authorization ${read.id}, read back as ${read.status}). Nothing has been charged.` });
  } catch (e) {
    o.fundingError = message(e);
    o.events.push({ at: now(), text: `The hold failed: ${o.fundingError}` });
  }
  await save(o);
  return o;
}

export async function createRoofOrder(input: any): Promise<RoofOrder> {
  const installer = roofInstallers().find((v) => v.name === input?.installer);
  if (!installer) throw new RoofOrderError("Choose one of the listed installers.");
  const lat = Number(input?.lat), lng = Number(input?.lng), kwp = Number(input?.kwp);
  // Thailand's bounding box: the scheme and the installers are Thai.
  if (!(lat > 5 && lat < 21 && lng > 97 && lng < 106)) throw new RoofOrderError("The roof must be in Thailand.");
  if (!(kwp > 0 && kwp < 5000)) throw new RoofOrderError("The roof needs a system size.");
  const o: RoofOrder = {
    id: randomBytes(12).toString("hex"), ownerKey: randomBytes(18).toString("hex"), createdAt: now(),
    installer: installer.name, address: clean(input?.address, 160) || `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng, kwp: Math.round(kwp * 10) / 10,
    depositCents: ROOF_DEPOSIT_CENTS, state: "unfunded", mode: payApi() instanceof SimulatedPayPal ? "simulated" : "sandbox", fundingError: null, paypal: {},
    events: [{ at: now(), text: `Survey reserved with ${installer.name} for a ${Math.round(kwp * 10) / 10} kW roof.` }],
  };
  await save(o);
  return hold(o);
}

export async function retryRoofHold(id: unknown, key: unknown): Promise<RoofOrder> {
  return hold(await owned(id, key));
}

export async function releaseRoofOrder(id: unknown, key: unknown): Promise<RoofOrder> {
  const o = await owned(id, key);
  if (o.state === "released") return o;
  if (o.paypal.authorizationId) {
    const api = payApi();
    try {
      await api.voidAuthorization(o.paypal.authorizationId, `hr-void-${o.id}`);
    } catch (e) {
      // The read-back below decides; a hold already released answers with an error here.
      o.events.push({ at: now(), text: `Release request: ${message(e)}` });
    }
    const read = await api.getAuthorization(o.paypal.authorizationId);
    o.paypal.authorizationStatus = read.status;
    if (read.status !== "VOIDED") {
      await save(o);
      throw new RoofOrderError(`PayPal reports the hold as ${read.status}; it was not released.`, 502);
    }
  }
  o.state = "released";
  o.events.push({ at: now(), text: "You cancelled the reservation. PayPal released the hold; nothing was charged." });
  await save(o);
  return o;
}

export async function getRoofOrder(id: unknown, key: unknown): Promise<RoofOrder> {
  return owned(id, key);
}

/** What the browser may see: everything except the owner key. */
export const roofOrderView = ({ ownerKey: _k, ...rest }: RoofOrder) => rest;
