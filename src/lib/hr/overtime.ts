import { Types } from "mongoose";
import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { toDecimal128 } from "@/lib/documents/decimal128";
import { Attendance, LeaveType, OtDayMatrix, OtLeaveCredit, OvertimeSetting, PayComponent, PayrollVariable } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import { toDay, dayKey, eachDay, monthRange, loadCalendar, employeesDuring, dayKind, shiftFor, movedWeeklyOffs, type HrCalendar } from "./calendar";
import { attendancePolicy } from "./attendancePolicy";
import { salaryForMonth } from "./history";
import { employeeLabels, type AnyDoc } from "./common";
import { monthPayrollState } from "./payrollLocks";
import { monthLabel } from "./payroll";
import { DEFAULT_PAY_COMPONENTS } from "./variables";
import { structureGross } from "./salaryStructureMath";
import { holdForApproval } from "@/lib/approvals/service";
import type { ApprovedRun } from "./attendance";

/*
 * Overtime Calculation. For every employee marked "OT applicable" on their
 * record, the month's overtime is worked out from their attendance under the
 * OT setting assigned to them (Payroll → OT Settings) and the method chosen in
 * Attendance Settings, priced, and — when HR posts it — written as the "OT"
 * variable pay line of that month's payroll, replacing what was posted before.
 *
 *  - Daily method: each working day's time past the shift's hours is that
 *    day's overtime. Summary method: the month's worked time is set against
 *    the shift's hours (short days offset long ones) and the surplus is the
 *    month's overtime.
 *  - The setting's minimum: a day's overtime (Summary: the month's) counts only
 *    when it reaches the minimum; then all of it counts.
 *  - Weekly offs and holidays: when the setting says so, the whole time worked
 *    on such a day is overtime.
 *  - Pay = overtime hours × hourly rate × the setting's rate multiplier, with
 *    hourly rate = monthly gross ÷ days in the month ÷ the shift's hours.
 *  - OT Day Matrix (on the employee): overtime hours become OT days by the
 *    highest slab reached (e.g. 4 h → ½ day). Read per DAY, each day's
 *    overtime goes through the slabs on its own (whichever method is chosen)
 *    and the days are added up; read per MONTH, the month's overtime (under the
 *    chosen method) goes through them once. With a matrix, overtime pays OT
 *    days × day rate (monthly gross ÷ days in the month) × multiplier instead
 *    of hours. Without one, OT days are the month's hours ÷ the shift's hours,
 *    to the half day below (shown on the attendance register only).
 *  - OT applicable as Leave: the employee's OT days are not paid; Credit as
 *    leave (postOtLeave) adds them to the matrix's leave type (OtLeaveCredit),
 *    and any overtime pay posted for them earlier is taken off.
 *  - A weekly off moved by the attendance (a W on another day of the week, see
 *    movedWeeklyOffs) makes the usual weekly off an ordinary working day here.
 */

export const OT_COMPONENT = DEFAULT_PAY_COMPONENTS.find((c) => c.code === "OT")!;

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v === null || v === undefined || v === "" ? "0" : String(v));

/* ------------------------------------------------------------------ */
/* Pure rules                                                          */
/* ------------------------------------------------------------------ */

export type OvertimeMethod = "DAILY" | "SUMMARY";
export type OtDayKind = "WORKING" | "WEEKLY_OFF" | "HOLIDAY";

export interface OtRule {
  /** Minutes a day's (or, for Summary, the month's) overtime must reach to count. */
  minMinutes: number;
  weeklyOffAsOt: boolean;
  holidayAsOt: boolean;
}

export interface OtDay {
  kind: OtDayKind;
  /** Minutes between check-in and check-out; 0 when nothing was punched. */
  workedMinutes: number;
}

/**
 * Overtime minutes for each day of the month (Daily rules) and the month's
 * total under the chosen method. `days` is in date order, one entry per day
 * that has worked time; `fullDayMinutes` is the shift's hours in minutes.
 */
