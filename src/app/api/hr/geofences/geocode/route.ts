import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { geocode } from "@/lib/geofence/service";

/** Place search for the geofence form (Google with GOOGLE_MAPS_API_KEY, else OpenStreetMap Nominatim, see GEOCODER_URL). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-geofences.create", "hr-geofences.edit"]);
  enforceRateLimit(`geocode:${String(ctx.userId)}`, 20, 60_000);
  return ok(await geocode(req.nextUrl.searchParams.get("q") ?? ""));
});
