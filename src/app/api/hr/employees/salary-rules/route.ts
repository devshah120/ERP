import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { salaryPreviewRules } from "@/lib/hr/payrollSettings";

/** PF / ESI / PT rules and the added salary heads, for the employee form's earnings, deductions and net pay. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-employees.view", "hr-employees.create", "hr-employees.edit"]);
  return ok(await salaryPreviewRules(ctx.businessId));
});
