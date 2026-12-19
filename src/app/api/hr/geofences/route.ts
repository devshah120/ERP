import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { getAuthContext, requirePermission, requireAnyPermission } from "@/lib/auth/context";
import { isHeld } from "@/lib/approvals/catalog";
import "@/models";
import { createGeofence, geofenceInputSchema, listGeofences, listSchema } from "@/lib/geofence/service";

/** Geofences, with search, filters, sorting and paging. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-geofences.view", "hr-geofence-dashboard.view", "hr-geofence-monitor.view"]);
  return ok(await listGeofences(ctx, listSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

/** Creates a circle or polygon geofence (optionally with its first assignments). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.create");
  const result = await createGeofence(ctx, geofenceInputSchema.parse(await req.json()));
  if (isHeld(result)) return ok(result, result.approvalMessage, 202);
  return created(result, `${result.name} created`);
});
