import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { generateLabourPayroll, generateLabourSchema, labourPayrollMonth } from "@/lib/hr/labourPayroll";
import { monthQuery } from "@/lib/hr/common";

/** ?year=&month=: every contractor's wages for the month, the run they are on, and what is missing from them. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-payroll.view");
  const sp = req.nextUrl.searchParams;
  const { year, month } = monthQuery.parse({ year: sp.get("year"), month: sp.get("month") });
  return ok(await labourPayrollMonth(ctx, year, month));
});

/** Drafts the month's wages for every contractor (or one), and recalculates drafts that are out of date. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-payroll.process");
  const r = await generateLabourPayroll(ctx, generateLabourSchema.parse(await req.json()));
  return created(r, `${r.created.length} labour payroll(s) generated, ${r.recalculated} recalculated`);
});
