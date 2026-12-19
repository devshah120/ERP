import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission, requireAnyPermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { deleteGeofence, geofenceInputSchema, getGeofence, updateGeofence } from "@/lib/geofence/service";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-geofences.view", "hr-geofence-monitor.view"]);
  const { id } = await params;
  return ok(await getGeofence(ctx, id));
});

export const PUT = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.edit");
  const { id } = await params;
  const input = geofenceInputSchema.parse(await req.json());
  delete input.employeeIds;
  return okOrHeld(await updateGeofence(ctx, id, input), (r) => `${r.name} saved`);
});

/** Soft delete: assignments go, the entry / exit history stays. */
export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.delete");
  const { id } = await params;
  return okOrHeld(await deleteGeofence(ctx, id), "Geofence deleted");
});
