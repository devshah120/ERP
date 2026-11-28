import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okDecision, okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { z } from "zod";
import { Types } from "mongoose";
import { PayrollRun } from "@/models/hr";
import { getRun, recomputeRun, approveRun, markRunPaid, cancelRun, approveRunSchema, payRunSchema, cancelRunSchema } from "@/lib/hr/payroll";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-payroll.view", "hr-payroll-approve.view", "hr-payroll-disburse.view", "hr-payroll-rollback.view"]);
  const { id } = await params;
  return ok(await getRun(ctx, id));
});

const actionSchema = z.object({ action: z.enum(["recompute", "approve", "pay", "cancel"]) }).passthrough();

/** Workflow: recompute (draft), approve (locks the month), pay. Cancel reverses an approved run or deletes a draft. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id } = await params;
  const body = await req.json();
  const { action } = actionSchema.parse(body);
  if (action === "recompute") {
    requirePermission(ctx, "hr-payroll.process");
    return ok(await recomputeRun(ctx, id), "Payroll recalculated");
  }
  // Each step is its own sub-menu right: approve, disburse, roll back (an approved run) or delete (a draft).
  if (action === "approve") requirePermission(ctx, "hr-payroll-approve.approve");
  if (action === "pay") requirePermission(ctx, "hr-payroll-disburse.edit");
  if (action === "cancel") {
    const run = await PayrollRun.findOne({ _id: Types.ObjectId.isValid(id) ? id : null, businessId: ctx.businessId }, { status: 1 }).lean<{ status: string }>();
    requirePermission(ctx, run?.status === "DRAFT" ? "hr-payroll.process" : "hr-payroll-rollback.edit");
  }
  if (action === "approve") return okDecision(await approveRun(ctx, id, approveRunSchema.parse(body)), "Payroll approved");
  if (action === "pay") return okOrHeld(await markRunPaid(ctx, id, payRunSchema.parse(body)), "Payroll marked paid");
  const result = await cancelRun(ctx, id, cancelRunSchema.parse(body).reason);
  return okOrHeld(result, (r) => (r.status === "DELETED" ? "Draft payroll deleted" : "Payroll cancelled"));
});
