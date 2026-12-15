import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { selfEventsSchema, selfGeofenceEvents } from "@/lib/geofence/tracking";

/** The employee's own entry / exit history. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-geofence.view");
  return ok(await selfGeofenceEvents(ctx, selfEventsSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});
