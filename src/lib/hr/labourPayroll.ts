import mongoose, { Types, type ClientSession } from "mongoose";
import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { toDecimal128 } from "@/lib/documents/decimal128";
import { approvalGate, approvalFingerprint, cancelApproval, holdForApproval } from "@/lib/approvals/service";
import { Contractor, LabourPayrollRun, LabourWageSlip } from "@/models/contractLabour";
import { SALARY_PAYMENT_MODES } from "@/models/hr";
import { Business } from "@/models/Business";
import type { AuthContext } from "@/lib/auth/context";
import { dayKey, toDay } from "./calendar";
import { hoursOf, overtimeReport, type OvertimeRow } from "./contractLabour";
import { incentiveNotInWages } from "./labourIncentive";
import { labourRegister } from "./labourMonth";
import { postLabourAccrual, postLabourPayment, reverseLabourAccrual, labourVoucherState } from "./labourPosting";
import { payrollAccountingOn } from "./payrollPosting";
import { currentStructureKeys, loadLabourStructures, runStructureKey, splitLabourWages, type LabourStructure, type WageHead } from "./labourHeads";
import type { ApprovedRun } from "./attendance";
import { monthLabel, monthQuery, nextHrNumber, objectId, type AnyDoc } from "./common";

/*
 * Labour payroll: a contractor's wages for a month as a run that is approved
 * and paid. The figures are overtimeReport()'s, the same the Overtime
 * Calculation screen shows: day wages + overtime + labour incentive, less what
 * is recovered from the worker. One run per contractor per month, because the
 * contractor is who gets paid.
 *
 *   DRAFT     calculated; recalculated freely, deductions typed in
 *   APPROVED  figures frozen, with the contractor's attendance and incentive
 *             for the month (labourLocks.ts); accrual posted to the books
 *   PAID      payment posted; final
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v === null || v === undefined || v === "" ? "0" : String(v));

export const generateLabourSchema = monthQuery.extend({
  /** Only this contractor; left out = every contractor with wages in the month. */
  contractorId: objectId.optional(),
});
export const payLabourRunSchema = z.object({
  paidOn: z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose the payment date")
    .optional(),
  paymentMode: z.enum(SALARY_PAYMENT_MODES).optional(),
  reference: z.string().trim().max(100).optional().default(""),
});
export const labourDeductionsSchema = z.object({
  rows: z
    .array(
      z.object({
        workerId: objectId,
        amount: z
          .string()
          .trim()
          .regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter the deduction as an amount, e.g. 500 or 500.50"),
        note: z.string().trim().max(200).optional().default(""),
      })
    )
    .min(1, "Nothing to save")
    .max(2000),
});

/* ------------------------------------------------------------------ */
/* Calculation                                                         */
/* ------------------------------------------------------------------ */

/** Only workers with something to be paid for go on the wage sheet. */
const onSheet = (r: OvertimeRow) => d(r.payableDays).gt(0) || r.overtimeMinutes > 0 || d(r.total).gt(0);

/** Everything a worker's pay is worked out from. */
const wageKey = (r: AnyDoc) =>
  [r.presentDays, r.halfDays, r.paidOffDays ?? 0, d(r.dailyWage).toFixed(2), r.overtimeMinutes, d(r.overtimeRate).toFixed(2), d(r.incentiveDays).toString(), d(r.incentiveAmount).toFixed(2)].join("|");

/** Workers whose draft wages no longer match the attendance, wage, overtime terms or incentive as they are now. */
function staleWorkers(slips: AnyDoc[], live: OvertimeRow[]): string[] {
  const before = new Map(slips.map((s) => [String(s.workerId), s]));
  const names: string[] = [];
  for (const r of live) {
    const s = before.get(r.workerId);
    if (!s || wageKey(s) !== wageKey(r)) names.push(r.name);
    before.delete(r.workerId);
  }
  return [...names, ...[...before.values()].map((s) => (s.worker?.name as string) ?? "a worker")];
}

interface Deduction {
  amount: Decimal;
  note: string;
}

