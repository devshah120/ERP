import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { cancelSchema, cancelVisitorPass } from "@/lib/hr/visitors";

/** Cancels a pass still waiting for the host (entered by mistake, or the visitor left). */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.cancel");
  const { id } = await params;
  const { reason } = cancelSchema.parse(await req.json());
  const pass = await cancelVisitorPass(ctx, id, reason);
  return ok(pass, `${pass.passNumber} cancelled`);
});
