import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { getPayslip } from "@/lib/hr/payroll";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-payroll.view", "hr-payroll-approve.view", "hr-payroll-disburse.view", "hr-payroll-rollback.view"]);
  const { id } = await params;
  return ok(await getPayslip(ctx, id, { self: false }));
});