function slipDoc(businessId: Types.ObjectId, runId: Types.ObjectId | null, r: OvertimeRow, ded?: Deduction, heads: WageHead[] = []) {
  const gross = d(r.wages).plus(r.overtimeAmount).plus(r.incentiveAmount);
  const deduction = ded?.amount ?? ZERO;
  return {
    businessId,
    runId,
    workerId: new Types.ObjectId(r.workerId),
    worker: { code: r.workerCode, name: r.name },
    presentDays: r.presentDays,
    halfDays: r.halfDays,
    absentDays: r.absentDays,
    paidOffDays: r.paidOffDays,
    payableDays: Number(r.payableDays),
    dailyWage: toDecimal128(d(r.dailyWage)),
    wages: toDecimal128(d(r.wages)),
    heads: heads.map((h) => ({ code: h.code, name: h.name, amount: toDecimal128(h.amount) })),
    overtimeDays: r.overtimeDays,
    overtimeMinutes: r.overtimeMinutes,
    overtimeRate: toDecimal128(d(r.overtimeRate)),
    overtimeAmount: toDecimal128(d(r.overtimeAmount)),
    incentiveDays: Number(r.incentiveDays),
    incentiveAmount: toDecimal128(d(r.incentiveAmount)),
    gross: toDecimal128(gross),
    deduction: toDecimal128(deduction),
    deductionNote: ded?.note ?? "",
    netPay: toDecimal128(gross.minus(deduction)),
  };
}

function runTotals(slips: AnyDoc[]) {
  const sum = (k: string) => slips.reduce<Decimal>((t, s) => t.plus(d(s[k])), ZERO);
  return {
    workerCount: slips.length,
    payableDays: sum("payableDays").toNumber(),
    overtimeMinutes: sum("overtimeMinutes").toNumber(),
    incentiveDays: sum("incentiveDays").toNumber(),
    totalWages: toDecimal128(sum("wages")),
    totalOvertime: toDecimal128(sum("overtimeAmount")),
    totalIncentive: toDecimal128(sum("incentiveAmount")),
    totalGross: toDecimal128(sum("gross")),
    totalDeductions: toDecimal128(sum("deduction")),
    totalNet: toDecimal128(sum("netPay")),
  };
}

/** Who is paid, copied onto the run so later edits to the contractor don't rewrite it. */
const contractorSnapshot = (c: AnyDoc) => ({
  code: c.contractorCode ?? "",
  name: c.name ?? "",
  firmName: c.firmName ?? "",
  panNumber: c.panNumber ?? "",
  paymentMode: c.paymentMode ?? "BANK",
  bankName: c.bankName ?? "",
  bankAccountNumber: c.bankAccountNumber ?? "",
  ifscCode: c.ifscCode ?? "",
});

const notDraft = () => AppError.conflict("This labour payroll is no longer a draft. Refresh the page.", "LABOUR_PAYROLL_NOT_DRAFT");
const changedMeanwhile = () => AppError.conflict("This labour payroll was changed by someone else. Refresh the page.", "LABOUR_PAYROLL_CHANGED");

/**
 * Each worker's wages split by the contractor's salary structure, and the
 * workers whose wages it can't split (left unsplit, named in `problem`).
 */
function splitAll(structure: LabourStructure | undefined, rows: OvertimeRow[]) {
  const heads = new Map<string, WageHead[]>();
  const failed: string[] = [];
  let reason = "";
  if (structure) {
    for (const r of rows) {
      try {
        heads.set(r.workerId, splitLabourWages(structure, r.wages));
      } catch (err) {
        failed.push(r.name);
        reason ||= err instanceof Error ? err.message : String(err);
      }
    }
  }
  const problem = failed.length > 0 ? `${structure?.name}: the wages of ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? ` and ${failed.length - 5} more` : ""} are not split. ${reason}` : "";
  return { heads, problem };
}

/**
 * Writes a draft's slips and totals from `rows`, keeping the deductions typed
 * in, with the wages split by the contractor's salary structure. Returns the
 * workers whose deduction went because they have no wages now.
 */
async function writeDraft(ctx: AuthContext, runId: Types.ObjectId, contractor: AnyDoc, rows: OvertimeRow[], session: ClientSession): Promise<string[]> {
  const old = await LabourWageSlip.find({ businessId: ctx.businessId, runId, deduction: { $gt: 0 } }, { workerId: 1, worker: 1, deduction: 1, deductionNote: 1 })
    .session(session)
    .lean<AnyDoc[]>();
  const kept = new Map<string, Deduction>(old.map((s) => [String(s.workerId), { amount: d(s.deduction), note: s.deductionNote ?? "" }]));
  const structure = contractor.salaryStructureId
    ? (await loadLabourStructures(ctx.businessId, [contractor.salaryStructureId])).get(String(contractor.salaryStructureId))
    : undefined;
  const { heads, problem } = splitAll(structure, rows);
  const slips = rows.map((r) => slipDoc(ctx.businessId, runId, r, kept.get(r.workerId), heads.get(r.workerId)));
  const res = await LabourPayrollRun.updateOne(
    { _id: runId, businessId: ctx.businessId, status: "DRAFT" },
    {
      $set: {
        ...runTotals(slips),
        contractor: contractorSnapshot(contractor),
        salaryStructureId: structure ? new Types.ObjectId(structure.id) : null,
        salaryStructure: structure ? { code: structure.code, name: structure.name, updatedAt: structure.updatedAt } : null,
        headsProblem: problem,
        updatedBy: ctx.userId,
      },
    },
    { session }
  );
  if (res.matchedCount === 0) throw notDraft();
  await LabourWageSlip.deleteMany({ businessId: ctx.businessId, runId }, { session });
  if (slips.length > 0) await LabourWageSlip.insertMany(slips, { session });
  const now = new Set(rows.map((r) => r.workerId));
  return old.filter((s) => !now.has(String(s.workerId))).map((s) => (s.worker?.name as string) ?? "a worker");
}

