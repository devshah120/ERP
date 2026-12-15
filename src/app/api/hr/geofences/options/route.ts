import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { geofenceOptions } from "@/lib/geofence/service";

/** Branches, employees and users the geofencing screens pick from. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-geofences.view", "hr-geofence-monitor.view", "hr-geofence-events.view", "hr-geofence-reports.view"]);
  return ok(await geofenceOptions(ctx));
});
