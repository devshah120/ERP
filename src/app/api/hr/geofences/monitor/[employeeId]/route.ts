import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { employeeTrail } from "@/lib/geofence/monitor";

/** One employee's trail and events for a day (?date=YYYY-MM-DD). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-monitor.view");
  const { employeeId } = await params;
  return ok(await employeeTrail(ctx, employeeId, req.nextUrl.searchParams.get("date") ?? undefined));
});
