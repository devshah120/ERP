import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { liveMonitor, monitorSchema } from "@/lib/geofence/monitor";

/** Live positions of tracked employees (location data: its own permission). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-monitor.view");
  return ok(await liveMonitor(ctx, monitorSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});
