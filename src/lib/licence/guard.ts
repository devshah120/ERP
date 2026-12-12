import type { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { ACCESS_TOKEN_COOKIE } from "@/lib/auth/cookies";
import { verifyAccessToken } from "@/lib/auth/tokens";
import { keyExpiry } from "@/lib/licence/service";

/** Screens and calls that must work with an expired licence (renewing, the owner's own console). */
const OPEN_PREFIXES = ["/api/licence/", "/api/superadmin/"];

function isOpen(pathname: string): boolean {
  if (OPEN_PREFIXES.some((p) => pathname.startsWith(p))) return true;
  // Sign-in, refresh and sign-out need no licence; /api/auth/me does (it is how the screens learn they are locked out).
  return pathname.startsWith("/api/auth/") && !pathname.startsWith("/api/auth/me");
}

/**
 * Refuses every API call of a workspace whose licence key has expired, and the
 * response signs the user out (see withApiHandler). A workspace with no key is
 * not held to it: it keeps the subscription date checked at sign-in.
 */
export async function assertLicenceLive(req: NextRequest): Promise<void> {
  if (isOpen(req.nextUrl.pathname)) return;
  const token = req.cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  if (!token) return;
  let businessId: string;
  try {
    businessId = verifyAccessToken(token).businessId;
  } catch {
    return; // not signed in: the route's own check answers 401
  }
  const expiresAt = await keyExpiry(businessId);
  if (expiresAt !== null && expiresAt < Date.now()) {
    throw AppError.forbidden("Your licence has expired. Renew it to continue; your data is safe.", "LICENCE_EXPIRED");
  }
}