/** The contractor's salary structure was changed (or edited) after this draft was split. */
const structureChanged = (run: AnyDoc, keys: Map<string, string>) => (keys.get(String(run.contractorId)) ?? "") !== runStructureKey(run);

async function loadRun(ctx: AuthContext, id: string): Promise<AnyDoc> {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Labour payroll not found");
  const run = await LabourPayrollRun.findOne({ _id: id, businessId: ctx.businessId }).lean<AnyDoc>();
  if (!run) throw AppError.notFound("Labour payroll not found");
  return run;
}

const slipsOf = (ctx: AuthContext, runId: unknown) => LabourWageSlip.find({ businessId: ctx.businessId, runId }).sort({ "worker.code": 1 }).lean<AnyDoc[]>();

/** The contractor's wages as they would be calculated now. */
const liveRows = async (ctx: AuthContext, run: AnyDoc) => (await overtimeReport(ctx, run.year, run.month, String(run.contractorId))).rows.filter(onSheet);

async function inTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    return (await session.withTransaction(() => fn(session))) as T;
  } finally {
    await session.endSession();
  }
}

const audit = (
  ctx: AuthContext,
  action: "CREATE" | "UPDATE" | "DELETE" | "CANCEL",
  extra: { documentId?: Types.ObjectId; newValue?: Record<string, unknown>; reason?: string }
) => recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action, module: "hr.labour-payroll", documentType: "LabourPayrollRun", ...extra });

/* ------------------------------------------------------------------ */
/* Generate and correct                                                */
/* ------------------------------------------------------------------ */

/**
 * Drafts the month's wages: a run for every contractor with wages and none
 * yet, and a recalculation of drafts that are out of date. Approved and paid
 * ones are left alone.
 */
export async function generateLabourPayroll(ctx: AuthContext, input: z.infer<typeof generateLabourSchema>) {
  const { year, month, contractorId } = input;
  const [report, runs] = await Promise.all([
    overtimeReport(ctx, year, month, contractorId),
    LabourPayrollRun.find({ businessId: ctx.businessId, year, month, status: { $ne: "CANCELLED" }, ...(contractorId ? { contractorId } : {}) }).lean<AnyDoc[]>(),
  ]);
  const rowsBy = new Map<string, OvertimeRow[]>();
  for (const r of report.rows.filter(onSheet)) rowsBy.set(r.contractorId, [...(rowsBy.get(r.contractorId) ?? []), r]);
  if (rowsBy.size === 0 && runs.length === 0) {
    throw AppError.badRequest(`No labour wages in ${monthLabel(month, year)}. Mark the workers' days on Labour Attendance first.`, "NO_LABOUR_WAGES");
  }

  const drafts = runs.filter((r) => r.status === "DRAFT");
  const [slips, keys] = await Promise.all([
    LabourWageSlip.find({ businessId: ctx.businessId, runId: { $in: drafts.map((r) => r._id) } }).lean<AnyDoc[]>(),
    currentStructureKeys(ctx.businessId, drafts.map((r) => r.contractorId)),
  ]);
  const stale = drafts.filter(
    (r) => structureChanged(r, keys) || staleWorkers(slips.filter((s) => String(s.runId) === String(r._id)), rowsBy.get(String(r.contractorId)) ?? []).length > 0
  );
  const started = new Set(runs.map((r) => String(r.contractorId)));
  const fresh = [...rowsBy.keys()].filter((id) => !started.has(id));
  if (fresh.length === 0 && stale.length === 0) {
    throw AppError.badRequest(`Labour wages for ${monthLabel(month, year)} are already generated and up to date.`, "NOTHING_TO_GENERATE");
  }

  const contractorDocs = await Contractor.find({ businessId: ctx.businessId, _id: { $in: [...fresh, ...stale.map((r) => String(r.contractorId))] } }).lean<AnyDoc[]>();
  const contractors = new Map(contractorDocs.map((c) => [String(c._id), c]));
  const result = await inTransaction(async (session) => {
    const created: { id: string; runNumber: string; contractor: string }[] = [];
    const lostDeductions: string[] = [];
    for (const id of fresh) {
      const contractor = contractors.get(id)!;
      const runNumber = await nextHrNumber(ctx.businessId, "HR_LABOUR_PAYROLL", "LPR", session);
      const [run] = await LabourPayrollRun.create(
        [{ businessId: ctx.businessId, runNumber, year, month, contractorId: contractor._id, status: "DRAFT", createdBy: ctx.userId, updatedBy: ctx.userId }],
        { session }
      );
      await writeDraft(ctx, run._id, contractor, rowsBy.get(id)!, session);
      created.push({ id: String(run._id), runNumber, contractor: contractor.name });
    }
    for (const r of stale) {
      lostDeductions.push(...(await writeDraft(ctx, r._id, contractors.get(String(r.contractorId)) ?? {}, rowsBy.get(String(r.contractorId)) ?? [], session)));
    }
    return { created, recalculated: stale.length, lostDeductions };
  });
  await audit(ctx, "CREATE", { newValue: { period: monthLabel(month, year), created: result.created.map((r) => r.runNumber), recalculated: stale.map((r) => r.runNumber) } });
  return result;
}

