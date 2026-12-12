import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { overtimeCalculation, postOvertime, overtimeQuery } from "@/lib/hr/overtime";
import { buildExportResponse } from "@/lib/export/exporter";

const STATUS_LABELS: Record<string, string> = {
  PAYABLE: "Payable",
  NO_OVERTIME: "No overtime",
  NO_SETTING: "No OT setting assigned",
  AS_LEAVE: "Taken as leave",
  NO_LEAVE_TYPE: "Leave: no OT day matrix / leave type",
};

/** ?year=&month=: each OT-applicable employee's overtime for the month; ?format=xlsx|csv downloads it. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-overtime.view");
  const sp = req.nextUrl.searchParams;
  const q = overtimeQuery.parse({ year: sp.get("year"), month: sp.get("month"), departmentId: sp.get("departmentId") || undefined });
  const result = await overtimeCalculation(ctx, q);

  const format = sp.get("format");
  if (format === "xlsx" || format === "csv") {
    return buildExportResponse(
      {
        title: `Overtime ${result.label}`,
        filterNote: `${result.method === "SUMMARY" ? "Summary method: the month's worked time against the shift hours" : "Daily method: each day's time past the shift hours"}. Hourly rate = monthly gross ÷ days in the month ÷ shift hours. With an OT day matrix, overtime pays OT days × day rate × rate.`,
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "asLabel", label: "OT applicable as" },
          { key: "setting", label: "OT setting" },
          { key: "matrix", label: "OT day matrix" },
          { key: "multiplier", label: "Rate (×)", type: "number" },
          { key: "overtimeHours", label: "OT hours (h:mm)" },
          { key: "otDays", label: "OT days", type: "number" },
          { key: "hourlyRate", label: "Hourly rate", type: "money" },
          { key: "dayRate", label: "Day rate", type: "money" },
          { key: "amount", label: "Overtime pay", type: "money" },
          { key: "leaveType", label: "Credited to" },
          { key: "credited", label: "Leave credited", type: "number" },
          { key: "statusLabel", label: "Status" },
        ],
        rows: result.rows.map((r) => ({ ...r, asLabel: r.otApplicableAs === "LEAVE" ? "Leave" : "Overtime", statusLabel: STATUS_LABELS[r.status] })),
        totals: { amount: result.totals.amount },
        summary: [
          { label: "Employees", value: String(result.totals.employees) },
          { label: "With overtime", value: String(result.totals.payable) },
          { label: "Total overtime pay", value: result.totals.amount },
          { label: "OT days taken as leave", value: String(result.totals.leaveDays) },
        ],
      },
      format
    );
  }
  return ok(result);
});

/** Adds the month's overtime to its payroll as variable pay. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-overtime.process");
  const r = await postOvertime(ctx, overtimeQuery.parse(await req.json()));
  return ok(r);
});
