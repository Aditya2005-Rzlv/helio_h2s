// Checks the Thai roof maths and the survey deposit hold (PayPal simulated, records in a temp folder).
import os from "os";
import path from "path";
import { mkdtempSync } from "fs";

process.env.PAY_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "roof-"));
delete process.env.PAYPAL_CLIENT_ID;
delete process.env.FIRESTORE_PROJECT;

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

async function main() {
  const { roofMoney } = await import("../lib/next/roof");
  const base = { kwp: 5, yearlyKwh: 7000, installCostUsd: 5000, yearlySavingsUsd: 900, thbPerUsd: 34, taxBand: 0.2, soldShare: 0.3 };
  const m = roofMoney(base);
  check("install in baht", near(m.installThb, 170000));
  check("deduction is the full cost under the cap", near(m.deductionThb, 170000));
  check("tax saved = deduction x band", near(m.taxSavedThb, 34000));
  check("payback", near(m.paybackYears!, 170000 / 30600));
  check("payback after tax is shorter", m.paybackAfterTaxYears! < m.paybackYears! && near(m.paybackAfterTaxYears!, 136000 / 30600));
  check("buy-back", near(m.soldKwh, 2100) && near(m.buybackThbPerYear, 4620));
  const big = roofMoney({ ...base, kwp: 8, installCostUsd: 10000 });
  check("deduction capped at 200,000", near(big.deductionThb, 200000));
  check("only the first 5 kW sells", near(big.soldKwh, 7000 * 0.3 * (5 / 8)));
  const huge = roofMoney({ ...base, kwp: 12 });
  check("over 10 kW gets no deduction", !huge.taxEligible && huge.deductionThb === 0 && near(huge.costAfterTaxThb, huge.installThb));
  check("no savings, no payback", roofMoney({ ...base, yearlySavingsUsd: 0 }).paybackYears === null);
  check("tax band is bounded", near(roofMoney({ ...base, taxBand: 9 }).taxSavedThb, 170000 * 0.35));

  const r = await import("../lib/next/pay/roofOrder");
  const installers = r.roofInstallers();
  check("three Bangkok installers", installers.length === 3 && installers.every((v) => v.city === "Bangkok"), String(installers.length));
  const roof = { installer: installers[0].name, address: "Sukhumvit <b>Soi 11</b>", lat: 13.74, lng: 100.56, kwp: 4.96 };
  const o = await r.createRoofOrder(roof);
  check("hold placed", o.state === "held" && o.paypal.authorizationStatus === "CREATED" && o.paypal.heldCents === r.ROOF_DEPOSIT_CENTS, JSON.stringify(o.paypal));
  check("simulated mode recorded", o.mode === "simulated");
  check("address cleaned", !/[<>]/.test(o.address));
  check("view hides the key", !("ownerKey" in r.roofOrderView(o)));
  const rejects = async (name: string, f: () => Promise<unknown>, status: number) => {
    try {
      await f();
      check(name, false, "did not throw");
    } catch (e: any) {
      check(name, e instanceof r.RoofOrderError && e.status === status, e?.message);
    }
  };
  await rejects("unknown installer refused", () => r.createRoofOrder({ ...roof, installer: "Nobody Solar" }), 400);
  await rejects("roof outside Thailand refused", () => r.createRoofOrder({ ...roof, lat: 1.33, lng: 103.74 }), 400);
  await rejects("wrong key refused", () => r.getRoofOrder(o.id, "x".repeat(o.ownerKey.length)), 403);
  await rejects("unknown id is not found", () => r.getRoofOrder("../../etc", o.ownerKey), 404);
  const again = await r.getRoofOrder(o.id, o.ownerKey);
  check("read back from the store", again.state === "held" && again.installer === o.installer);
  const rel = await r.releaseRoofOrder(o.id, o.ownerKey);
  check("released", rel.state === "released" && rel.paypal.authorizationStatus === "VOIDED");
  const twice = await r.releaseRoofOrder(o.id, o.ownerKey);
  check("release is repeatable", twice.state === "released" && twice.events.length === rel.events.length);

  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