/** Works a draft out again from today's attendance, wages, overtime terms and incentive. */
export async function recomputeLabourRun(ctx: AuthContext, id: string) {
  const run = await loadRun(ctx, id);
  if (run.status !== "DRAFT") throw notDraft();
  const [rows, contractor] = await Promise.all([liveRows(ctx, run), Contractor.findOne({ _id: run.contractorId, businessId: ctx.businessId }).lean<AnyDoc>()]);
  if (!contractor) throw AppError.notFound("Contractor not found");
  const lostDeductions = await inTransaction((session) => writeDraft(ctx, run._id, contractor, rows, session));
  await audit(ctx, "UPDATE", { documentId: run._id, reason: "Recalculated" });
  return { id, workers: rows.length, lostDeductions };
}

/** Sets what is recovered from workers (advance, canteen, damage) on a draft; 0 clears it. */
export async function saveLabourDeductions(ctx: AuthContext, id: string, input: z.infer<typeof labourDeductionsSchema>) {
  const run = await loadRun(ctx, id);
  if (run.status !== "DRAFT") throw notDraft();
  await inTransaction(async (session) => {
    const slips = await LabourWageSlip.find({ businessId: ctx.businessId, runId: run._id }).session(session).lean<AnyDoc[]>();
    const by = new Map(slips.map((s) => [String(s.workerId), s]));
    for (const r of input.rows) {
      const s = by.get(r.workerId);
      if (!s) throw AppError.badRequest("One of the workers is not on this wage sheet. Refresh the page.", "WORKER_NOT_ON_SHEET");
      const amount = new Decimal(r.amount);
      if (amount.gt(d(s.gross))) {
        throw AppError.badRequest(`${s.worker?.name}: the deduction can't be more than the ${d(s.gross).toFixed(2)} earned.`, "DEDUCTION_TOO_HIGH");
      }
      Object.assign(s, { deduction: toDecimal128(amount), deductionNote: amount.gt(0) ? r.note : "", netPay: toDecimal128(d(s.gross).minus(amount)) });
    }
    const res = await LabourPayrollRun.updateOne(
      { _id: run._id, businessId: ctx.businessId, status: "DRAFT" },
      { $set: { ...runTotals([...by.values()]), updatedBy: ctx.userId } },
      { session }
    );
    if (res.matchedCount === 0) throw notDraft();
    await LabourWageSlip.bulkWrite(
      input.rows.map((r) => {
        const s = by.get(r.workerId)!;
        return {
          updateOne: {
            filter: { _id: s._id, businessId: ctx.businessId },
            update: { $set: { deduction: s.deduction, deductionNote: s.deductionNote, netPay: s.netPay } },
          },
        };
      }),
      { session }
    );
  });
  await audit(ctx, "UPDATE", { documentId: run._id, newValue: { deductions: input.rows } });
  return { id, saved: input.rows.length };
}

/* ------------------------------------------------------------------ */
/* Approve, pay, cancel                                                */
/* ------------------------------------------------------------------ */

/** What an approver signs off; different figures restart approval. */
function approvalRecord(run: AnyDoc) {
  return {
    id: run._id,
    number: run.runNumber,
    summary: `${run.contractor?.name} · ${monthLabel(run.month, run.year)} · ${run.workerCount} worker(s)`,
    amount: d(run.totalNet).toFixed(2),
    requestedByUserId: run.createdBy ?? null,
    fingerprint: approvalFingerprint([
      String(run.contractorId),
      run.year,
      run.month,
      run.workerCount,
      ...[run.totalWages, run.totalOvertime, run.totalIncentive, run.totalDeductions, run.totalNet].map((v) => d(v).toFixed(2)),
    ]),
  };
}

