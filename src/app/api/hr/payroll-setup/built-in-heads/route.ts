import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { builtInHeadRows } from "@/lib/hr/payrollSettings";
import "@/models";

/** The built-in salary heads with the workspace's names and PF / ESI flags, listed first on Salary Heads. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-salary-heads.view");
  return ok({ items: await builtInHeadRows(ctx.businessId) });
});
