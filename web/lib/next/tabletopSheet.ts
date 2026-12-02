// Server-only: the tabletop sheet for one planning area, with the map data drawn on it.
// The printable page and the camera panel's layout request both come through here, so the paper
// and the camera agree on which ground the sheet shows.

import { loadFeasibilityInput } from "./feasibilityData";
import type { ContextInput } from "./feasibility";
import { boundsOfRings, sheetSpec, type PaperId, type SheetSpec, type SheetView } from "./tabletop";

export interface TabletopSheet {
  areaId: string;
  areaName: string;
  sheet: SheetSpec;
  /** Which box the map covers: the extent the simulation covers, or the planning area when the area has no world file. */
  extentFrom: "district" | "boundary";
  input: ContextInput;
}

export async function loadTabletopSheet(areaId: string, paper: PaperId, view: SheetView): Promise<TabletopSheet> {
  const input = await loadFeasibilityInput(areaId);
  const district = input.district ? boundsOfRings(input.district) : null;
  const extent = district ?? (input.boundary ? boundsOfRings(input.boundary) : null);
  if (!extent) throw new Error(`no outline is held for '${areaId}'`);
  return { areaId, areaName: input.areaName, sheet: sheetSpec(extent, paper, view), extentFrom: district ? "district" : "boundary", input };
}