/** Rejection from the approval queue: the run stays a draft to correct or delete. */
export async function rejectLabourRunApproval(ctx: AuthContext, id: string, note: string) {
  const run = await loadRun(ctx, id);
  if (run.status !== "DRAFT") throw notDraft();
  await approvalGate(ctx, "hr-labour-payroll", approvalRecord(run), "reject", note);
  return { id, status: "DRAFT" };
}

/** Freezes the wages with the contractor's attendance and incentive for the month. Refuses a draft that is out of date. */
export async function approveLabourRun(ctx: AuthContext, id: string) {
  const run = await loadRun(ctx, id);
  if (run.status !== "DRAFT") throw notDraft();
  const [slips, live, keys] = await Promise.all([slipsOf(ctx, run._id), liveRows(ctx, run), currentStructureKeys(ctx.businessId, [run.contractorId])]);
  if (structureChanged(run, keys)) {
    throw new AppError("The contractor's salary structure changed after these wages were calculated. Recalculate before approving.", 409, "LABOUR_PAYROLL_STALE");
  }
  const stale = staleWorkers(slips, live);
  if (stale.length > 0) {
    throw new AppError(
      `Attendance, wages, overtime or incentive changed after these wages were calculated (${stale.slice(0, 5).join(", ")}${stale.length > 5 ? "…" : ""}). Recalculate before approving.`,
      409,
      "LABOUR_PAYROLL_STALE",
      stale
    );
  }
  if (slips.length === 0) throw AppError.badRequest("There are no wages on this labour payroll.", "LABOUR_PAYROLL_EMPTY");
  const negative = slips.filter((s) => d(s.netPay).lt(0));
  if (negative.length > 0) {
    throw AppError.badRequest(`Deductions are more than the pay of ${negative.map((s) => s.worker?.name).join(", ")}. Lower them first.`, "DEDUCTION_TOO_HIGH");
  }

  const gate = await approvalGate(ctx, "hr-labour-payroll", approvalRecord(run), "approve");
  if (!gate.proceed) return { id, status: "DRAFT", approvalMessage: gate.message };

  await inTransaction(async (session) => {
    // updatedAt: the figures checked above are the ones approved.
    const res = await LabourPayrollRun.updateOne(
      { _id: run._id, businessId: ctx.businessId, status: "DRAFT", updatedAt: run.updatedAt },
      { $set: { status: "APPROVED", approvedByUserId: ctx.userId, approvedAt: new Date(), updatedBy: ctx.userId } },
      { session }
    );
    if (res.matchedCount === 0) throw changedMeanwhile();
    await postLabourAccrual(ctx, run, session);
  });
  await audit(ctx, "UPDATE", { documentId: run._id, newValue: { status: "APPROVED", net: d(run.totalNet).toFixed(2) } });
  return { id, status: "APPROVED" };
}

const runDetails = (run: AnyDoc) => [
  { label: "Labour payroll", value: `${run.runNumber} · ${monthLabel(run.month, run.year)}` },
  { label: "Contractor", value: String(run.contractor?.name ?? "") },
  { label: "Workers", value: String(run.workerCount) },
  { label: "Wages", value: d(run.totalWages).toFixed(2) },
  { label: "Overtime", value: d(run.totalOvertime).toFixed(2) },
  { label: "Incentive", value: d(run.totalIncentive).toFixed(2) },
  { label: "Deductions", value: d(run.totalDeductions).toFixed(2) },
  { label: "Net to pay", value: d(run.totalNet).toFixed(2) },
];