export function overtimeMinutes(method: OvertimeMethod, rule: OtRule, fullDayMinutes: number, days: OtDay[]): { perDay: number[]; total: number } {
  const offAsOt = (kind: OtDayKind) => (kind === "WEEKLY_OFF" ? rule.weeklyOffAsOt : kind === "HOLIDAY" ? rule.holidayAsOt : false);
  const reaches = (m: number) => m > 0 && m >= rule.minMinutes;

  // Daily reading of each day: used for the per-day figures in both methods.
  const perDay = days.map((day) => {
    if (day.workedMinutes <= 0) return 0;
    const m = day.kind === "WORKING" ? Math.max(0, day.workedMinutes - fullDayMinutes) : offAsOt(day.kind) ? day.workedMinutes : 0;
    return reaches(m) ? m : 0;
  });
  if (method === "DAILY") return { perDay, total: perDay.reduce((t, m) => t + m, 0) };

  // Summary: short days offset long ones across the month's working days; time worked on offs/holidays counts on top.
  const net = days.reduce((t, day) => (day.kind === "WORKING" && day.workedMinutes > 0 ? t + (day.workedMinutes - fullDayMinutes) : t), 0);
  const extra = days.reduce((t, day) => (day.kind !== "WORKING" && day.workedMinutes > 0 && offAsOt(day.kind) ? t + day.workedMinutes : t), 0);
  const month = Math.max(0, net) + extra;
  return { perDay, total: reaches(month) ? month : 0 };
}

/** One slab of an OT Day Matrix: at least `minHours` of overtime in a day earns `otDays`. */
export interface OtSlab {
  minHours: number;
  otDays: number;
}

/** A day's OT days by the matrix: the highest slab its overtime reaches, none below the lowest. */
export function otDaysFor(minutes: number, slabs: OtSlab[]): number {
  if (minutes <= 0) return 0;
  let reached: OtSlab | null = null;
  for (const slab of slabs) {
    if (minutes >= Math.round(slab.minHours * 60) && (!reached || slab.minHours > reached.minHours)) reached = slab;
  }
  return reached ? reached.otDays : 0;
}

/** What a matrix's slabs are read against: each day's overtime (added up) or the month's total. */
export type OtMatrixPeriod = "DAY" | "MONTH";

/**
 * The month's OT days: with a matrix read per DAY, each day's overtime through the matrix, added up; read
 * per MONTH, the month's overtime through it once; without a matrix, the month's overtime ÷ the shift's
 * hours, rounded down to the half day. Two decimals at most.
 */
export function monthOtDays(perDay: number[], totalMinutes: number, fullDayMinutes: number, slabs: OtSlab[] | null, period: OtMatrixPeriod = "DAY"): number {
  const days = !slabs
    ? Math.floor((totalMinutes / Math.max(1, fullDayMinutes)) * 2) / 2
    : period === "MONTH"
      ? otDaysFor(totalMinutes, slabs)
      : perDay.reduce((t, m) => t + otDaysFor(m, slabs), 0);
  return Math.round(days * 100) / 100;
}

/** Overtime pay by days: OT days × day rate × multiplier, to the paisa. */
export function overtimeDayPay(otDays: number, dayRate: Decimal, multiplier: Decimal): Decimal {
  return new Decimal(otDays).times(dayRate).times(multiplier).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** Overtime pay: hours × hourly rate × multiplier, to the paisa. */
export function overtimePay(minutes: number, hourlyRate: Decimal, multiplier: Decimal): Decimal {
  return new Decimal(minutes).dividedBy(60).times(hourlyRate).times(multiplier).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** "2:30" for 150 minutes. */
export const hoursText = (minutes: number): string => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/* ------------------------------------------------------------------ */
/* The month's overtime per employee                                   */
/* ------------------------------------------------------------------ */

export const overtimeQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  departmentId: z.string().trim().regex(/^([a-f\d]{24})?$/i).optional(),
});

export type OvertimeStatus = "PAYABLE" | "NO_OVERTIME" | "NO_SETTING" | "AS_LEAVE" | "NO_LEAVE_TYPE";
export type OtApplicableAs = "OVERTIME" | "LEAVE";

async function otComponent(businessId: Types.ObjectId, create: boolean): Promise<AnyDoc | null> {
  const found = await PayComponent.findOne({ businessId, code: OT_COMPONENT.code, deletedAt: null }).lean<AnyDoc>();
  if (found || !create) return found;
  const [made] = await PayComponent.create([{ businessId, ...OT_COMPONENT }]);
  return made.toObject();
}

