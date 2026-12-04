import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { leaveCalendarMonth } from "@/lib/hr/leaveCalendar";
import { monthQuery } from "@/lib/hr/common";

/** ?year=&month=: who is on leave on which day, for the HR dashboard's calendar. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-dashboard.view");
  const sp = req.nextUrl.searchParams;
  const { year, month } = monthQuery.parse({ year: sp.get("year"), month: sp.get("month") });
  return ok(await leaveCalendarMonth(ctx, year, month));
});
