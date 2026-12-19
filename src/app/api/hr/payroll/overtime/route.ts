import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { overtimeCalculation, postOvertime, overtimeQuery } from "@/lib/hr/overtime";
import { buildExportResponse } from "@/lib/export/exporter";
import { screenColumns } from "@/lib/export/shared";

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
        // `view`: the column on screen, so the file has the columns chosen there.
        columns: screenColumns(
          [
            { key: "employeeCode", label: "Emp. code", view: "employee" },
            { key: "name", label: "Name", view: "employee" },
            { key: "department", label: "Department", view: "employee" },
            { key: "asLabel", label: "OT applicable as", view: "as" },
            { key: "setting", label: "OT setting" },
            { key: "matrix", label: "OT day matrix", view: "setting" },
            { key: "multiplier", label: "Rate (×)", type: "number" },
            { key: "overtimeHours", label: "OT hours (h:mm)", view: "overtimeMinutes" },
            { key: "otDays", label: "OT days", type: "number" },
            { key: "hourlyRate", label: "Hourly rate", type: "money" },
            { key: "dayRate", label: "Day rate", type: "money", view: "hourlyRate" },
            { key: "amount", label: "Overtime pay", type: "money" },
            { key: "leaveType", label: "Credited to", view: "amount" },
            { key: "credited", label: "Leave credited", type: "number", view: "amount" },
            { key: "statusLabel", label: "Status", view: "amount" },
          ],
          sp
        ),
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
  return okOrHeld(await postOvertime(ctx, overtimeQuery.parse(await req.json())), "Overtime added to payroll");
});