/** One OT-applicable employee's overtime for a month, before it is priced. */
export interface EmployeeOvertime {
  as: OtApplicableAs;
  setting: AnyDoc | undefined;
  matrix: AnyDoc | undefined;
  /** null: no active OT setting, so no overtime is worked out. */
  rule: OtRule | null;
  fullDayMinutes: number;
  /** Daily-rule overtime minutes for each day of the month, in order. */
  perDay: number[];
  /** The month's overtime under the chosen method. */
  minutes: number;
  otDays: number;
}

/**
 * Overtime minutes and OT days of OT-applicable employees for one month, keyed by employee id: the one
 * reading the Overtime Calculation screen and the attendance register share. `loaded` passes the calendar
 * and attendance (employee id → day key → record) when the caller already has them.
 */
export async function monthOvertime(
  businessId: Types.ObjectId,
  emps: AnyDoc[],
  year: number,
  month: number,
  loaded?: { cal: HrCalendar; records: Map<string, Map<string, AnyDoc>> }
): Promise<Map<string, EmployeeOvertime>> {
  const out = new Map<string, EmployeeOvertime>();
  const staff = emps.filter((e) => e.otApplicable);
  if (staff.length === 0) return out;
  const { start, end } = monthRange(year, month);
  const dates = eachDay(start, end);
  const ids = staff.map((e) => e._id);
  const [policy, cal, rows, settings, matrices] = await Promise.all([
    attendancePolicy(businessId),
    loaded ? loaded.cal : loadCalendar(businessId, start, end),
    loaded
      ? null
      : Attendance.find({ businessId, employeeId: { $in: ids }, date: { $gte: start, $lte: end } }, { employeeId: 1, date: 1, status: 1, workedMinutes: 1 }).lean<AnyDoc[]>(),
    OvertimeSetting.find({ businessId, _id: { $in: staff.map((e) => e.otSettingId).filter(Boolean) }, deletedAt: null, status: "ACTIVE" }).lean<AnyDoc[]>(),
    OtDayMatrix.find({ businessId, _id: { $in: staff.map((e) => e.otMatrixId).filter(Boolean) }, deletedAt: null, status: "ACTIVE" }).lean<AnyDoc[]>(),
  ]);
  const method = policy.overtimeMethod as OvertimeMethod;
  let records = loaded?.records;
  if (!records) {
    records = new Map();
    for (const r of rows ?? []) {
      const k = String(r.employeeId);
      if (!records.has(k)) records.set(k, new Map());
      records.get(k)!.set(dayKey(toDay(r.date)), r);
    }
  }
  const settingBy = new Map(settings.map((x) => [String(x._id), x]));
  const matrixBy = new Map(matrices.map((x) => [String(x._id), x]));

  for (const e of staff) {
    const id = String(e._id);
    const setting = e.otSettingId ? settingBy.get(String(e.otSettingId)) : undefined;
    const matrix = e.otMatrixId ? matrixBy.get(String(e.otMatrixId)) : undefined;
    const shift = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id);
    const fullDayMinutes = Math.max(1, Math.round(shift.fullDayHours * 60));
    const own = records.get(id) ?? new Map<string, AnyDoc>();
    const moved = movedWeeklyOffs(cal, shift, dates, own as Map<string, { status: string }>);
    const otDays: OtDay[] = dates.map((date) => ({
      kind: (moved.has(dayKey(date)) ? "WORKING" : dayKind(cal, shift, date)) as OtDayKind,
      workedMinutes: Number(own.get(dayKey(date))?.workedMinutes ?? 0),
    }));
    const rule: OtRule | null = setting ? { minMinutes: Number(setting.minMinutes ?? 0), weeklyOffAsOt: Boolean(setting.weeklyOffAsOt), holidayAsOt: Boolean(setting.holidayAsOt) } : null;
    const result = rule ? overtimeMinutes(method, rule, fullDayMinutes, otDays) : { perDay: dates.map(() => 0), total: 0 };
    const slabs = matrix ? ((matrix.slabs ?? []) as AnyDoc[]).map((x) => ({ minHours: Number(x.minHours), otDays: Number(x.otDays) })) : null;
    out.set(id, {
      as: e.otApplicableAs === "LEAVE" ? "LEAVE" : "OVERTIME",
      setting,
      matrix,
      rule,
      fullDayMinutes,
      perDay: result.perDay,
      minutes: result.total,
      otDays: rule ? monthOtDays(result.perDay, result.total, fullDayMinutes, slabs, matrix?.period === "MONTH" ? "MONTH" : "DAY") : 0,
    });
  }
  return out;
}

