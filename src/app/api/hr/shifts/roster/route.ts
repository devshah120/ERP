import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { shiftRoster, saveShiftRoster, rosterQuerySchema, rosterSaveSchema } from "@/lib/hr/shiftRoster";

/** The Day-wise Shift Roster grid for a span of days. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-shift-roster.view");
  return ok(await shiftRoster(ctx, rosterQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

/** Saves the changed days (shift, weekly off, location). */
export const PUT = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-shift-roster.edit");
  return okOrHeld(await saveShiftRoster(ctx, rosterSaveSchema.parse(await req.json())), "Shift roster saved");
});
