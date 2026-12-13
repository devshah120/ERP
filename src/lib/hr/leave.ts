import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { Attendance, LeaveApplication, LeaveAllocation, LeaveType, LeaveGroup, HrGrade, GradeLeaveGroup, Employee, OtLeaveCredit, DAY_HALVES } from "@/models/hr";
import { migrateLegacyGradeGroups } from "./leaveGroups";
import { recordAudit } from "@/lib/services/auditService";
import { hasPermission, type AuthContext } from "@/lib/auth/context";
import { toDay, dayKey, loadCalendar, shiftFor, workingDays, todayIn, eachDay, dayKind } from "./calendar";
import { attendancePolicy, assertLeaveCancellable, leaveSandwich, sandwichKinds } from "./attendancePolicy";
import { sandwichedLeaveDays, type SandwichKinds } from "./sandwich";
import { assertPayrollOpen, otherHalf, halfLabel, type ApprovedRun } from "./attendance";
import { approvalTurnFor, approvalGate, openApproval, cancelApproval, approvalFingerprint, holdForApproval, approvalActive } from "@/lib/approvals/service";
import { addColumnFilters, refName } from "@/lib/table/serverFilters";
import { nextHrNumber, findEmployee, selfEmployee, employeeLabels, employeeWhere, objectId, escapeRegex, pageQuery, businessTimeZone, type AnyDoc } from "./common";

export const applyLeaveSchema = z
  .object({
    employeeId: objectId.optional(),
    leaveTypeId: objectId,
    fromDate: z.string().trim().min(1, "Choose the first day"),
    toDate: z.string().trim().min(1, "Choose the last day"),
    halfDay: z.coerce.boolean().default(false),
    /** On a half day: the half taken off (the other one is worked). Optional so older app versions still file. */
    leaveHalf: z.enum(["", ...DAY_HALVES]).optional(),
    reason: z.string().trim().max(1000).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (Date.parse(v.toDate) < Date.parse(v.fromDate)) ctx.addIssue({ code: "custom", path: ["toDate"], message: "Last day is before the first day" });
    if (v.halfDay && v.fromDate.slice(0, 10) !== v.toDate.slice(0, 10)) ctx.addIssue({ code: "custom", path: ["halfDay"], message: "A half day is a single date" });
  });

export const decisionSchema = z.object({ note: z.string().trim().max(500).optional().default("") });

export const allocationSchema = z.object({
  employeeId: objectId,
  leaveTypeId: objectId,
  year: z.coerce.number().int().min(2000).max(2100),
  allocated: z.coerce.number().min(0).max(365),
  carriedForward: z.coerce.number().min(0).max(365).default(0),
  notes: z.string().trim().max(300).optional().default(""),
});

/* ------------------------------------------------------------------ */
/* Balances                                                            */
/* ------------------------------------------------------------------ */

export interface LeaveBalance {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  allowNegative: boolean;
  allowHalfDay: boolean;
  allocated: number;
  /** True when `allocated` is the quota pro-rated for a mid-year joiner (no grant set by hand). */
  prorated: boolean;
  carriedForward: number;
  /** OT days credited to this leave type in the year (OT applicable as Leave, Overtime Calculation → Credit as leave). */
  otCredit: number;
  used: number;
  pending: number;
  available: number;
}

/**
 * The yearly quota for someone who joined in `year`: the months left counting
 * the joining month when they joined on or before the 15th, rounded to the
 * nearest half day. Earlier joiners get the full quota; future joiners none.
 */
export function proratedQuota(quota: number, year: number, dateOfJoining: Date | null | undefined): number {
  if (!dateOfJoining) return quota;
  const joined = new Date(dateOfJoining);
  if (joined.getUTCFullYear() < year) return quota;
  if (joined.getUTCFullYear() > year) return 0;
  const months = 12 - joined.getUTCMonth() - (joined.getUTCDate() > 15 ? 1 : 0);
  return Math.round(((quota * months) / 12) * 2) / 2;
}

function yearRange(year: number) {
  return { start: new Date(Date.UTC(year, 0, 1)), end: new Date(Date.UTC(year, 11, 31)) };
}

/**
 * Days a year per leave type for each employee whose grade is assigned to an
 * active leave group (employee id → leave type id → days). Employees missing
 * here are granted nothing until their grade is assigned a group.
 */
async function groupQuotas(businessId: Types.ObjectId, emps: AnyDoc[]): Promise<Map<string, Map<string, number>>> {
  const gradeIds = [...new Set(emps.map((e) => e.gradeId && String(e.gradeId)).filter(Boolean))];
  const out = new Map<string, Map<string, number>>();
  if (gradeIds.length === 0) return out;
  await migrateLegacyGradeGroups(businessId);
  // Only active grades with an active assignment to an active group count.
  const [grades, assignments] = await Promise.all([
    HrGrade.find({ businessId, _id: { $in: gradeIds }, deletedAt: null, status: "ACTIVE" }, { _id: 1 }).lean<AnyDoc[]>(),
    GradeLeaveGroup.find({ businessId, gradeId: { $in: gradeIds }, deletedAt: null, status: "ACTIVE" }, { gradeId: 1, leaveGroupId: 1 }).lean<AnyDoc[]>(),
  ]);
  const activeGrades = new Set(grades.map((g) => String(g._id)));
  const live = assignments.filter((a) => activeGrades.has(String(a.gradeId)));
  const groups = await LeaveGroup.find({ businessId, _id: { $in: live.map((a) => a.leaveGroupId) }, deletedAt: null, status: "ACTIVE" }, { leaveTypes: 1 }).lean<AnyDoc[]>();
  const byGroup = new Map(groups.map((g) => [String(g._id), new Map(((g.leaveTypes ?? []) as AnyDoc[]).map((l) => [String(l.leaveTypeId), Number(l.annualQuota) || 0]))]));
  const byGrade = new Map(live.map((a) => [String(a.gradeId), byGroup.get(String(a.leaveGroupId))]));
  for (const e of emps) {
    const quotas = e.gradeId ? byGrade.get(String(e.gradeId)) : undefined;
    if (quotas) out.set(String(e._id), quotas);
  }
  return out;
}