/** Each OT-applicable employee's overtime for the month, what it pays (or the leave it earns), and whether it is already in that month's variable pay / leave. */
export async function overtimeCalculation(ctx: AuthContext, q: z.infer<typeof overtimeQuery>) {
  const { start, end, days: dayCount } = monthRange(q.year, q.month);
  const dates = eachDay(start, end);
  const policy = await attendancePolicy(ctx.businessId);
  const method = policy.overtimeMethod as OvertimeMethod;

  let emps = (await employeesDuring(ctx.businessId, start, end)).filter((e) => e.otApplicable);
  if (q.departmentId) emps = emps.filter((e) => String(e.departmentId ?? "") === q.departmentId);
  const ids = emps.map((e) => e._id);

  const [overtime, labels, salaries, component, run, credits] = await Promise.all([
    monthOvertime(ctx.businessId, emps, q.year, q.month),
    employeeLabels(ctx.businessId, ids),
    salaryForMonth(ctx.businessId, emps, start, end),
    otComponent(ctx.businessId, false),
    monthPayrollState(ctx.businessId, q.year, q.month),
    OtLeaveCredit.find({ businessId: ctx.businessId, year: q.year, month: q.month, employeeId: { $in: ids } }, { employeeId: 1, days: 1 }).lean<AnyDoc[]>(),
  ]);
  const posted = component
    ? await PayrollVariable.find({ businessId: ctx.businessId, year: q.year, month: q.month, componentId: component._id }, { employeeId: 1, amount: 1 }).lean<AnyDoc[]>()
    : [];
  const postedBy = new Map(posted.map((v) => [String(v.employeeId), d(v.amount).toFixed(2)]));
  const creditedBy = new Map(credits.map((c) => [String(c.employeeId), Number(c.days ?? 0)]));
  const leaveTypeIds = [...new Set([...overtime.values()].map((o) => o.matrix?.leaveTypeId).filter(Boolean).map(String))];
  const leaveTypes = leaveTypeIds.length
    ? await LeaveType.find({ businessId: ctx.businessId, _id: { $in: leaveTypeIds }, deletedAt: null }, { name: 1, code: 1 }).lean<AnyDoc[]>()
    : [];
  const leaveTypeBy = new Map(leaveTypes.map((t) => [String(t._id), t]));

  let total = ZERO;
  const out = emps.map((e) => {
    const id = String(e._id);
    const label = labels.get(id);
    const ot = overtime.get(id)!;
    const { setting, matrix, rule } = ot;

    const s = salaries.get(id);
    const monthly = s ? structureGross(s) : ZERO;
    const fullDayHours = ot.fullDayMinutes / 60;
    const dayRate = monthly.dividedBy(dayCount);
    const hourly = dayRate.dividedBy(fullDayHours > 0 ? fullDayHours : 1);
    const multiplier = setting ? d(setting.rateMultiplier) : ZERO;
    const leaveType = matrix?.leaveTypeId ? leaveTypeBy.get(String(matrix.leaveTypeId)) : undefined;
    let amount = ZERO;
    let status: OvertimeStatus;
    if (!rule) status = "NO_SETTING";
    else if (ot.as === "LEAVE") status = !matrix || !leaveType ? "NO_LEAVE_TYPE" : ot.otDays > 0 ? "AS_LEAVE" : "NO_OVERTIME";
    else {
      // With a matrix overtime is paid by OT days, otherwise by hours.
      amount = matrix ? overtimeDayPay(ot.otDays, dayRate, multiplier) : overtimePay(ot.minutes, hourly, multiplier);
      status = ot.minutes > 0 && amount.gt(0) ? "PAYABLE" : "NO_OVERTIME";
    }
    if (status === "PAYABLE") total = total.plus(amount);

    return {
      employeeId: id,
      employeeCode: e.employeeCode as string,
      name: e.name as string,
      department: label?.department ?? "",
      otApplicableAs: ot.as,
      setting: setting ? (setting.name as string) : "",
      matrix: matrix ? (matrix.name as string) : "",
      leaveType: leaveType ? (leaveType.name as string) : "",
      leaveTypeId: leaveType ? String(leaveType._id) : "",
      multiplier: setting ? d(setting.rateMultiplier).toFixed(2) : "",
      minMinutes: rule?.minMinutes ?? 0,
      overtimeMinutes: ot.minutes,
      overtimeHours: hoursText(ot.minutes),
      otDays: ot.otDays,
      /** Daily-rule overtime minutes for each day of the month, in order. */
      byDay: ot.perDay,
      monthlyGross: monthly.toFixed(2),
      hourlyRate: hourly.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      dayRate: dayRate.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      /** How the pay is worked out: by OT days (a matrix is assigned) or by hours. */
      paidBy: matrix ? ("DAYS" as const) : ("HOURS" as const),
      amount: status === "PAYABLE" ? amount.toFixed(2) : "0.00",
      status,
      posted: postedBy.get(id) ?? null,
      /** OT days already credited as leave for this month, if any. */
      credited: creditedBy.has(id) ? creditedBy.get(id)! : null,
    };
  });
  const asLeave = out.filter((r) => r.status === "AS_LEAVE");

  return {
    year: q.year,
    month: q.month,
    label: monthLabel(q.month, q.year),
    method,
    days: dates.map((date) => date.getUTCDate()),
    payroll: run.payroll,
    /** Employees whose payroll for the month is already approved (department-wise payroll): posting leaves them alone. */
    lockedEmployeeIds: out.filter((r) => run.isLocked(r.employeeId)).map((r) => r.employeeId),
    rows: out,
    totals: {
      employees: out.length,
      payable: out.filter((r) => r.status === "PAYABLE").length,
      minutes: out.reduce((t, r) => t + r.overtimeMinutes, 0),
      amount: total.toFixed(2),
      posted: posted.reduce((t, v) => t.plus(d(v.amount)), ZERO).toFixed(2),
      /** OT taken as leave: employees, OT days earned, and OT days already credited. */
      leaveEmployees: asLeave.length,
      leaveDays: Math.round(asLeave.reduce((t, r) => t + r.otDays, 0) * 100) / 100,
      credited: Math.round(credits.reduce((t, c) => t + Number(c.days ?? 0), 0) * 100) / 100,
    },
  };
}