export async function payLabourRun(ctx: AuthContext, id: string, input: z.infer<typeof payLabourRunSchema>, opts: ApprovedRun = {}) {
  const run = await loadRun(ctx, id);
  if (run.status !== "APPROVED") throw AppError.badRequest("Approve the wages before marking them paid.", "LABOUR_PAYROLL_NOT_APPROVED");
  const paymentMode: string = input.paymentMode ?? run.contractor?.paymentMode ?? "BANK";
  if (!opts.approved) {
    const held = await holdForApproval(ctx, {
      document: "hr-labour-payroll-pay",
      targetKey: `labour-payroll:${run._id}`,
      recordId: run._id,
      number: run.runNumber,
      summary: `Pay ${run.contractor?.name} for ${monthLabel(run.month, run.year)}: ${run.workerCount} worker(s), net ${d(run.totalNet).toFixed(2)}`,
      details: [...runDetails(run), { label: "Paid on", value: input.paidOn || "Today" }, { label: "Mode", value: paymentMode }, { label: "Reference", value: input.reference }],
      amount: d(run.totalNet).toFixed(2),
      payload: { id: String(run._id), input },
    });
    if (held) return held;
  }
  const paid = { paidAt: input.paidOn ? toDay(input.paidOn) : new Date(), paymentMode, paymentReference: input.reference };
  await inTransaction(async (session) => {
    const res = await LabourPayrollRun.updateOne(
      { _id: run._id, businessId: ctx.businessId, status: "APPROVED" },
      { $set: { status: "PAID", ...paid, updatedBy: ctx.userId } },
      { session }
    );
    if (res.matchedCount === 0) throw changedMeanwhile();
    await postLabourPayment(ctx, { ...run, ...paid }, session);
  });
  await audit(ctx, "UPDATE", { documentId: run._id, newValue: { status: "PAID", mode: paymentMode, reference: input.reference } });
  return { id, status: "PAID" };
}

/** A draft is deleted. An approved run is cancelled: its accrual is reversed and the month opens again. A paid one is final. */
export async function cancelLabourRun(ctx: AuthContext, id: string, reason: string, opts: ApprovedRun = {}) {
  const run = await loadRun(ctx, id);
  if (run.status === "PAID") throw AppError.badRequest("Paid labour wages can't be cancelled.", "LABOUR_PAYROLL_PAID");
  if (run.status === "CANCELLED") throw AppError.badRequest("This labour payroll is already cancelled.", "LABOUR_PAYROLL_CANCELLED");
  const wasDraft = run.status === "DRAFT";
  if (!wasDraft && !opts.approved) {
    const held = await holdForApproval(ctx, {
      document: "hr-labour-payroll-rollback",
      targetKey: `labour-payroll:${run._id}`,
      recordId: run._id,
      number: run.runNumber,
      summary: `Cancel approved wages ${run.runNumber} of ${run.contractor?.name} for ${monthLabel(run.month, run.year)}`,
      details: [...runDetails(run), { label: "Reason", value: reason }],
      amount: d(run.totalNet).toFixed(2),
      payload: { id: String(run._id), reason },
    });
    if (held) return held;
  }
  await inTransaction(async (session) => {
    const filter = { _id: run._id, businessId: ctx.businessId, status: run.status };
    if (wasDraft) {
      if ((await LabourPayrollRun.deleteOne(filter, { session })).deletedCount === 0) throw changedMeanwhile();
      await LabourWageSlip.deleteMany({ businessId: ctx.businessId, runId: run._id }, { session });
      return;
    }
    const res = await LabourPayrollRun.updateOne(filter, { $set: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason, updatedBy: ctx.userId } }, { session });
    if (res.matchedCount === 0) throw changedMeanwhile();
    await reverseLabourAccrual(ctx, run, reason, session);
  });
  await audit(ctx, wasDraft ? "DELETE" : "CANCEL", { documentId: run._id, reason });
  // A deleted draft can no longer be approved: close its open approval.
  if (wasDraft) await cancelApproval(ctx.businessId, "hr-labour-payroll", run._id);
  return { id, status: wasDraft ? "DELETED" : "CANCELLED" };
}

