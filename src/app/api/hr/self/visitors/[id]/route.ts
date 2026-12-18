import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { decideAsHost, decisionSchema, getMyVisitor } from "@/lib/hr/visitors";

/** One of the host's own visitors (ID number masked, no scan). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-visitors.view");
  const { id } = await params;
  return ok(await getMyVisitor(ctx, id));
});

/** The host approves or rejects their own visitor. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-visitors.view");
  const { id } = await params;
  const { action, note } = decisionSchema.parse(await req.json());
  const pass = await decideAsHost(ctx, id, action, note);
  return ok(pass, action === "approve" ? `${pass.visitorName} approved, the desk will let them in` : `${pass.visitorName} rejected`);
});