/**
 * Adds the overtime to the month's payroll as variable pay: one "OT" amount per
 * employee who has overtime, replacing what was posted before (an employee with
 * none now has theirs removed). Only employees marked OT applicable are touched,
 * so overtime typed on the Variable Pay grid for anyone else stays. Refused once
 * the month's payroll is approved; a draft must be regenerated to include it.
 */
export async function postOvertime(ctx: AuthContext, q: z.infer<typeof overtimeQuery>, opts: ApprovedRun = {}) {
  const result = await overtimeCalculation(ctx, q);
  if (result.payroll && result.payroll.status !== "DRAFT") {
    throw AppError.badRequest(`${result.label} payroll (${result.payroll.runNumber}) is already ${result.payroll.status.toLowerCase()}, so its variable pay is locked.`, "PAYROLL_LOCKED");
  }
  if (!opts.approved) {
    const payable = result.rows.filter((r) => r.status === "PAYABLE");
    const held = await holdForApproval(ctx, {
      document: "hr-overtime-post",
      targetKey: `overtime:${q.year}-${q.month}:${q.departmentId || "all"}`,
      summary: `Overtime for ${result.label}: ${payable.length} employee(s), ${String(result.totals.amount)} added to payroll`,
      details: [
        { label: "Month", value: result.label },
        { label: "Employees with overtime", value: String(payable.length) },
        { label: "Total overtime pay", value: String(result.totals.amount) },
      ],
      amount: String(result.totals.amount),
      payload: q,
    });
    if (held) return held;
  }
  const component = await otComponent(ctx.businessId, true);
  const ops: AnyDoc[] = [];
  let added = 0;
  let removed = 0;
  const locked = new Set(result.lockedEmployeeIds);
  let skipped = 0;
  for (const r of result.rows) {
    // Already paid in an approved department payroll: their variable pay is frozen.
    if (locked.has(r.employeeId)) {
      if (r.status === "PAYABLE" || r.posted) skipped += 1;
      continue;
    }
    const filter = { businessId: ctx.businessId, year: q.year, month: q.month, employeeId: new Types.ObjectId(r.employeeId), componentId: component!._id };
    if (r.status === "PAYABLE") {
      ops.push({
        updateOne: {
          filter,
          update: { $set: { amount: toDecimal128(new Decimal(r.amount)), note: `Overtime ${result.label}: ${r.overtimeHours} hr`, updatedBy: ctx.userId }, $setOnInsert: { createdBy: ctx.userId } },
          upsert: true,
        },
      });
      added += 1;
    } else if (r.posted) {
      ops.push({ deleteOne: { filter } });
      removed += 1;
    }
  }
  if (ops.length > 0) await PayrollVariable.bulkWrite(ops);
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.payroll",
    documentType: "PayrollVariable",
    newValue: { overtime: result.label, method: result.method, employees: added, removed, amount: result.totals.amount },
    reason: "Overtime added to payroll",
  });
  return { added, removed, skipped, amount: result.totals.amount, label: result.label, draftPayroll: result.payroll?.status === "DRAFT" ? result.payroll.runNumber : null };
}

