import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { unassignEmployee } from "@/lib/geofence/service";

export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.edit");
  const { id, employeeId } = await params;
  return okOrHeld(await unassignEmployee(ctx, id, employeeId), "Removed from the geofence");
});
