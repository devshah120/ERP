import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { labourMonthSheet, saveLabourMonth, labourMonthQuery, saveLabourMonthSchema } from "@/lib/hr/labourMonth";

/** ?year=&month=[&workerId=&contractorId=]: one contract worker's month, day by day (and the workers to choose from). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-contract-attendance-monthly.view");
  return ok(await labourMonthSheet(ctx, labourMonthQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

/** Saves the changed days of one contract worker's month. */
export const PUT = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-contract-attendance-monthly.edit");
  const result = await saveLabourMonth(ctx, saveLabourMonthSchema.parse(await req.json()));
  return okOrHeld(result, (r) => `Attendance saved for ${r.saved} day(s)`);
});
