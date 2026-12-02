// Budget game: the cookie that recognises a phone. The id is signed with the same helpers the
// resident vote uses (lib/next/consult/http.ts); only the cookie's name and path differ, so the
// browser sends it to the budget routes.

import { cookieFrom, readVoter } from "@/lib/next/consult/http";
import { BUDGET_TTL_MS } from "./rules";

export const PLAYER_COOKIE = "helios_budget_player";
export const PLAYER_COOKIE_PATH = "/api/next/budget";
export const PLAYER_COOKIE_MAX_AGE_S = Math.round(BUDGET_TTL_MS / 1000);
export const MAX_SUBMIT_BODY_BYTES = 8_000;
export const MAX_CREATE_BODY_BYTES = 32_000;

/** The signed player id in a request, or null when the cookie is missing or was not signed by this server. */
export const playerFrom = (req: Request): string | null => readVoter(cookieFrom(req.headers.get("cookie"), PLAYER_COOKIE));