/**
 * Every leave type's balance for a set of employees in a calendar year:
 * granted (the year's allocation, or else the quota: the days set for the type
 * in the leave group of the employee's grade, none when the grade has no group
 * or the group leaves the type out) plus carry-forward, less approved days; pending
 * requests are shown separately and held against what can still be applied for.
 */
export async function balancesFor(businessId: Types.ObjectId, employeeIds: Types.ObjectId[], year: number): Promise<Map<string, LeaveBalance[]>> {
  const { start, end } = yearRange(year);
  const [types, allocations, apps, emps] = await Promise.all([
    LeaveType.find({ businessId, deletedAt: null, status: "ACTIVE" }).sort({ code: 1 }).lean<AnyDoc[]>(),
    LeaveAllocation.find({ businessId, year, employeeId: { $in: employeeIds } }).lean<AnyDoc[]>(),
    LeaveApplication.aggregate([
      { $match: { businessId, employeeId: { $in: employeeIds }, status: { $in: ["APPROVED", "PENDING"] }, fromDate: { $gte: start, $lte: end } } },
      { $group: { _id: { e: "$employeeId", t: "$leaveTypeId", s: "$status" }, days: { $sum: "$days" } } },
    ]),
    Employee.find({ businessId, _id: { $in: employeeIds } }, { dateOfJoining: 1, gradeId: 1 }).lean<AnyDoc[]>(),
  ]);
  const credits = await OtLeaveCredit.aggregate([
    { $match: { businessId, year, employeeId: { $in: employeeIds }, days: { $gt: 0 } } },
    { $group: { _id: { e: "$employeeId", t: "$leaveTypeId" }, days: { $sum: "$days" } } },
  ]);
  const creditOf = new Map<string, number>(credits.map((c: AnyDoc) => [`${c._id.e}:${c._id.t}`, Math.round(Number(c.days) * 100) / 100]));
  const fromGroup = await groupQuotas(businessId, emps);
  const joinedOn = new Map(emps.map((e) => [String(e._id), e.dateOfJoining as Date]));
  const alloc = new Map(allocations.map((a) => [`${a.employeeId}:${a.leaveTypeId}`, a]));
  const usage = new Map<string, number>(apps.map((a: AnyDoc) => [`${a._id.e}:${a._id.t}:${a._id.s}`, a.days as number]));

  const out = new Map<string, LeaveBalance[]>();
  for (const eid of employeeIds) {
    out.set(
      String(eid),
      types.map((t) => {
        const a = alloc.get(`${eid}:${t._id}`);
        const group = fromGroup.get(String(eid));
        // Leave is credited only through the leave group of the employee's grade:
        // no group (or a type left out of it) grants nothing.
        const quota = group?.get(String(t._id)) ?? 0;
        const byHand = a && a.allocated !== null && a.allocated !== undefined;
        const fromQuota = t.prorateForJoiners === false ? quota : proratedQuota(quota, year, joinedOn.get(String(eid)));
        const allocated = byHand ? a.allocated : fromQuota;
        const carriedForward = a ? a.carriedForward ?? 0 : 0;
        const used = usage.get(`${eid}:${t._id}:APPROVED`) ?? 0;
        const pending = usage.get(`${eid}:${t._id}:PENDING`) ?? 0;
        const otCredit = creditOf.get(`${eid}:${t._id}`) ?? 0;
        return {
          leaveTypeId: String(t._id),
          code: t.code,
          name: t.name,
          isPaid: t.isPaid !== false,
          allowNegative: Boolean(t.allowNegative),
          allowHalfDay: t.allowHalfDay !== false,
          allocated,
          prorated: !byHand && fromQuota !== quota,
          carriedForward,
          otCredit,
          used,
          pending,
          available: allocated + carriedForward + otCredit - used,
        };
      })
    );
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Apply                                                               */
/* ------------------------------------------------------------------ */

/**
 * The days a request takes: its working days, plus (with the sandwich rule for its leave type) the weekly
 * offs / holidays between its first and last working day. `sandwiched` lists those off days.
 */
async function leaveDays(businessId: Types.ObjectId, emp: AnyDoc, from: Date, to: Date, halfDay: boolean, sandwich: SandwichKinds | null = null) {
  const cal = await loadCalendar(businessId, from, to);
  const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
  const working = workingDays(cal, shift, from, to);
  const sandwiched =
    sandwich && !halfDay
      ? sandwichedLeaveDays(eachDay(from, to).map((date) => ({ date, kind: dayKind(cal, shift, date) })), sandwich).map((d) => d.date)
      : [];
  const dates = [...working, ...sandwiched].sort((a, b) => a.getTime() - b.getTime());
  return { dates, sandwiched, count: halfDay ? (working.length > 0 ? 0.5 : 0) : dates.length };
}

/** The sandwich rule for a new request of this leave type (null: off, or not for this type). */
async function sandwichForType(businessId: Types.ObjectId, leaveTypeId: unknown): Promise<SandwichKinds | null> {
  return leaveSandwich(await attendancePolicy(businessId), leaveTypeId);
}

/**
 * The sandwich rule for approving a request: as it was counted when filed, so approval marks the days
 * its balance was charged for, even if the setting changed since.
 */
async function sandwichAsFiled(businessId: Types.ObjectId, app: AnyDoc): Promise<SandwichKinds | null> {
  if (!(Number(app.sandwichDays ?? 0) > 0)) return null;
  const policy = await attendancePolicy(businessId);
  return leaveSandwich(policy, app.leaveTypeId) ?? sandwichKinds({ sandwichWeeklyOffs: true, sandwichHolidays: true });
}

/** Days this request would take, without saving — the form shows it live. */
export async function previewLeave(ctx: AuthContext, input: { employeeId: string; fromDate: string; toDate: string; halfDay: boolean; leaveTypeId?: string }) {
  const emp = await findEmployee(ctx.businessId, input.employeeId);
  const from = toDay(input.fromDate);
  const to = toDay(input.toDate);
  if (to < from) return { days: 0, sandwichDays: 0 };
  const sandwich = input.leaveTypeId ? await sandwichForType(ctx.businessId, input.leaveTypeId) : null;
  const { count, sandwiched } = await leaveDays(ctx.businessId, emp, from, to, input.halfDay, sandwich);
  return { days: count, sandwichDays: sandwiched.length };
}

/** Full access (the Owner) may act on anyone's leave; everyone else only files their own and never decides it. */
const actsForOthers = (ctx: AuthContext) => ctx.permissions.includes("*");

/** The employee record linked to the signed-in login, if any. */
async function ownEmployeeId(ctx: AuthContext): Promise<string | null> {
  const me = await Employee.findOne({ businessId: ctx.businessId, userId: ctx.userId, deletedAt: null }, { _id: 1 }).lean<AnyDoc>();
  return me ? String(me._id) : null;
}

/** HR: may decide anyone's leave (the Owner always may). */
const decidesAnyone = (ctx: AuthContext) => hasPermission(ctx, "hr-leaves.approve-all");

/**
 * Who may approve, reject or cancel a leave request: the employee's reporting
 * manager or HR, never the employee themselves (the Owner excepted).
 */
async function assertNotOwnLeave(ctx: AuthContext, app: AnyDoc) {
  if (actsForOthers(ctx)) return;
  const mine = await ownEmployeeId(ctx);
  if (mine === String(app.employeeId)) {
    throw AppError.forbidden("You can't approve, reject or cancel your own leave. Ask your manager or HR.", "OWN_LEAVE_DECISION");
  }
  if (decidesAnyone(ctx)) return;
  const emp = await Employee.findOne({ _id: app.employeeId, businessId: ctx.businessId }, { name: 1, reportingManagerId: 1 }).lean<AnyDoc>();
  if (!mine || String(emp?.reportingManagerId ?? "") !== mine) {
    throw AppError.forbidden(`Only ${emp?.name ?? "the employee"}'s reporting manager or HR can decide this leave.`, "NOT_REPORTING_MANAGER");
  }
}

/**
 * Files a leave request for the signed-in person's own employee record. Only
 * the Owner may file for someone else (e.g. staff without a sign-in).
 */
export async function applyLeave(ctx: AuthContext, input: z.infer<typeof applyLeaveSchema>, opts: { self: boolean }) {
  const emp = opts.self ? await selfEmployee(ctx) : await findEmployee(ctx.businessId, input.employeeId ?? "");
  if (!opts.self && !actsForOthers(ctx)) {
    const mine = await ownEmployeeId(ctx);
    if (!mine) throw AppError.forbidden("Your login isn't linked to an employee record, so there is no leave to file. Ask HR to link it.", "NO_EMPLOYEE_PROFILE");
    if (mine !== String(emp._id)) throw AppError.forbidden("You can only file leave for yourself.", "OWN_LEAVE_ONLY");
  }
  const type = await LeaveType.findOne({ _id: input.leaveTypeId, businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }).lean<AnyDoc>();
  if (!type) throw AppError.badRequest("Choose an active leave type", "LEAVE_TYPE_NOT_FOUND");
  if (input.halfDay && type.allowHalfDay === false) throw AppError.badRequest(`${type.name} cannot be taken as a half day`, "NO_HALF_DAY");

  const from = toDay(input.fromDate);
  const to = toDay(input.toDate);
  if (from < toDay(emp.dateOfJoining)) throw AppError.badRequest("Leave cannot start before the joining date", "BEFORE_JOINING");

  const { count, sandwiched } = await leaveDays(ctx.businessId, emp, from, to, input.halfDay, await sandwichForType(ctx.businessId, type._id));
  if (count <= 0) throw AppError.badRequest("Those dates are all weekly offs or holidays — there is nothing to take leave for.", "NO_WORKING_DAYS");

  const overlap = await LeaveApplication.findOne({
    businessId: ctx.businessId,
    employeeId: emp._id,
    status: { $in: ["PENDING", "APPROVED"] },
    fromDate: { $lte: to },
    toDate: { $gte: from },
  }).lean<AnyDoc>();
  if (overlap) throw AppError.conflict(`These dates overlap leave request ${overlap.leaveNumber}`, "LEAVE_OVERLAP");

  const balance = (await balancesFor(ctx.businessId, [emp._id], from.getUTCFullYear())).get(String(emp._id))?.find((b) => b.leaveTypeId === String(type._id));
  if (balance && !balance.allowNegative && balance.available - balance.pending < count) {
    throw AppError.badRequest(
      `Not enough ${type.name}: ${balance.available - balance.pending} day(s) left after pending requests, ${count} requested.`,
      "INSUFFICIENT_BALANCE"
    );
  }

  const leaveNumber = await nextHrNumber(ctx.businessId, "HR_LEAVE", "LV");
  const app = await LeaveApplication.create({
    businessId: ctx.businessId,
    leaveNumber,
    employeeId: emp._id,
    leaveTypeId: type._id,
    fromDate: from,
    toDate: to,
    halfDay: input.halfDay,
    leaveHalf: input.halfDay ? (input.leaveHalf ?? "") : "",
    days: count,
    sandwichDays: sandwiched.length,
    reason: input.reason,
    status: "PENDING",
    appliedByUserId: ctx.userId,
    createdBy: ctx.userId,
    updatedBy: ctx.userId,
  });

  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "CREATE", module: "hr.leave", documentType: "LeaveApplication", documentId: app._id, newValue: { leaveNumber, days: count, sandwichDays: sandwiched.length } });
  await openApproval(ctx, "hr-leave", leaveApprovalRecord(app));
  return { id: String(app._id), leaveNumber, days: count, sandwichDays: sandwiched.length };
}

