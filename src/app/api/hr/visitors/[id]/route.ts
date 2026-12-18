import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { getVisitorPass } from "@/lib/hr/visitors";

/** One visitor pass (the desk's view, with the ID proof). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.view");
  const { id } = await params;
  return ok(await getVisitorPass(ctx, id));
});
