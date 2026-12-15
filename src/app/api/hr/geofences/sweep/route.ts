import { NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { Geofence } from "@/models/geofence";
import { sweepAlerts } from "@/lib/geofence/alerts";

function cronAllowed(req: NextRequest): boolean {
  const secret = process.env.GEOFENCE_CRON_SECRET;
  const given = req.headers.get("x-cron-secret");
  if (!secret || !given || secret.length < 16) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Time-based alerts (outside too long, phone gone quiet). A server cron calls
 * it every few minutes with the header x-cron-secret: GEOFENCE_CRON_SECRET to
 * sweep every workspace; a signed-in admin can run it for their own.
 */
export const POST = withApiHandler(async (req: NextRequest) => {
  if (cronAllowed(req)) {
    const businesses = await Geofence.distinct("businessId", { status: "ACTIVE", deletedAt: null });
    let outside = 0;
    let silent = 0;
    for (const b of businesses) {
      const r = await sweepAlerts(b, { force: true });
      if ("outside" in r) {
        outside += r.outside ?? 0;
        silent += r.silent ?? 0;
      }
    }
    return ok({ workspaces: businesses.length, outside, silent });
  }
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-settings.edit");
  return ok(await sweepAlerts(ctx.businessId, { force: true }));
});