function leaveApprovalRecord(app: AnyDoc) {
  return {
    id: app._id,
    number: app.leaveNumber,
    summary: `${app.days} day(s) · ${dayKey(toDay(app.fromDate))}${String(app.fromDate) !== String(app.toDate) ? ` to ${dayKey(toDay(app.toDate))}` : ""}${app.halfDay && app.leaveHalf ? ` (${halfLabel(app.leaveHalf)} off)` : ""}`,
    employeeId: app.employeeId,
    requestedByUserId: app.appliedByUserId ?? app.createdBy,
    fingerprint: approvalFingerprint([String(app.employeeId), String(app.leaveTypeId), dayKey(toDay(app.fromDate)), dayKey(toDay(app.toDate)), Boolean(app.halfDay), String(app.days), ...(app.leaveHalf ? [String(app.leaveHalf)] : [])]),
  };
}

/* ------------------------------------------------------------------ */
/* Decide                                                              */
/* ------------------------------------------------------------------ */

async function loadApp(ctx: AuthContext, id: string) {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Leave request not found");
  const app = await LeaveApplication.findOne({ _id: id, businessId: ctx.businessId });
  if (!app) throw AppError.notFound("Leave request not found");
  return app;
}

/** Writes an approved request onto the attendance sheet: each working day it covers becomes leave. */
async function markLeaveDays(ctx: AuthContext, app: AnyDoc, emp: AnyDoc, type: AnyDoc, dates: Date[], session: mongoose.ClientSession, sandwiched: Date[] = []) {
  const isPaid = type.isPaid !== false;
  const offDays = new Set(sandwiched.map(dayKey));
  for (const d of dates) {
    await Attendance.updateOne(
      { businessId: ctx.businessId, employeeId: emp._id, date: d },
      {
        $set: {
          status: app.halfDay ? "HALF_DAY" : "LEAVE",
          // A half-day leave: the employee works the other half.
          presentHalf: app.halfDay ? otherHalf(app.leaveHalf) : "",
          source: "LEAVE",
          leaveApplicationId: app._id,
          leaveIsPaid: isPaid,
          leaveSandwich: offDays.has(dayKey(d)),
          notes: `${type.code} · ${app.leaveNumber}${offDays.has(dayKey(d)) ? " · sandwich" : ""}`,
          updatedBy: ctx.userId,
          ...(app.halfDay ? {} : { checkIn: "", checkOut: "", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0 }),
        },
        $setOnInsert: { createdBy: ctx.userId },
      },
      { upsert: true, session }
    );
  }
}

