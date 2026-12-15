import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { geofenceActivity } from "@/lib/geofence/monitor";

/** Who is inside now and the latest entries and exits. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.view");
  const { id } = await params;
  return ok(await geofenceActivity(ctx, id));
});