/**
 * Credits the month's OT days as leave for employees whose OT is applicable as Leave: one OtLeaveCredit
 * per employee and month, to their OT day matrix's leave type, replacing what was credited before. An
 * employee shown here with no OT days now (or whose OT is now paid as overtime) has the month's credit
 * taken back. Employees no longer OT applicable are left alone. The days join that leave type's balance
 * for the calendar year (balancesFor).
 */
export async function postOtLeave(ctx: AuthContext, q: z.infer<typeof overtimeQuery>, opts: ApprovedRun = {}) {
  const result = await overtimeCalculation(ctx, q);
  if (!opts.approved) {
    const asLeave = result.rows.filter((r) => r.status === "AS_LEAVE" && r.leaveTypeId);
    const held = await holdForApproval(ctx, {
      document: "hr-ot-leave-credit",
      targetKey: `ot-leave:${q.year}-${q.month}:${q.departmentId || "all"}`,
      summary: `OT days for ${result.label} credited as leave: ${asLeave.length} employee(s), ${String(result.totals.leaveDays)} day(s)`,
      details: [
        { label: "Month", value: result.label },
        { label: "Employees", value: String(asLeave.length) },
        { label: "OT days as leave", value: String(result.totals.leaveDays) },
      ],
      payload: q,
    });
    if (held) return held;
  }

  const ops: AnyDoc[] = [];
  let credited = 0;
  let removed = 0;
  let days = 0;
  for (const r of result.rows) {
    const filter = { businessId: ctx.businessId, employeeId: new Types.ObjectId(r.employeeId), year: q.year, month: q.month };
    const leaveTypeId = r.leaveTypeId;
    if (r.status === "AS_LEAVE" && leaveTypeId) {
      ops.push({
        updateOne: {
          filter,
          update: {
            $set: { leaveTypeId: new Types.ObjectId(leaveTypeId), days: r.otDays, overtimeMinutes: r.overtimeMinutes, updatedBy: ctx.userId },
            $setOnInsert: { createdBy: ctx.userId },
          },
          upsert: true,
        },
      });
      credited += 1;
      days += r.otDays;
    } else if (r.credited !== null && r.status !== "NO_LEAVE_TYPE") {
      ops.push({ deleteOne: { filter } });
      removed += 1;
    }
  }
  if (ops.length > 0) await OtLeaveCredit.bulkWrite(ops);
  days = Math.round(days * 100) / 100;
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.leave",
    documentType: "OtLeaveCredit",
    newValue: { overtime: result.label, employees: credited, removed, days },
    reason: "OT days credited as leave",
  });
  return { credited, removed, days, label: result.label };
}
