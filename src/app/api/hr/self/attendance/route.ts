import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, hasPermission, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { myAttendance } from "@/lib/hr/attendance";
import { businessTimeZone } from "@/lib/hr/common";
import { todayIn } from "@/lib/hr/calendar";

/**
 * The signed-in employee's attendance for a month. "My attendance" may read
 * any month; "My workspace: overview & punch" only the current one, which is
 * what its punch card shows (today's check-in / check-out).
 */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-self-attendance.view", "hr-self.view"]);
  const sp = req.nextUrl.searchParams;
  const today = todayIn(await businessTimeZone(ctx.businessId));
  const current = { year: today.getUTCFullYear(), month: today.getUTCMonth() + 1 };
  if (!hasPermission(ctx, "hr-self-attendance.view")) return ok(await myAttendance(ctx, current.year, current.month));
  const year = Number(sp.get("year")) || current.year;
  const month = Number(sp.get("month")) || current.month;
  return ok(await myAttendance(ctx, year, Math.min(12, Math.max(1, month))));
});