/**
 * Whether leave the signed-in user enters for an employee (from an attendance upload) is approved at
 * once: they decide anyone's leave, no leave approval scheme is active, and it isn't their own leave
 * (the Owner excepted). Otherwise it is filed as a pending request for the usual approvers.
 */
export async function approvesEnteredLeave(ctx: AuthContext, employeeIds: string[]): Promise<Set<string>> {
  if (!decidesAnyone(ctx) || (await approvalActive(ctx.businessId, "hr-leave"))) return new Set();
  const mine = actsForOthers(ctx) ? null : await ownEmployeeId(ctx);
  return new Set(employeeIds.filter((id) => id !== mine));
}

/**
 * Leave written in an attendance upload (L, or a leave type's code): a leave request for the days,
 * approved at once (and put on the attendance sheet) when `approve`, else pending for the approvers.
 * Runs the same checks as applying (working days, overlap, balance) and approving (payroll lock).
 */
export async function fileEnteredLeave(
  ctx: AuthContext,
  input: { employeeId: string; leaveTypeId: string; fromDate: string; toDate: string; approve: boolean; reason: string }
) {
  const emp = await findEmployee(ctx.businessId, input.employeeId);
  const type = await LeaveType.findOne({ _id: input.leaveTypeId, businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }).lean<AnyDoc>();
  if (!type) throw AppError.badRequest("Choose an active leave type", "LEAVE_TYPE_NOT_FOUND");
  const from = toDay(input.fromDate);
  const to = toDay(input.toDate);
  const { dates, count, sandwiched } = await leaveDays(ctx.businessId, emp, from, to, false, await sandwichForType(ctx.businessId, type._id));
  if (count <= 0) throw AppError.badRequest(`${emp.employeeCode}: those dates are all weekly offs or holidays`, "NO_WORKING_DAYS");
  await assertPayrollOpen(ctx.businessId, dates, [emp._id]);
  const overlap = await LeaveApplication.findOne({ businessId: ctx.businessId, employeeId: emp._id, status: { $in: ["PENDING", "APPROVED"] }, fromDate: { $lte: to }, toDate: { $gte: from } }).lean<AnyDoc>();
  if (overlap) throw AppError.conflict(`${emp.employeeCode}: these dates overlap leave request ${overlap.leaveNumber}`, "LEAVE_OVERLAP");
  const balance = (await balancesFor(ctx.businessId, [emp._id], from.getUTCFullYear())).get(String(emp._id))?.find((b) => b.leaveTypeId === String(type._id));
  if (balance && !balance.allowNegative && balance.available - balance.pending < count) {
    throw AppError.badRequest(`${emp.employeeCode}: not enough ${type.name} — ${balance.available - balance.pending} day(s) left, ${count} needed.`, "INSUFFICIENT_BALANCE");
  }

  const leaveNumber = await nextHrNumber(ctx.businessId, "HR_LEAVE", "LV");
  const base = {
    businessId: ctx.businessId,
    leaveNumber,
    employeeId: emp._id,
    leaveTypeId: type._id,
    fromDate: from,
    toDate: to,
    halfDay: false,
    days: count,
    sandwichDays: sandwiched.length,
    reason: input.reason,
    appliedByUserId: ctx.userId,
    createdBy: ctx.userId,
    updatedBy: ctx.userId,
  };
  let app: AnyDoc;
  if (input.approve) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        [app] = await LeaveApplication.create(
          [{ ...base, status: "APPROVED", decidedByUserId: ctx.userId, decidedAt: new Date(), decidedAs: "HR", decisionNote: input.reason }],
          { session }
        );
        await markLeaveDays(ctx, app, emp, type, dates, session, sandwiched);
      });
    } finally {
      await session.endSession();
    }
  } else {
    app = await LeaveApplication.create({ ...base, status: "PENDING" });
    await openApproval(ctx, "hr-leave", leaveApprovalRecord(app));
  }
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "CREATE",
    module: "hr.leave",
    documentType: "LeaveApplication",
    documentId: app!._id,
    newValue: { leaveNumber, days: count, status: input.approve ? "APPROVED" : "PENDING", source: "ATTENDANCE_IMPORT" },
  });
  return { id: String(app!._id), leaveNumber, days: count, status: input.approve ? "APPROVED" : "PENDING" };
}