/** Posts the vouchers that could not be posted when the run was approved or paid (the books were not ready). */
export async function postLabourVouchers(ctx: AuthContext, id: string) {
  const run = await loadRun(ctx, id);
  if (!["APPROVED", "PAID"].includes(run.status)) throw AppError.badRequest("Only approved or paid labour wages are posted to the books.", "LABOUR_PAYROLL_NOT_APPROVED");
  if (!(await payrollAccountingOn(ctx))) throw AppError.badRequest("Set up the chart of accounts in ERP first.", "ACCOUNTING_OFF");
  const posted = await inTransaction(async (session) => {
    const numbers: string[] = [];
    for (const step of run.status === "PAID" ? [postLabourAccrual, postLabourPayment] : [postLabourAccrual]) {
      const r = await step(ctx, run, session);
      if (r.skipped) throw AppError.badRequest(r.skipped, "VOUCHER_NOT_POSTED");
      if (r.voucher) numbers.push(r.voucher.voucherNumber);
    }
    return numbers;
  });
  if (posted.length > 0) await audit(ctx, "UPDATE", { documentId: run._id, newValue: { vouchersPosted: posted } });
  return { id, posted };
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

const figures = (r: AnyDoc) => ({
  workers: r.workerCount as number,
  payableDays: r.payableDays as number,
  overtimeMinutes: r.overtimeMinutes as number,
  overtimeHours: hoursOf(r.overtimeMinutes),
  incentiveDays: r.incentiveDays as number,
  wages: d(r.totalWages).toFixed(2),
  overtimeAmount: d(r.totalOvertime).toFixed(2),
  incentiveAmount: d(r.totalIncentive).toFixed(2),
  gross: d(r.totalGross).toFixed(2),
  deductions: d(r.totalDeductions).toFixed(2),
  net: d(r.totalNet).toFixed(2),
});

/** The month: every contractor with wages, their run if generated, and what is still missing from the wages. */
export async function labourPayrollMonth(ctx: AuthContext, year: number, month: number) {
  const [report, all, incentiveDue] = await Promise.all([
    overtimeReport(ctx, year, month),
    LabourPayrollRun.find({ businessId: ctx.businessId, year, month }).sort({ createdAt: -1 }).lean<AnyDoc[]>(),
    incentiveNotInWages(ctx, year, month),
  ]);
  const live = report.rows.filter(onSheet);
  const runs = all.filter((r) => r.status !== "CANCELLED");
  const draftRuns = runs.filter((r) => r.status === "DRAFT");
  const [slips, keys] = await Promise.all([
    LabourWageSlip.find({ businessId: ctx.businessId, runId: { $in: draftRuns.map((r) => r._id) } }).lean<AnyDoc[]>(),
    currentStructureKeys(ctx.businessId, draftRuns.map((r) => r.contractorId)),
  ]);
  const ids = [...new Set([...live.map((r) => r.contractorId), ...runs.map((r) => String(r.contractorId))])];

  const rows = ids.map((id) => {
    const mine = live.filter((r) => r.contractorId === id);
    const run = runs.find((r) => String(r.contractorId) === id);
    return {
      contractorId: id,
      contractor: (run?.contractor?.name ?? mine[0]?.contractor ?? "") as string,
      runId: run ? String(run._id) : null,
      runNumber: (run?.runNumber ?? "") as string,
      status: (run?.status ?? "NOT_GENERATED") as string,
      /** Workers whose wages changed since the draft was calculated. */
      stale: run?.status === "DRAFT" ? staleWorkers(slips.filter((s) => String(s.runId) === String(run._id)), mine).length : 0,
      /** Draft only: split by a salary structure that has since changed. */
      structureChanged: run?.status === "DRAFT" ? structureChanged(run, keys) : false,
      // Not generated yet: what it would come to.
      ...figures(run ?? runTotals(mine.map((r) => slipDoc(ctx.businessId, null, r)))),
    };
  });
  rows.sort((a, b) => a.contractor.localeCompare(b.contractor));
  const sum = (k: "gross" | "deductions" | "net" | "wages" | "overtimeAmount" | "incentiveAmount") => rows.reduce((t, r) => t.plus(r[k]), ZERO).toFixed(2);
  const open = new Set(rows.filter((r) => ["NOT_GENERATED", "DRAFT"].includes(r.status)).map((r) => r.contractorId));

  return {
    year,
    month,
    period: monthLabel(month, year),
    rows,
    totals: {
      workers: rows.reduce((t, r) => t + r.workers, 0),
      incentiveDays: rows.reduce((t, r) => t.plus(r.incentiveDays), ZERO).toNumber(),
      overtimeHours: hoursOf(rows.reduce((t, r) => t + r.overtimeMinutes, 0)),
      wages: sum("wages"),
      overtimeAmount: sum("overtimeAmount"),
      incentiveAmount: sum("incentiveAmount"),
      gross: sum("gross"),
      deductions: sum("deductions"),
      net: sum("net"),
    },
    toGenerate: rows.filter((r) => r.status === "NOT_GENERATED" || r.stale > 0 || r.structureChanged).length,
    checks: {
      incentiveDue,
      /** Worked, or did overtime, with no rate to be paid at. */
      noRate: live
        .filter((r) => open.has(r.contractorId) && ((d(r.payableDays).gt(0) && d(r.dailyWage).lte(0)) || (r.overtimeMinutes > 0 && d(r.overtimeRate).lte(0))))
        .map((r) => ({ workerId: r.workerId, name: r.name, contractor: r.contractor, missing: d(r.dailyWage).lte(0) ? "day wage" : "overtime rate" })),
    },
    cancelled: all
      .filter((r) => r.status === "CANCELLED")
      .map((r) => ({ id: String(r._id), runNumber: r.runNumber as string, contractor: (r.contractor?.name ?? "") as string, reason: (r.cancelReason ?? "") as string })),
  };
}

export async function getLabourRun(ctx: AuthContext, id: string) {
  const run = await loadRun(ctx, id);
  const draft = run.status === "DRAFT";
  const [slips, live, register, vouchers, keys] = await Promise.all([
    slipsOf(ctx, run._id),
    draft ? liveRows(ctx, run) : Promise.resolve([]),
    draft ? labourRegister(ctx, run.year, run.month, String(run.contractorId)) : Promise.resolve(null),
    labourVoucherState(ctx, run),
    draft ? currentStructureKeys(ctx.businessId, [run.contractorId]) : Promise.resolve(new Map<string, string>()),
  ]);
  const c = run.contractor ?? {};
  // The head columns, in the structure's order, with their totals.
  const headTotals = new Map<string, { code: string; name: string; total: Decimal }>();
  for (const s of slips) {
    for (const h of (s.heads ?? []) as AnyDoc[]) {
      const t = headTotals.get(h.code) ?? { code: h.code as string, name: (h.name || h.code) as string, total: ZERO };
      headTotals.set(h.code, { ...t, total: t.total.plus(d(h.amount)) });
    }
  }
  return {
    run: {
      id: String(run._id),
      runNumber: run.runNumber as string,
      year: run.year as number,
      month: run.month as number,
      period: monthLabel(run.month, run.year),
      status: run.status as string,
      contractorId: String(run.contractorId),
      contractor: {
        code: (c.code ?? "") as string,
        name: (c.name ?? "") as string,
        firmName: (c.firmName ?? "") as string,
        panNumber: (c.panNumber ?? "") as string,
        paymentMode: (c.paymentMode ?? "BANK") as string,
        bankName: (c.bankName ?? "") as string,
        bankAccountNumber: (c.bankAccountNumber ?? "") as string,
        ifscCode: (c.ifscCode ?? "") as string,
      },
      ...figures(run),
      /** The salary structure the wages are split by, if any, and its heads with their totals. */
      salaryStructure: run.salaryStructureId ? { code: (run.salaryStructure?.code ?? "") as string, name: (run.salaryStructure?.name ?? "") as string } : null,
      heads: [...headTotals.values()].map((h) => ({ code: h.code, name: h.name, total: h.total.toFixed(2) })),
      headsProblem: (run.headsProblem ?? "") as string,
      paidOn: run.paidAt ? dayKey(toDay(run.paidAt)) : null,
      paymentMode: (run.paymentMode ?? "") as string,
      paymentReference: (run.paymentReference ?? "") as string,
      cancelReason: (run.cancelReason ?? "") as string,
    },
    slips: slips.map((s) => ({
      workerId: String(s.workerId),
      workerCode: (s.worker?.code ?? "") as string,
      name: (s.worker?.name ?? "") as string,
      presentDays: s.presentDays as number,
      halfDays: s.halfDays as number,
      absentDays: s.absentDays as number,
      paidOffDays: (s.paidOffDays ?? 0) as number,
      payableDays: s.payableDays as number,
      dailyWage: d(s.dailyWage).toFixed(2),
      wages: d(s.wages).toFixed(2),
      /** Head code → amount; empty when the wages are not split. */
      heads: Object.fromEntries(((s.heads ?? []) as AnyDoc[]).map((h) => [h.code as string, d(h.amount).toFixed(2)])) as Record<string, string>,
      overtimeDays: s.overtimeDays as number,
      overtimeHours: hoursOf(s.overtimeMinutes),
      overtimeRate: d(s.overtimeRate).toFixed(2),
      overtimeAmount: d(s.overtimeAmount).toFixed(2),
      incentiveDays: s.incentiveDays as number,
      incentiveAmount: d(s.incentiveAmount).toFixed(2),
      gross: d(s.gross).toFixed(2),
      deduction: d(s.deduction).toFixed(2),
      deductionNote: (s.deductionNote ?? "") as string,
      netPay: d(s.netPay).toFixed(2),
    })),
    /** Draft only: workers whose wages are out of date, and working days nobody marked (not paid). */
    stale: draft ? staleWorkers(slips, live) : [],
    /** Draft only: the contractor's salary structure changed after the wages were split. */
    structureChanged: draft ? structureChanged(run, keys) : false,
    unmarked: (register?.rows ?? []).filter((r) => r.summary.unmarked > 0).map((r) => ({ workerId: r.workerId, name: r.name, days: r.summary.unmarked })),
    vouchers,
  };
}

/** The run with the business letterhead, for the printed wage sheet. */
export async function labourRunForPrint(ctx: AuthContext, id: string) {
  const [data, b] = await Promise.all([getLabourRun(ctx, id), Business.findById(ctx.businessId, { legalName: 1, address: 1, city: 1, state: 1 }).lean<AnyDoc>()]);
  return { ...data, business: { name: (b?.legalName ?? "") as string, address: [b?.address, b?.city, b?.state].filter(Boolean).join(", ") } };
}
