// HELIOS Next — the decision passport: one change followed from idea to payment.
//
// Each stage is decided by code from state the app already holds. Nothing here stores anything;
// a stage is done only when the feature behind it has actually produced its result.

export type StageId = "said" | "seen" | "tested" | "cleared" | "asked" | "sourced" | "applied" | "verified" | "paid";
export const STAGE_IDS: StageId[] = ["said", "seen", "tested", "cleared", "asked", "sourced", "applied", "verified", "paid"];

export interface PassportInput {
  /** The change being followed, or null when the plan is empty. */
  change: { id: string; label: string; createdBy?: string } | null;
  /** The 3D scene is drawing this change. */
  inScene: boolean;
  /** A simulation that includes this change has finished. */
  simulated: boolean;
  /** The site and rules screen for this change: its status and its one-line reason. Null when the screen has not run. */
  screen?: { status: "ok" | "warning" | "blocked"; line: string } | null;
  /** Resident votes on this change, if the plan has been shared. */
  votes: { support: number; oppose: number } | null;
  /**
   * Suppliers for this change. `listed` is how many the directory holds for its kind in this city;
   * `needed` is false for a change nobody supplies (a fare or a charge). `record` is the decision a
   * person recorded after screening one.
   */
  supplier?: { needed: boolean; listed: number; /** Of those listed, how many the directory records with take-back, second-life reuse or recycled content. */ circular?: number; record: { vendor: string; decision: "proceed" | "proceed with conditions" | "do not proceed" } | null } | null;
  /** An application for this change: drafted by the agent, or sent by the planner. */
  application: "none" | "drafted" | "sent";
  /** False when no tender or funding form applies to this kind of change; the stage is then left out. */
  applyNeeded?: boolean;
  /** Latest photo-check reading for this change. */
  check: { verdict: "built" | "partly_built" | "not_visible" | "cannot_judge" } | null;
  /** State of a paid site check on this change. */
  pay: "none" | "open" | "review" | "payout" | "paid" | "voided" | "unfunded";
}

export interface Stage {
  id: StageId;
  label: string;
  done: boolean;
  /** Under way but not finished (for example votes are open, or a fee is held). */
  active: boolean;
  detail: string;
}

export function passport(i: PassportInput): Stage[] {
  const has = !!i.change;
  const v = i.votes, total = v ? v.support + v.oppose : 0;
  const sup = i.supplier ?? null;
  const stage = (id: StageId, label: string, done: boolean, active: boolean, detail: string): Stage => ({ id, label, done: has && done, active: has && !done && active, detail: has ? detail : "Add a change to the plan first." });
  const all = [
    stage("said", "Said", true, false, i.change?.createdBy === "optimizer" ? "Proposed by the plan search and added to the plan." : "Added to the plan."),
    stage("seen", "Seen", i.inScene, false, i.inScene ? "Drawn in the 3D city." : "Not drawn yet."),
    stage("tested", "Tested", i.simulated, false, i.simulated ? "Simulated year by year with the rest of the plan." : "Waiting for a simulation."),
    stage(
      "cleared",
      "Cleared",
      i.screen?.status === "ok",
      i.screen?.status === "warning",
      !i.screen ? "The site and rules check has not run." : i.screen.status === "ok" ? `Passes the site and rules check. ${i.screen.line}`.trim() : i.screen.status === "warning" ? `Needs attention before it can go ahead. ${i.screen.line}`.trim() : `Cannot be built as drawn. ${i.screen.line}`.trim(),
    ),
    stage("asked", "Asked", total > 0, v !== null, total > 0 ? `${total} resident ${total === 1 ? "vote" : "votes"}: ${v!.support} for, ${v!.oppose} against.` : v ? "Shared with residents. No votes yet." : "Not yet shared with residents."),
    stage(
      "sourced",
      "Sourced",
      !!sup && (!sup.needed || (!!sup.record && sup.record.decision !== "do not proceed")),
      !!sup && sup.needed && (sup.listed > 0 || !!sup.record),
      !sup ? "Suppliers have not been looked up." : !sup.needed ? "A rule or price change: nothing to buy, so no supplier is needed." : sup.record ? (sup.record.decision === "do not proceed" ? `${sup.record.vendor} was screened and turned down. Screen another supplier.` : `${sup.record.vendor} was screened; a person recorded "${sup.record.decision}".`) : sup.listed > 0 ? `${sup.listed} ${sup.listed === 1 ? "supplier" : "suppliers"} listed for this kind of work${typeof sup.circular === "number" ? `, ${sup.circular} with take-back, second-life reuse or recycled content` : ""}. None screened yet.` : "No supplier is listed for this kind of work here.",
    ),
    stage("applied", "Applied", i.application === "sent", i.application === "drafted", i.application === "sent" ? "Application sent." : i.application === "drafted" ? "Application drafted. A person still has to send it." : "No application started."),
    stage(
      "verified",
      "Verified",
      i.check?.verdict === "built",
      i.check !== null || i.pay === "open" || i.pay === "review",
      i.check?.verdict === "built" ? "A site photo shows it built." : i.check?.verdict === "partly_built" ? "A site photo shows it partly built." : i.check ? "A site photo did not show it." : i.pay === "open" || i.pay === "review" ? "A site check is ordered. Waiting for the photo." : "No site photo yet.",
    ),
    stage("paid", "Paid", i.pay === "paid", i.pay === "open" || i.pay === "review" || i.pay === "payout", i.pay === "paid" ? "PayPal confirms the checker was paid." : i.pay === "payout" ? "Fee charged. The payout is not confirmed yet." : i.pay === "open" || i.pay === "review" ? "Fee held. Released only after the photo passes and you approve." : "No payment."),
  ];
  return i.applyNeeded === false ? all.filter((x) => x.id !== "applied") : all;
}

/** How far along the change is: the count of finished stages. */
export const stagesDone = (s: Stage[]) => s.filter((x) => x.done).length;

/** What the planner does at each stage, as the words on a button. */
export const STAGE_ACTION: Record<StageId, string> = {
  said: "Add a change",
  seen: "See it on the map",
  tested: "See the results",
  cleared: "Open the site and rules check",
  asked: "Share with residents",
  sourced: "Screen a supplier",
  applied: "Draft the funding application",
  verified: "Order a site check",
  paid: "See the payment",
};

/** Stages the app finishes on its own once a change is in the plan; the rest need a person. */
export const AUTOMATIC: readonly StageId[] = ["said", "seen", "tested", "cleared"];

/** The first stage that is not finished, or null when all are. */
export const nextStage = (s: Stage[]): Stage | null => s.find((x) => !x.done) ?? null;
