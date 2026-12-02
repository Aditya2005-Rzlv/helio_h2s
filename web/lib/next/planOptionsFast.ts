// The fast model as a shortlisting score for the three-plan search (planOptions.ts).
// Kept apart so the search itself imports no model file. Scores are modelled figures used only to
// decide which plans get engine runs; nothing from here is shown as a result.

import { estimate, inScope, type ScopeRequest } from "./surrogate";
import type { Aim } from "./autopilot";
import type { FastModel } from "./planOptions";

/**
 * A shortlisting score for an aim: the modelled movement toward it, in the aim's own unit.
 * Returns null for any plan or shock list outside what the model was trained on, in which case the
 * search falls back to the gains it measured itself.
 */
export function makeFastModel(scope: ScopeRequest, aim: Aim): FastModel {
  const sign = aim.direction === "increase" ? -1 : 1;
  return (modifiers, shocks) => {
    if (!inScope(scope, modifiers, shocks).ok) return null;
    const e = estimate(modifiers, shocks)[aim.metric];
    if (!e) return null;
    if (aim.targetChangePct != null) return e.changePct == null ? null : sign * e.changePct;
    return sign * e.change;
  };
}
