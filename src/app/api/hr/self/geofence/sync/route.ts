import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { syncLocations, syncSchema } from "@/lib/geofence/tracking";

/** A batch of the phone's location readings. The server works out entries and exits itself. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-geofence.view");
  enforceRateLimit(`geofence-sync:${String(ctx.userId)}`, 30, 60_000);
  return ok(await syncLocations(ctx, syncSchema.parse(await req.json())));
});