/**
 * Approves a pending request and marks each working day it covers as leave
 * on the attendance sheet, in one transaction so the two never disagree.
 */
export async function approveLeave(ctx: AuthContext, id: string, note: string, opts: { asManager?: boolean } = {}) {
  const app = await loadApp(ctx, id);
  await assertNotOwnLeave(ctx, app);
  if (app.status !== "PENDING") throw AppError.badRequest(`This request is already ${app.status.toLowerCase()}`, "LEAVE_NOT_PENDING");
  const gate = await approvalGate(ctx, "hr-leave", leaveApprovalRecord(app), "approve", note);
  if (!gate.proceed) return { id: String(app._id), status: "PENDING", approvalMessage: gate.message };

  const emp = await findEmployee(ctx.businessId, app.employeeId);
  const type = await LeaveType.findOne({ _id: app.leaveTypeId, businessId: ctx.businessId }).lean<AnyDoc>();
  if (!type) throw AppError.badRequest("The leave type no longer exists", "LEAVE_TYPE_NOT_FOUND");

  const { dates, sandwiched } = await leaveDays(ctx.businessId, emp, toDay(app.fromDate), toDay(app.toDate), app.halfDay, await sandwichAsFiled(ctx.businessId, app));
  await assertPayrollOpen(ctx.businessId, dates, [emp._id]);

  const balance = (await balancesFor(ctx.businessId, [emp._id], toDay(app.fromDate).getUTCFullYear())).get(String(emp._id))?.find((b) => b.leaveTypeId === String(type._id));
  if (balance && !balance.allowNegative && balance.available < app.days) {
    throw AppError.badRequest(`Not enough ${type.name} left to approve: ${balance.available} day(s) available, ${app.days} requested.`, "INSUFFICIENT_BALANCE");
  }

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await markLeaveDays(ctx, app, emp, type, dates, session, sandwiched);
      app.set({ status: "APPROVED", decidedByUserId: ctx.userId, decidedAt: new Date(), decidedAs: opts.asManager ? "MANAGER" : "HR", decisionNote: note, updatedBy: ctx.userId });
      await app.save({ session });
    });
  } finally {
    await session.endSession();
  }

  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.leave", documentType: "LeaveApplication", documentId: app._id, newValue: { status: "APPROVED", decidedAs: opts.asManager ? "MANAGER" : "HR" }, reason: note || undefined });
  return { id: String(app._id), status: "APPROVED" };
}

export async function rejectLeave(ctx: AuthContext, id: string, note: string, opts: { asManager?: boolean } = {}) {
  const app = await loadApp(ctx, id);
  await assertNotOwnLeave(ctx, app);
  if (app.status !== "PENDING") throw AppError.badRequest(`This request is already ${app.status.toLowerCase()}`, "LEAVE_NOT_PENDING");
  await approvalGate(ctx, "hr-leave", leaveApprovalRecord(app), "reject", note);
  app.set({ status: "REJECTED", decidedByUserId: ctx.userId, decidedAt: new Date(), decidedAs: opts.asManager ? "MANAGER" : "HR", decisionNote: note, updatedBy: ctx.userId });
  await app.save();
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.leave", documentType: "LeaveApplication", documentId: app._id, newValue: { status: "REJECTED", decidedAs: opts.asManager ? "MANAGER" : "HR" }, reason: note || undefined });
  return { id: String(app._id), status: "REJECTED" };
}

/**
 * Withdraws a request. Employees can withdraw their own pending requests; HR
 * can also cancel an approved one, which clears the leave days it put on the
 * attendance sheet (unless that month's payroll is already locked).
 */
export async function cancelLeave(ctx: AuthContext, id: string, opts: { self: boolean; note?: string } & ApprovedRun) {
  const app = await loadApp(ctx, id);
  if (opts.self) {
    const emp = await selfEmployee(ctx);
    if (String(app.employeeId) !== String(emp._id)) throw AppError.notFound("Leave request not found");
    if (app.status !== "PENDING") throw AppError.badRequest("Only a pending request can be withdrawn. Ask HR to cancel an approved leave.", "LEAVE_NOT_PENDING");
  } else {
    await assertNotOwnLeave(ctx, app);
  }
  if (app.status !== "PENDING" && app.status !== "APPROVED") throw AppError.badRequest(`This request is already ${app.status.toLowerCase()}`, "LEAVE_NOT_CANCELLABLE");

  if (app.status === "APPROVED") {
    const rows = await Attendance.find({ businessId: ctx.businessId, leaveApplicationId: app._id }, { date: 1 }).lean<AnyDoc[]>();
    await assertPayrollOpen(ctx.businessId, rows.map((r) => toDay(r.date)), [app.employeeId]);
    // Attendance Settings → Leave cancellation. A change an approver is releasing was checked when it was raised.
    const policy = await attendancePolicy(ctx.businessId);
    if (!opts.approved) assertLeaveCancellable(policy, app, todayIn(await businessTimeZone(ctx.businessId)));
    // Cancelling approved leave gives the days back and clears them from attendance: it may need approval.
    if (!opts.approved) {
      const emp = await Employee.findOne({ _id: app.employeeId, businessId: ctx.businessId }, { employeeCode: 1, name: 1 }).lean<AnyDoc>();
      const type = await LeaveType.findOne({ _id: app.leaveTypeId, businessId: ctx.businessId }, { name: 1 }).lean<AnyDoc>();
      const held = await holdForApproval(ctx, {
        document: "hr-leave-cancel",
        targetKey: `leave:${app._id}`,
        recordId: app._id,
        number: app.leaveNumber,
        summary: `Cancel approved leave ${app.leaveNumber}: ${app.days} day(s) of ${type?.name ?? "leave"}`,
        details: [
          { label: "Employee", value: `${emp?.employeeCode ?? ""} ${emp?.name ?? ""}`.trim() },
          { label: "Leave", value: `${app.leaveNumber} · ${type?.name ?? ""}` },
          { label: "Dates", value: `${dayKey(toDay(app.fromDate))} to ${dayKey(toDay(app.toDate))}${app.halfDay ? ` (half day${app.leaveHalf ? `, ${halfLabel(app.leaveHalf)}` : ""})` : ""}` },
          { label: "Days given back", value: String(app.days) },
          { label: "Reason", value: opts.note ?? "" },
        ],
        employeeId: app.employeeId,
        payload: { id: String(app._id), note: opts.note ?? "" },
      });
      if (held) return held;
    }
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        // Weekly offs / holidays the sandwich rule made leave go back to blank, whatever the setting says.
        await Attendance.deleteMany({ businessId: ctx.businessId, leaveApplicationId: app._id, leaveSandwich: true }, { session });
        if (policy.leaveCancelDayStatus === "NULL") {
          await Attendance.deleteMany({ businessId: ctx.businessId, leaveApplicationId: app._id }, { session });
        } else {
          // The settings say the freed days are marked Present or Absent rather than left blank.
          await Attendance.updateMany(
            { businessId: ctx.businessId, leaveApplicationId: app._id },
            {
              $set: {
                status: policy.leaveCancelDayStatus,
                leaveApplicationId: null,
                leaveIsPaid: true,
                checkIn: "",
                checkOut: "",
                workedMinutes: 0,
                lateMinutes: 0,
                earlyMinutes: 0,
                overtimeMinutes: 0,
                presentHalf: "",
                source: "MANUAL",
                notes: `Leave ${app.leaveNumber} cancelled`,
                updatedBy: ctx.userId,
              },
            },
            { session }
          );
        }
        app.set({ status: "CANCELLED", decisionNote: opts.note ?? app.decisionNote, updatedBy: ctx.userId });
        await app.save({ session });
      });
    } finally {
      await session.endSession();
    }
  } else {
    app.set({ status: "CANCELLED", decisionNote: opts.note ?? "", updatedBy: ctx.userId });
    await app.save();
  }
  await cancelApproval(ctx.businessId, "hr-leave", app._id);
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.leave", documentType: "LeaveApplication", documentId: app._id, newValue: { status: "CANCELLED" }, reason: opts.note || undefined });
  return { id: String(app._id), status: "CANCELLED" };
}

