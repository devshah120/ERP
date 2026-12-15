import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { labourRegister } from "@/lib/hr/labourMonth";
import { monthQuery } from "@/lib/hr/common";
import { monthLabel } from "@/lib/hr/payroll";
import { buildExportResponse } from "@/lib/export/exporter";
import { screenColumns } from "@/lib/export/shared";

/** ?year=&month=[&contractorId=]: month grid of day codes per contract worker; ?format=xlsx|csv downloads it. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-contract-attendance-register.view");
  const sp = req.nextUrl.searchParams;
  const { year, month } = monthQuery.parse({ year: sp.get("year"), month: sp.get("month") });
  const contractorId = sp.get("contractorId") || undefined;
  const reg = await labourRegister(ctx, year, month, contractorId);

  const format = sp.get("format");
  if (format === "xlsx" || format === "csv") {
    const contractor = reg.contractors.find((c) => c.id === contractorId);
    return buildExportResponse(
      {
        title: `Labour Attendance Register ${monthLabel(month, year)}`,
        filterNote:
          `${contractor ? `Contractor: ${contractor.name}. ` : ""}P present, A absent, HD half day, H holiday, WO weekly off, - not marked (not paid)` +
          `${contractorId ? ", OC worked for another contractor (not counted here)" : ""}. Payable = present + half of each half day.`,
        // `view`: the register's column on screen, so the file has the columns chosen there.
        columns: screenColumns(
          [
          { key: "workerCode", label: "Worker code", view: "worker" },
          { key: "name", label: "Worker", view: "worker" },
          { key: "contractors", label: "Contractor", view: "worker" },
          ...reg.days.map((d) => ({ key: `d${d.day}`, label: String(d.day), view: "days" })),
          { key: "present", label: "Present", type: "number" as const },
          { key: "halfDays", label: "Half days", type: "number" as const },
          { key: "absent", label: "Absent", type: "number" as const },
          { key: "unmarked", label: "Not marked", type: "number" as const },
          { key: "payableDays", label: "Payable", type: "number" as const },
          { key: "overtimeHours", label: "OT hours", type: "number" as const },
          ],
          sp
        ),
        rows: reg.rows.map((r) => ({
          workerCode: r.workerCode,
          name: r.name,
          contractors: r.contractors,
          ...Object.fromEntries(r.codes.map((c, i) => [`d${i + 1}`, c])),
          present: r.summary.present,
          halfDays: r.summary.halfDays,
          absent: r.summary.absent,
          unmarked: r.summary.unmarked,
          payableDays: r.summary.payableDays,
          overtimeHours: r.overtimeHours,
        })),
        totals: Object.fromEntries(Object.entries(reg.totals).map(([k, v]) => [k, String(v)])),
      },
      format
    );
  }
  return ok(reg);
});
