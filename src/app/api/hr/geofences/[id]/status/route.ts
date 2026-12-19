import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { z } from "zod";
import { setGeofenceStatus } from "@/lib/geofence/service";

const schema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) });

/** Activates or deactivates a geofence. Deactivating forgets who is inside it. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofences.edit");
  const { id } = await params;
  const { status } = schema.parse(await req.json());
  return okOrHeld(await setGeofenceStatus(ctx, id, status), (r) => (status === "ACTIVE" ? `${r.name} activated` : `${r.name} deactivated`));
});
