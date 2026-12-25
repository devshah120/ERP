import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { chartFiltersSchema, hrDashboardCharts } from "@/lib/hr/dashboardCharts";

/** The HR dashboard's graphical view: ?from&to (yyyy-mm-dd) plus optional department, branch, employment type and gender. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-dashboard.view");
  const p = req.nextUrl.searchParams;
  const filters = chartFiltersSchema.parse({
    from: p.get("from") ?? "",
    to: p.get("to") ?? "",
    departmentId: p.get("departmentId") ?? "",
    branchId: p.get("branchId") ?? "",
    employmentType: p.get("employmentType") ?? "",
    gender: p.get("gender") ?? "",
  });
  return ok(await hrDashboardCharts(ctx, filters));
});
