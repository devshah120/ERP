import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { listMyVisitors, visitorListSchema } from "@/lib/hr/visitors";

/** Visitors who came to meet the signed-in employee. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-self-visitors.view");
  const sp = req.nextUrl.searchParams;
  return ok(await listMyVisitors(ctx, visitorListSchema.parse(Object.fromEntries(sp)), sp));
});