/* ------------------------------------------------------------------ */
/* Lists                                                               */
/* ------------------------------------------------------------------ */

export const leaveListSchema = z.object({
  query: z.string().trim().max(100).optional(),
  status: z.string().trim().max(20).optional(),
  employeeId: z.string().trim().optional(),
  fromDate: z.string().trim().optional(),
  toDate: z.string().trim().optional(),
  ...pageQuery,
});

export async function listLeaves(
  ctx: AuthContext,
  params: z.infer<typeof leaveListSchema>,
  opts: { employeeId?: Types.ObjectId; employeeIds?: Types.ObjectId[]; excludeOwnTeam?: boolean; columns?: URLSearchParams } = {}
) {
  const filter: Record<string, unknown> = { businessId: ctx.businessId };
  if (params.status) filter.status = params.status;
  let scope: Record<string, unknown> = opts.employeeId ? { employeeId: opts.employeeId } : opts.employeeIds ? { employeeId: { $in: opts.employeeIds } } : {};
  if (!opts.employeeId && !opts.employeeIds && opts.excludeOwnTeam) {
    // The viewer's own direct reports are reviewed on Team Leave, not here.
    const me = await ownEmployeeId(ctx);
    if (me) {
      const team = await Employee.find(
        { businessId: ctx.businessId, reportingManagerId: new Types.ObjectId(me), _id: { $ne: new Types.ObjectId(me) }, deletedAt: null },
        { _id: 1 }
      ).lean<AnyDoc[]>();
      if (team.length) scope = { employeeId: { $nin: team.map((e) => e._id) } };
    }
  }
  if (opts.employeeId || opts.employeeIds) Object.assign(filter, scope);
  else {
    Object.assign(filter, scope);
    if (params.employeeId && Types.ObjectId.isValid(params.employeeId)) {
      const wanted = new Types.ObjectId(params.employeeId);
      filter.employeeId = scope.employeeId ? { ...(scope.employeeId as object), $eq: wanted } : wanted;
    }
  }
  if (params.fromDate) filter.toDate = { $gte: toDay(params.fromDate) };
  if (params.toDate) filter.fromDate = { $lte: toDay(params.toDate) };
  if (params.query) {
    const rx = { $regex: escapeRegex(params.query), $options: "i" };
    const emps = await Employee.find({ businessId: ctx.businessId, $or: [{ name: rx }, { employeeCode: rx }] }, { _id: 1 }).lean<AnyDoc[]>();
    filter.$or = [{ leaveNumber: rx }, { employeeId: { $in: emps.map((e) => e._id) } }];
  }

  await addColumnFilters(filter, opts.columns, {
    leaveNumber: {},
    employeeName: { where: employeeWhere(ctx.businessId) },
    leaveType: { where: refName(LeaveType, ctx.businessId, "leaveTypeId", ["name", "code"]) },
    // Leave that touches the chosen dates.
    dates: {
      type: "date",
      where: (match) => {
        const { $gte, $lte } = match as { $gte?: Date; $lte?: Date };
        return { ...($lte ? { fromDate: { $lte } } : {}), ...($gte ? { toDate: { $gte } } : {}) };
      },
    },
    days: { type: "number" },
    reason: {},
  });

  const [rows, total, types] = await Promise.all([
    LeaveApplication.find(filter).sort({ createdAt: -1 }).skip((params.page - 1) * params.pageSize).limit(params.pageSize).lean<AnyDoc[]>(),
    LeaveApplication.countDocuments(filter),
    LeaveType.find({ businessId: ctx.businessId }, { code: 1, name: 1 }).lean<AnyDoc[]>(),
  ]);
  const labels = await employeeLabels(ctx.businessId, rows.map((r) => r.employeeId));
  const typeMap = new Map(types.map((t) => [String(t._id), t]));
  // Which rows this user may decide: the Owner any, HR any but their own, a manager their direct reports.
  const mine = await ownEmployeeId(ctx);
  const managers = new Map(
    (await Employee.find({ businessId: ctx.businessId, _id: { $in: rows.map((r) => r.employeeId) } }, { reportingManagerId: 1 }).lean<AnyDoc[]>()).map((e) => [String(e._id), String(e.reportingManagerId ?? "")])
  );
  const decidable = (employeeId: string) =>
    actsForOthers(ctx) || (employeeId !== mine && (decidesAnyone(ctx) || (Boolean(mine) && managers.get(employeeId) === mine)));
  // With an approval scheme only the current stage's approver may decide; the others see who it is waiting for.
  const turn = await approvalTurnFor(ctx, "hr-leave", rows.filter((r) => r.status === "PENDING").map((r) => r._id));
  const pending = await LeaveApplication.countDocuments({ businessId: ctx.businessId, status: "PENDING", ...scope });

  return {
    items: rows.map((r) => {
      const t = typeMap.get(String(r.leaveTypeId));
      const e = labels.get(String(r.employeeId));
      return {
        id: String(r._id),
        leaveNumber: r.leaveNumber,
        employeeId: String(r.employeeId),
        employeeName: e?.name ?? "—",
        employeeCode: e?.code ?? "",
        department: e?.department ?? "",
        leaveType: t ? `${t.code} · ${t.name}` : "—",
        leaveTypeCode: t?.code ?? "",
        fromDate: dayKey(toDay(r.fromDate)),
        toDate: dayKey(toDay(r.toDate)),
        halfDay: r.halfDay,
        leaveHalf: (r.leaveHalf as string) ?? "",
        days: r.days,
        reason: r.reason,
        status: r.status,
        decisionNote: r.decisionNote,
        decidedAt: r.decidedAt,
        decidedAs: r.decidedAs ?? "",
        decidable: decidable(String(r.employeeId)) && (turn.get(String(r._id))?.canAct ?? true),
        waitingFor: turn.get(String(r._id))?.waiting ?? "",
        createdAt: r.createdAt,
      };
    }),
    total,
    pending,
  };
}

