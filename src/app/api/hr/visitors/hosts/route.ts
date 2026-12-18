import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { hostOptions } from "@/lib/hr/visitors";

/** Employees a visitor can come to meet (name, code, department only), for the Whom to meet picker. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.create");
  return ok(await hostOptions(ctx));
});
