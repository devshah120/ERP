import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { z } from "zod";
import { payrollReadiness } from "@/lib/hr/payroll";
import { monthQuery, objectId } from "@/lib/hr/common";

const departmentsQuery = z.array(objectId).max(200);

/**
 * What would stop a clean payroll for a month: missing salary or bank details, pending leave, unmarked attendance.
 * `departmentId` (repeatable) checks only the employees a run for those departments would pay.
 */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-payroll.view");
  const sp = req.nextUrl.searchParams;
  const { year, month } = monthQuery.parse({ year: sp.get("year"), month: sp.get("month") });
  const departmentIds = departmentsQuery.parse(sp.getAll("departmentId").filter(Boolean));
  return ok(await payrollReadiness(ctx, year, month, departmentIds));
});
