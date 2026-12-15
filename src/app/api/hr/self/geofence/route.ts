import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { selfGeofenceOverview } from "@/lib/geofence/tracking";

/** The employee's own geofences, status and tracking rules (the app reads this on start). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-geofence.view");
  return ok(await selfGeofenceOverview(ctx));
});
