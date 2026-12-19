import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { getSettings, saveSettings } from "@/lib/geofence/service";
import { settingsSchema } from "@/lib/geofence/common";

export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-settings.view");
  return ok(await getSettings(ctx));
});

export const PUT = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-settings.edit");
  return okOrHeld(await saveSettings(ctx, settingsSchema.parse(await req.json())), "Tracking settings saved");
});