/** Employees × leave types for a year, for the balances screen. */
export async function balancesTable(ctx: AuthContext, year: number, query?: string) {
  const filter: Record<string, unknown> = { businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: ["PROBATION", "CONFIRMED", "ON_NOTICE"] } };
  if (query) {
    const rx = { $regex: escapeRegex(query), $options: "i" };
    filter.$or = [{ name: rx }, { employeeCode: rx }];
  }
  const emps = await Employee.find(filter, { employeeCode: 1, name: 1 }).sort({ employeeCode: 1 }).limit(500).lean<AnyDoc[]>();
  const balances = await balancesFor(ctx.businessId, emps.map((e) => e._id), year);
  const types = await LeaveType.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }, { code: 1, name: 1, annualQuota: 1 }).sort({ code: 1 }).lean<AnyDoc[]>();
  return {
    year,
    leaveTypes: types.map((t) => ({ id: String(t._id), code: t.code, name: t.name, annualQuota: t.annualQuota })),
    rows: emps.map((e) => ({ employeeId: String(e._id), employeeCode: e.employeeCode, name: e.name, balances: balances.get(String(e._id)) ?? [] })),
  };
}

export async function setAllocation(ctx: AuthContext, input: z.infer<typeof allocationSchema>, opts: ApprovedRun = {}) {
  const emp = await findEmployee(ctx.businessId, input.employeeId);
  const type = await LeaveType.findOne({ _id: input.leaveTypeId, businessId: ctx.businessId }).lean<AnyDoc>();
  if (!type) throw AppError.badRequest("Leave type not found", "LEAVE_TYPE_NOT_FOUND");
  if (!opts.approved) {
    const current = await LeaveAllocation.findOne({ businessId: ctx.businessId, employeeId: emp._id, leaveTypeId: type._id, year: input.year }).lean<AnyDoc>();
    const days = (v: unknown) => (v === null || v === undefined ? "quota" : String(v));
    const held = await holdForApproval(ctx, {
      document: "hr-leave-balance",
      targetKey: `leave-balance:${emp._id}:${type._id}:${input.year}`,
      recordId: emp._id,
      number: emp.employeeCode,
      summary: `${emp.employeeCode} ${emp.name}: ${type.name} ${input.year} allocation ${days(current?.allocated)} → ${days(input.allocated)}, carried ${current?.carriedForward ?? 0} → ${input.carriedForward ?? 0}`,
      details: [
        { label: "Employee", value: `${emp.employeeCode} ${emp.name}` },
        { label: "Leave type", value: type.name },
        { label: "Year", value: String(input.year) },
        { label: "Allocated days", value: `${days(current?.allocated)} → ${days(input.allocated)}` },
        { label: "Carried forward", value: `${current?.carriedForward ?? 0} → ${input.carriedForward ?? 0}` },
        { label: "Notes", value: input.notes ?? "" },
      ],
      employeeId: emp._id,
      payload: input,
    });
    if (held) return held;
  }
  const doc = await LeaveAllocation.findOneAndUpdate(
    { businessId: ctx.businessId, employeeId: new Types.ObjectId(input.employeeId), leaveTypeId: type._id, year: input.year },
    { $set: { allocated: input.allocated, carriedForward: input.carriedForward, notes: input.notes, updatedBy: ctx.userId }, $setOnInsert: { createdBy: ctx.userId } },
    { upsert: true, new: true }
  );
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.leave", documentType: "LeaveAllocation", documentId: doc._id, newValue: input });
  return { id: String(doc._id) };
}

/* ------------------------------------------------------------------ */
/* Reporting managers                                                  */
/* ------------------------------------------------------------------ */

/** The signed-in employee's direct reports who are still on the rolls. */
export async function directReports(ctx: AuthContext): Promise<AnyDoc[]> {
  const me = await selfEmployee(ctx);
  return Employee.find(
    { businessId: ctx.businessId, reportingManagerId: me._id, _id: { $ne: me._id }, deletedAt: null },
    { _id: 1, employeeCode: 1, name: 1 }
  )
    .sort({ employeeCode: 1 })
    .lean<AnyDoc[]>();
}

