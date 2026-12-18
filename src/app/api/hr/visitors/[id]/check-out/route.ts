import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { checkOutSchema, checkOutVisitor } from "@/lib/hr/visitors";

/** The visitor left: closes an approved pass with the time out. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.checkout");
  const { id } = await params;
  const pass = await checkOutVisitor(ctx, id, checkOutSchema.parse(await req.json()));
  return ok(pass, `${pass.visitorName} checked out`);
});
