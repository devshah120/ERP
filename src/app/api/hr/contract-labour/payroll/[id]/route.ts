import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okDecision, okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { LabourPayrollRun } from "@/models/contractLabour";
import {
  approveLabourRun,
  cancelLabourRun,
  getLabourRun,
  labourDeductionsSchema,
  payLabourRun,
  payLabourRunSchema,
  postLabourVouchers,
  recomputeLabourRun,
  saveLabourDeductions,
} from "@/lib/hr/labourPayroll";
import { cancelRunSchema } from "@/lib/hr/payroll";
import { buildExportResponse } from "@/lib/export/exporter";
import { screenColumns } from "@/lib/export/shared";

/** A contractor's wage sheet for a month; ?format=xlsx|csv downloads it. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-payroll.view");
  const { id } = await params;
  const data = await getLabourRun(ctx, id);
  const format = req.nextUrl.searchParams.get("format");
  if (format !== "xlsx" && format !== "csv") return ok(data);

  const { run, slips } = data;
  return buildExportResponse(
    {
      title: `Labour Wages ${run.contractor.name} ${run.period}`,
      filterNote: `${run.runNumber} (${run.status.toLowerCase()}). Gross = day wage × days paid + overtime + incentive.`,
      // `view`: the column on screen, so the file has the columns chosen there.
      columns: screenColumns(
        [
        { key: "workerCode", label: "Worker code", view: "worker" },
        { key: "name", label: "Worker", view: "worker" },
        { key: "presentDays", label: "Present", type: "number", view: "payableDays" },
        { key: "halfDays", label: "Half days", type: "number", view: "payableDays" },
        { key: "absentDays", label: "Absent", type: "number", view: "payableDays" },
        { key: "payableDays", label: "Days paid", type: "number" },
        { key: "dailyWage", label: "Day wage", type: "money" },
        { key: "wages", label: "Wages", type: "money" },
        // The salary structure's split of the wages, as on screen.
        ...run.heads.map((h) => ({ key: `head:${h.code}`, label: h.name, type: "money" })),
        { key: "overtimeHours", label: "OT hours", type: "number" },
        { key: "overtimeRate", label: "OT rate / hr", type: "money" },
        { key: "overtimeAmount", label: "OT amount", type: "money" },
        { key: "incentiveDays", label: "Incentive days", type: "number" },
        { key: "incentiveAmount", label: "Incentive", type: "money" },
        { key: "gross", label: "Gross", type: "money" },
        { key: "deduction", label: "Deduction", type: "money" },
        { key: "deductionNote", label: "Deducted for" },
        { key: "netPay", label: "Net pay", type: "money" },
        ],
        req.nextUrl.searchParams
      ),
      rows: slips.map((s) => ({ ...s, ...Object.fromEntries(Object.entries(s.heads).map(([code, amount]) => [`head:${code}`, amount])) })),
      totals: {
        payableDays: String(run.payableDays),
        wages: run.wages,
        overtimeHours: run.overtimeHours,
        overtimeAmount: run.overtimeAmount,
        incentiveDays: String(run.incentiveDays),
        incentiveAmount: run.incentiveAmount,
        gross: run.gross,
        deduction: run.deductions,
        netPay: run.net,
        ...Object.fromEntries(run.heads.map((h) => [`head:${h.code}`, h.total])),
      },
      summary: [
        { label: "Contractor", value: `${run.contractor.name} (${run.contractor.code})` },
        { label: "Workers", value: String(run.workers) },
        { label: "Net to pay", value: run.net },
      ],
    },
    format
  );
});

const actionSchema = z.object({ action: z.enum(["recompute", "deductions", "approve", "pay", "cancel", "post-vouchers"]) }).passthrough();

/** Workflow: recompute and deductions (draft), approve (locks the month), pay. Cancel deletes a draft or rolls back an approved run. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id } = await params;
  const body = await req.json();
  const { action } = actionSchema.parse(body);

  if (action === "recompute" || action === "deductions") {
    requirePermission(ctx, "hr-labour-payroll.process");
    if (action === "recompute") return ok(await recomputeLabourRun(ctx, id), "Wages recalculated");
    return ok(await saveLabourDeductions(ctx, id, labourDeductionsSchema.parse(body)), "Deductions saved");
  }
  if (action === "cancel") {
    const run = await LabourPayrollRun.findOne({ _id: Types.ObjectId.isValid(id) ? id : null, businessId: ctx.businessId }, { status: 1 }).lean<{ status: string }>();
    requirePermission(ctx, run?.status === "DRAFT" ? "hr-labour-payroll.process" : "hr-labour-payroll.approve");
    const result = await cancelLabourRun(ctx, id, cancelRunSchema.parse(body).reason);
    return okOrHeld(result, (r) => (r.status === "DELETED" ? "Draft wages deleted" : "Labour payroll cancelled"));
  }
  requirePermission(ctx, "hr-labour-payroll.approve");
  if (action === "approve") return okDecision(await approveLabourRun(ctx, id), "Labour wages approved");
  if (action === "pay") return okOrHeld(await payLabourRun(ctx, id, payLabourRunSchema.parse(body)), "Labour wages marked paid");
  return ok(await postLabourVouchers(ctx, id), "Vouchers posted");
});
