import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { assignEmployees, assignSchema, listAssignments } from "@/lib/geofence/service";

/** Who is assigned, with where the server has them now. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.view");
  const { id } = await params;
  return ok(await listAssignments(ctx, id));
});

export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.edit");
  const { id } = await params;
  const { employeeIds } = assignSchema.parse(await req.json());
  return okOrHeld(await assignEmployees(ctx, id, employeeIds), (r) => (r.added ? `${r.added} assigned` : "Already assigned"));
});
