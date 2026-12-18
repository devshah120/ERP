import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { decideAtDesk, decisionSchema } from "@/lib/hr/visitors";

/** The desk approves or rejects for the host (e.g. confirmed on the phone, or the host has no login). */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.approve");
  const { id } = await params;
  const { action, note } = decisionSchema.parse(await req.json());
  const pass = await decideAtDesk(ctx, id, action, note);
  return ok(pass, action === "approve" ? `${pass.passNumber} approved` : `${pass.passNumber} rejected`);
});
