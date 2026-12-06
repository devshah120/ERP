import { Types } from "mongoose";
import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { toDecimal128 } from "@/lib/documents/decimal128";
import { Attendance, OvertimeSetting, PayComponent, PayrollRun, PayrollVariable } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import { toDay, dayKey, eachDay, monthRange, loadCalendar, employeesDuring, dayKind, shiftFor } from "./calendar";
import { attendancePolicy } from "./attendancePolicy";
import { salaryForMonth } from "./history";
import { employeeLabels, type AnyDoc } from "./common";
import { monthLabel } from "./payroll";
import { DEFAULT_PAY_COMPONENTS } from "./variables";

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

export type OvertimeStatus = "PAYABLE" | "NO_OVERTIME" | "NO_SETTING";

async function otComponent(businessId: Types.ObjectId, create: boolean): Promise<AnyDoc | null> {
  const found = await PayComponent.findOne({ businessId, code: OT_COMPONENT.code, deletedAt: null }).lean<AnyDoc>();
  if (found || !create) return found;
  const [made] = await PayComponent.create([{ businessId, ...OT_COMPONENT }]);
  return made.toObject();
}

/** Each OT-applicable employee's overtime for the month, what it pays, and whether it is already in that month's variable pay. */
export async function overtimeCalculation(ctx: AuthContext, q: z.infer<typeof overtimeQuery>) {
  const { start, end, days: dayCount } = monthRange(q.year, q.month);
  const dates = eachDay(start, end);
  const policy = await attendancePolicy(ctx.businessId);
  const method = policy.overtimeMethod as OvertimeMethod;

  let emps = (await employeesDuring(ctx.businessId, start, end)).filter((e) => e.otApplicable);
  if (q.departmentId) emps = emps.filter((e) => String(e.departmentId ?? "") === q.departmentId);
  const ids = emps.map((e) => e._id);

  const [cal, rows, labels, salaries, settings, component, run] = await Promise.all([
    loadCalendar(ctx.businessId, start, end),
    Attendance.find({ businessId: ctx.businessId, employeeId: { $in: ids }, date: { $gte: start, $lte: end }, workedMinutes: { $gt: 0 } }, { employeeId: 1, date: 1, workedMinutes: 1 }).lean<AnyDoc[]>(),
    employeeLabels(ctx.businessId, ids),
    salaryForMonth(ctx.businessId, emps, start, end),
    OvertimeSetting.find({ businessId: ctx.businessId, _id: { $in: emps.map((e) => e.otSettingId).filter(Boolean) }, deletedAt: null, status: "ACTIVE" }).lean<AnyDoc[]>(),
    otComponent(ctx.businessId, false),
    PayrollRun.findOne({ businessId: ctx.businessId, year: q.year, month: q.month, status: { $ne: "CANCELLED" } }, { status: 1, runNumber: 1 }).lean<AnyDoc>(),
  ]);
  const posted = component
    ? await PayrollVariable.find({ businessId: ctx.businessId, year: q.year, month: q.month, componentId: component._id }, { employeeId: 1, amount: 1 }).lean<AnyDoc[]>()
    : [];
  const postedBy = new Map(posted.map((v) => [String(v.employeeId), d(v.amount).toFixed(2)]));
  const settingBy = new Map(settings.map((s) => [String(s._id), s]));
  const workedBy = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const k = String(r.employeeId);
    if (!workedBy.has(k)) workedBy.set(k, new Map());
    workedBy.get(k)!.set(dayKey(toDay(r.date)), Number(r.workedMinutes ?? 0));
  }

  let total = ZERO;
  const out = emps.map((e) => {
    const id = String(e._id);
    const label = labels.get(id);
    const setting = e.otSettingId ? settingBy.get(String(e.otSettingId)) : undefined;
    const shift = shiftFor(cal, e.shiftId, e.holidayCalendarId);
    const fullDayMinutes = Math.max(1, Math.round(shift.fullDayHours * 60));
    const worked = workedBy.get(id) ?? new Map<string, number>();
    const otDays: OtDay[] = dates.map((date) => ({ kind: dayKind(cal, shift, date) as OtDayKind, workedMinutes: worked.get(dayKey(date)) ?? 0 }));

    const rule: OtRule | null = setting ? { minMinutes: Number(setting.minMinutes ?? 0), weeklyOffAsOt: Boolean(setting.weeklyOffAsOt), holidayAsOt: Boolean(setting.holidayAsOt) } : null;
    const result = rule ? overtimeMinutes(method, rule, fullDayMinutes, otDays) : { perDay: dates.map(() => 0), total: 0 };

    const s = salaries.get(id);
    const monthly = s ? s.basic.plus(s.hra).plus(s.conveyance).plus(s.specialAllowance).plus(s.otherAllowance) : ZERO;
    const hourly = monthly.dividedBy(dayCount).dividedBy(shift.fullDayHours > 0 ? shift.fullDayHours : 1);
    const multiplier = setting ? d(setting.rateMultiplier) : ZERO;
    const amount = rule ? overtimePay(result.total, hourly, multiplier) : ZERO;
    const status: OvertimeStatus = !rule ? "NO_SETTING" : result.total > 0 && amount.gt(0) ? "PAYABLE" : "NO_OVERTIME";
    if (status === "PAYABLE") total = total.plus(amount);

    return {
      employeeId: id,
      employeeCode: e.employeeCode as string,
      name: e.name as string,
      department: label?.department ?? "",
      setting: setting ? (setting.name as string) : "",
      multiplier: setting ? d(setting.rateMultiplier).toFixed(2) : "",
      minMinutes: rule?.minMinutes ?? 0,
      overtimeMinutes: result.total,
      overtimeHours: hoursText(result.total),
      /** Daily-rule overtime minutes for each day of the month, in order. */
      byDay: result.perDay,
      monthlyGross: monthly.toFixed(2),
      hourlyRate: hourly.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      amount: status === "PAYABLE" ? amount.toFixed(2) : "0.00",
      status,
      posted: postedBy.get(id) ?? null,
    };
  });

  return {
    year: q.year,
    month: q.month,
    label: monthLabel(q.month, q.year),
    method,
    days: dates.map((date) => date.getUTCDate()),
    payroll: run ? { runNumber: run.runNumber as string, status: run.status as string } : null,
    rows: out,
    totals: {
      employees: out.length,
      payable: out.filter((r) => r.status === "PAYABLE").length,
      minutes: out.reduce((t, r) => t + r.overtimeMinutes, 0),
      amount: total.toFixed(2),
      posted: posted.reduce((t, v) => t.plus(d(v.amount)), ZERO).toFixed(2),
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
export async function postOvertime(ctx: AuthContext, q: z.infer<typeof overtimeQuery>) {
  const result = await overtimeCalculation(ctx, q);
  if (result.payroll && result.payroll.status !== "DRAFT") {
    throw AppError.badRequest(`${result.label} payroll (${result.payroll.runNumber}) is already ${result.payroll.status.toLowerCase()}, so its variable pay is locked.`, "PAYROLL_LOCKED");
  }
  const component = await otComponent(ctx.businessId, true);
  const ops: AnyDoc[] = [];
  let added = 0;
  let removed = 0;
  for (const r of result.rows) {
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
  return { added, removed, amount: result.totals.amount, label: result.label, draftPayroll: result.payroll?.status === "DRAFT" ? result.payroll.runNumber : null };
}