/** Leave requests of the signed-in manager's direct reports. */
export async function listTeamLeaves(ctx: AuthContext, params: z.infer<typeof leaveListSchema>, columns?: URLSearchParams) {
  const team = await directReports(ctx);
  if (team.length === 0) throw AppError.forbidden("No one reports to you, so there is no team leave to review.", "NOT_A_MANAGER");
  return { ...(await listLeaves(ctx, params, { employeeIds: team.map((e) => e._id), columns })), teamSize: team.length };
}

/**
 * A reporting manager approves or rejects a direct report's pending request.
 * The manager's decision is final; HR can still cancel an approved leave.
 * Anyone outside the manager's team gets a plain "not found".
 */
export async function decideTeamLeave(ctx: AuthContext, id: string, action: "approve" | "reject", note: string) {
  const app = await loadApp(ctx, id);
  const team = await directReports(ctx);
  if (!team.some((e) => String(e._id) === String(app.employeeId))) throw AppError.notFound("Leave request not found");
  if (action === "reject" && !note.trim()) throw AppError.badRequest("Give a reason for rejecting", "REASON_REQUIRED");
  return action === "approve" ? approveLeave(ctx, id, note, { asManager: true }) : rejectLeave(ctx, id, note, { asManager: true });
}

/* ------------------------------------------------------------------ */
/* Year-end carry-forward                                              */
/* ------------------------------------------------------------------ */

export const carryForwardSchema = z.object({
  fromYear: z.coerce.number().int().min(2000).max(2100),
  /** false = preview only. */
  commit: z.boolean().optional().default(false),
});

/**
 * Moves each employee's unused days of every carry-forward leave type from
 * `fromYear` into the next year, up to the type's limit; the rest lapse.
 * Preview first, then commit. Running it again recalculates and overwrites
 * the carried days (a grant set by hand for the new year is kept).
 */
export async function carryForwardLeave(ctx: AuthContext, input: z.infer<typeof carryForwardSchema>, opts: ApprovedRun = {}) {
  const { fromYear, commit } = input;
  const toYear = fromYear + 1;
  const types = await LeaveType.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE", carryForward: true }).sort({ code: 1 }).lean<AnyDoc[]>();
  const emps = await Employee.find(
    { businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: ["PROBATION", "CONFIRMED", "ON_NOTICE"] } },
    { employeeCode: 1, name: 1 }
  )
    .sort({ employeeCode: 1 })
    .lean<AnyDoc[]>();
  if (types.length === 0 || emps.length === 0) {
    return { fromYear, toYear, committed: false, leaveTypes: [], rows: [], totals: { carried: 0, lapsed: 0 } };
  }

  const ids = emps.map((e) => e._id);
  const [balances, existing] = await Promise.all([
    balancesFor(ctx.businessId, ids, fromYear),
    LeaveAllocation.find({ businessId: ctx.businessId, year: toYear, employeeId: { $in: ids }, leaveTypeId: { $in: types.map((t) => t._id) } }).lean<AnyDoc[]>(),
  ]);
  const current = new Map(existing.map((a) => [`${a.employeeId}:${a.leaveTypeId}`, a.carriedForward ?? 0]));

  const rows = [];
  let carriedTotal = 0;
  let lapsedTotal = 0;
  for (const e of emps) {
    for (const t of types) {
      const b = balances.get(String(e._id))?.find((x) => x.leaveTypeId === String(t._id));
      const unused = Math.max(0, b?.available ?? 0);
      const cap = (t.maxCarryForward ?? 0) > 0 ? t.maxCarryForward : Infinity;
      const carried = Math.min(unused, cap);
      const before = current.get(`${e._id}:${t._id}`) ?? 0;
      if (unused === 0 && before === 0) continue;
      carriedTotal += carried;
      lapsedTotal += unused - carried;
      rows.push({ employeeId: String(e._id), employeeCode: e.employeeCode, name: e.name, leaveTypeId: String(t._id), code: t.code, unused, carried, lapsed: unused - carried, before });
    }
  }

  if (commit && rows.length > 0 && !opts.approved) {
    const held = await holdForApproval(ctx, {
      document: "hr-leave-balance",
      targetKey: `leave-carry-forward:${fromYear}`,
      summary: `Carry forward unused leave ${fromYear} → ${toYear}: ${carriedTotal} day(s) carried, ${lapsedTotal} lapsing`,
      details: [
        { label: "From year", value: String(fromYear) },
        { label: "Employees", value: String(new Set(rows.map((r) => r.employeeId)).size) },
        { label: "Days carried", value: String(carriedTotal) },
        { label: "Days lapsing", value: String(lapsedTotal) },
      ],
      payload: input,
    });
    // The preview stays on screen; the carry-forward itself waits.
    if (held) return { ...held, fromYear, toYear, committed: false, leaveTypes: [], rows: [], totals: { carried: carriedTotal, lapsed: lapsedTotal } };
  }

  if (commit && rows.length > 0) {
    await LeaveAllocation.bulkWrite(
      rows.map((r) => ({
        updateOne: {
          filter: { businessId: ctx.businessId, employeeId: new Types.ObjectId(r.employeeId), leaveTypeId: new Types.ObjectId(r.leaveTypeId), year: toYear },
          update: { $set: { carriedForward: r.carried, updatedBy: ctx.userId }, $setOnInsert: { allocated: null, notes: `Carried forward from ${fromYear}`, createdBy: ctx.userId } },
          upsert: true,
        },
      }))
    );
    await recordAudit({
      businessId: ctx.businessId,
      userId: ctx.userId,
      action: "UPDATE",
      module: "hr.leave",
      documentType: "LeaveAllocation",
      newValue: { carryForward: `${fromYear} → ${toYear}`, employees: new Set(rows.map((r) => r.employeeId)).size, carried: carriedTotal, lapsed: lapsedTotal },
    });
  }

  return {
    fromYear,
    toYear,
    committed: commit && rows.length > 0,
    leaveTypes: types.map((t) => ({ id: String(t._id), code: t.code, name: t.name, maxCarryForward: t.maxCarryForward ?? 0 })),
    rows,
    totals: { carried: carriedTotal, lapsed: lapsedTotal },
  };
}

