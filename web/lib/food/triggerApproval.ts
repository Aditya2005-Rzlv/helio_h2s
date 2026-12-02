// Pay-on-trigger: who may approve or refuse a payout. Pure, so the browser and the server share it.
// The role is given by the person acting and is recorded as stated; it is not verified. What the
// server does verify is the owner key of the trigger (lib/food/triggerPay.ts).

export const APPROVER_ROLES = ["officer", "planner"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];
export const APPROVER_ROLE_LABEL: Record<ApproverRole, string> = { officer: "District officer", planner: "State or national planner" };
export const isApproverRole = (x: unknown): x is ApproverRole => typeof x === "string" && (APPROVER_ROLES as readonly string[]).includes(x);
