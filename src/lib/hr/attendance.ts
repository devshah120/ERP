import { Types, type ClientSession } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { Attendance, ATTENDANCE_STATUSES, DAY_HALVES, PayrollRun, LeaveApplication, Employee, type DayHalf } from "@/models/hr";
import { recordAudit } from "@/lib/services/auditService";
import type { AuthContext } from "@/lib/auth/context";
import {
  toDay,
  addDays,
  dayKey,
  eachDay,
  monthRange,
  minutesOf,
  todayIn,
  nowTimeIn,
  loadCalendar,
  shiftFor,
  ruleOn,
  holidaysFor,
  dayKind,
  movedWeeklyOffs,
  employeesDuring,
  type HrCalendar,
  type ShiftRule,
} from "./calendar";
import { employeeLabels, selfEmployee, businessTimeZone, objectId, type AnyDoc } from "./common";
import { holdForApproval } from "@/lib/approvals/service";
import type { HeldResult } from "@/lib/approvals/catalog";
import { attendancePolicy, monthRules, roundingOf, roundPunch, clockGap, assertHalfDayAllowed, assertMarkingDatesAllowed, dayStatusFromHours, type ShiftRounding } from "./attendancePolicy";
import { monthPenalties } from "./attendancePenalties";
import { placeDto, punchPlace, type PunchLocation } from "./punchLocation";
import { monthsOf, payrollLockFor, monthLocks } from "./payrollLocks";
import { offRuns, sandwichable, SANDWICH_LOOKBACK_DAYS, type SandwichKinds, type SandwichState } from "./sandwich";

/** Set by the approval engine when it runs a change its scheme has approved, so it is not held again. */
export interface ApprovedRun {
  approved?: boolean;
}

/** "Present: 40, Absent: 2" lines for an approver. */
function statusLines(rows: { status: string }[]): { label: string; value: string }[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  return [...counts].map(([s, n]) => ({ label: s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " "), value: String(n) }));
}

/* ------------------------------------------------------------------ */
/* Pure rules                                                          */
/* ------------------------------------------------------------------ */

/**
 * Worked, late, early and overtime minutes for a day from check-in/out times
 * and the shift. `rounding` (Attendance Settings → Shift rounding) first snaps
 * a punch near the shift's start or end to exactly that time. Early minutes are
 * how far before the shift's end the check-out was.
 */
export function computeTimes(shift: ShiftRule, checkIn?: string, checkOut?: string, rounding?: ShiftRounding) {
  let inMin = minutesOf(checkIn);
  let outMin = minutesOf(checkOut);
  const start = minutesOf(shift.startTime) ?? 0;
  const end = minutesOf(shift.endTime);
  if (rounding) {
    if (inMin !== null) inMin = roundPunch(inMin, start, rounding.beforeIn, rounding.afterIn);
    if (outMin !== null && end !== null) outMin = roundPunch(outMin, end, rounding.beforeOut, rounding.afterOut);
  }
  const earlyMinutes = inMin !== null && outMin !== null && end !== null ? Math.max(0, -clockGap(outMin, end)) : 0;
  const lateMinutes = inMin !== null ? Math.max(0, inMin - start - shift.graceMinutes) : 0;
  let workedMinutes = 0;
  if (inMin !== null && outMin !== null) {
    // A check-out earlier than check-in is a night shift crossing midnight.
    workedMinutes = outMin >= inMin ? outMin - inMin : outMin + 24 * 60 - inMin;
  }
  const overtimeMinutes = Math.max(0, workedMinutes - shift.fullDayHours * 60);
  return { workedMinutes, lateMinutes, earlyMinutes, overtimeMinutes };
}

/** Day status implied by hours worked: full day, half day, or absent. */
/** "Night 22:00–06:00". */
function shiftLabel(s: ShiftRule): string {
  return `${s.name} ${s.startTime}–${s.endTime}`;
}

export function statusFromHours(shift: ShiftRule, workedMinutes: number): "PRESENT" | "HALF_DAY" | "ABSENT" {
  if (workedMinutes >= shift.fullDayHours * 60) return "PRESENT";
  if (workedMinutes >= shift.halfDayHours * 60) return "HALF_DAY";
  return "ABSENT";
}

/** The other half of the day ("" stays ""). */
export function otherHalf(half: string | null | undefined): DayHalf | "" {
  return half === "FIRST" ? "SECOND" : half === "SECOND" ? "FIRST" : "";
}

/**
 * The half of the shift someone was at work, from their punches: the half their time in overlaps
 * most (ties go to the first), or with only a check-in, the half it falls in. "" without a check-in.
 * Night shifts are read on their own clock (22:00–06:00: the first half ends at 02:00).
 */
export function halfFromTimes(shift: Pick<ShiftRule, "startTime" | "endTime">, checkIn?: string, checkOut?: string): DayHalf | "" {
  const inMin = minutesOf(checkIn);
  if (inMin === null) return "";
  const start = minutesOf(shift.startTime) ?? 0;
  const end = minutesOf(shift.endTime) ?? start;
  const length = (end - start + 1440) % 1440 || 1440;
  const mid = length / 2;
  // Minutes from the shift's start, within 12 hours either side of it.
  const from = ((((inMin - start + 720) % 1440) + 1440) % 1440) - 720;
  const outMin = minutesOf(checkOut);
  if (outMin === null) return from < mid ? "FIRST" : "SECOND";
  const to = from + ((outMin - inMin + 1440) % 1440);
  const first = Math.max(0, Math.min(to, mid) - Math.max(from, 0));
  const second = Math.max(0, Math.min(to, length) - Math.max(from, mid));
  if (first === 0 && second === 0) return (from + to) / 2 < mid ? "FIRST" : "SECOND";
  return first >= second ? "FIRST" : "SECOND";
}

/** "1st half" / "2nd half" ("" when not known). */
export function halfLabel(half: string | null | undefined): string {
  return half === "FIRST" ? "1st half" : half === "SECOND" ? "2nd half" : "";
}

export interface MonthSummary {
  present: number;
  absent: number;
  halfDays: number;
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weeklyOffs: number;
  onDuty: number;
  /** Working days with nothing recorded — treated as present (paid). */
  unmarked: number;
  lateDays: number;
  /** Days before joining or after the last working day. */
  notEmployed: number;
  /** Loss-of-pay days: absences, unpaid leave, half of each unpaid half day, days not employed, and late / early penalties. */
  lopDays: number;
  /** Of lopDays, what Attendance Settings' late coming and early leaving rules cost this month. */
  penaltyDays: number;
  /** Of lopDays, weekly offs not paid because the employee was absent on every working day (Attendance Settings). */
  unpaidWeeklyOffs: number;
  /** Of lopDays, weekly offs and holidays not paid because they lay between two absences (Attendance Settings → Sandwich rule). */
  sandwichDays: number;
}

/** Attendance Settings rules that change how a month is counted (see monthRules in attendancePolicy.ts). */
export interface MonthRules {
  /** Absent (or on unpaid leave) on every working day of the month: the month's weekly offs are not paid either. */
  weeklyOffUnpaidIfAbsent?: boolean;
  /**
   * The sandwich rule for absence: weekly offs / holidays (the kinds given) between two days of absence or
   * unpaid leave are loss of pay. A run at the start of the month looks back up to SANDWICH_LOOKBACK_DAYS
   * into the records given for the days before it (load them with `countingStart`); at the end of the
   * month only its own days count, so a month's figures never change once it is over.
   */
  sandwich?: SandwichKinds;
}

/** Where to start loading the calendar for counting a month: a week earlier when the sandwich rule looks back. */
export function countingStart(start: Date, rules: MonthRules): Date {
  return rules.sandwich ? addDays(start, -SANDWICH_LOOKBACK_DAYS) : start;
}

/**
 * The attendance of the week before a month, per employee, for the sandwich rule (empty when it is off).
 * Kept apart from the month's records: only summarizeMonth reads it, through `withLead`.
 */
export async function leadAttendance(
  businessId: Types.ObjectId,
  employeeIds: unknown[],
  start: Date,
  rules: MonthRules,
  session?: ClientSession
): Promise<Map<string, Map<string, AttendanceRow>>> {
  const out = new Map<string, Map<string, AttendanceRow>>();
  if (!rules.sandwich || employeeIds.length === 0) return out;
  const query = Attendance.find(
    { businessId, employeeId: { $in: employeeIds }, date: { $gte: countingStart(start, rules), $lt: start } },
    { employeeId: 1, date: 1, status: 1, leaveApplicationId: 1, leaveIsPaid: 1 }
  );
  for (const r of await (session ? query.session(session) : query).lean<AnyDoc[]>()) {
    const k = String(r.employeeId);
    if (!out.has(k)) out.set(k, new Map());
    out.get(k)!.set(dayKey(toDay(r.date)), r as AttendanceRow);
  }
  return out;
}

/** An employee's month records with the week before it added (see leadAttendance). */
export function withLead<T extends AttendanceRow>(lead: Map<string, Map<string, AttendanceRow>>, employeeId: unknown, month: Map<string, T> | undefined): Map<string, AttendanceRow> {
  const before = lead.get(String(employeeId));
  if (!before || before.size === 0) return month ?? new Map();
  return new Map<string, AttendanceRow>([...before, ...(month ?? new Map<string, T>())]);
}

export interface AttendanceRow {
  status: string;
  /** On a half day, the half worked: the register shows HD1 / HD2. */
  presentHalf?: string;
  leaveApplicationId?: unknown;
  leaveIsPaid?: boolean;
  lateMinutes?: number;
}

/**
 * Classifies every day of a month for one employee and returns the day codes
 * (for the register) and the totals payroll needs. Pure — the caller loads
 * the records, so payroll and the register can never disagree.
 */
export function summarizeMonth(
  emp: { _id?: unknown; dateOfJoining: Date; dateOfExit?: Date | null; shiftId?: unknown; holidayCalendarId?: unknown },
  cal: HrCalendar,
  days: Date[],
  records: Map<string, AttendanceRow>,
  /** Loss-of-pay days the late / early rules cost this month (monthPenalties); never more than the month has left to lose. */
  penaltyDays = 0,
  rules: MonthRules = {}
): { codes: string[]; summary: MonthSummary } {
  const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
  const joined = toDay(emp.dateOfJoining);
  const exited = emp.dateOfExit ? toDay(emp.dateOfExit) : null;
  const s: MonthSummary = { present: 0, absent: 0, halfDays: 0, paidLeave: 0, unpaidLeave: 0, holidays: 0, weeklyOffs: 0, onDuty: 0, unmarked: 0, lateDays: 0, notEmployed: 0, lopDays: 0, penaltyDays: 0, unpaidWeeklyOffs: 0, sandwichDays: 0 };
  const codes: string[] = [];
  // A weekly off marked on another day of the week makes the usual one a working day.
  const moved = movedWeeklyOffs(cal, shift, days, records);

  for (const d of days) {
    if (d < joined || (exited && d > exited)) {
      s.notEmployed += 1;
      s.lopDays += 1;
      codes.push("");
      continue;
    }
    const rec = records.get(dayKey(d));
    if (rec) {
      if ((rec.lateMinutes ?? 0) > 0) s.lateDays += 1;
      switch (rec.status) {
        case "PRESENT":
          s.present += 1;
          codes.push("P");
          break;
        case "ON_DUTY":
          s.onDuty += 1;
          codes.push("OD");
          break;
        case "ABSENT":
          s.absent += 1;
          s.lopDays += 1;
          codes.push("A");
          break;
        case "HALF_DAY":
          s.halfDays += 1;
          s.present += 0.5;
          if (rec.leaveApplicationId && rec.leaveIsPaid !== false) {
            s.paidLeave += 0.5;
          } else {
            if (rec.leaveApplicationId) s.unpaidLeave += 0.5;
            s.lopDays += 0.5;
          }
          codes.push(rec.presentHalf === "FIRST" ? "HD1" : rec.presentHalf === "SECOND" ? "HD2" : "HD");
          break;
        case "LEAVE":
          if (rec.leaveIsPaid === false) {
            s.unpaidLeave += 1;
            s.lopDays += 1;
            codes.push("LOP");
          } else {
            s.paidLeave += 1;
            codes.push("L");
          }
          break;
        case "HOLIDAY":
          s.holidays += 1;
          codes.push("H");
          break;
        case "WEEKLY_OFF":
          s.weeklyOffs += 1;
          codes.push("WO");
          break;
        default:
          codes.push("?");
      }
      continue;
    }
    const kind = moved.has(dayKey(d)) ? "WORKING" : dayKind(cal, shift, d);
    if (kind === "HOLIDAY") {
      s.holidays += 1;
      codes.push("H");
    } else if (kind === "WEEKLY_OFF") {
      s.weeklyOffs += 1;
      codes.push("WO");
    } else {
      s.unmarked += 1;
      codes.push("-");
    }
  }
  // Absent on every working day they were employed: nothing earned the weekly offs either.
  const absentAllMonth = s.present === 0 && s.onDuty === 0 && s.paidLeave === 0 && s.unmarked === 0 && s.absent + s.unpaidLeave > 0;
  if (rules.weeklyOffUnpaidIfAbsent && absentAllMonth && s.weeklyOffs > 0) {
    s.unpaidWeeklyOffs = s.weeklyOffs;
    s.lopDays += s.weeklyOffs;
  }
  if (rules.sandwich && days.length > 0) {
    // Off days between two absences, the week before the month included for a run at its start.
    const lead = eachDay(addDays(days[0], -SANDWICH_LOOKBACK_DAYS), addDays(days[0], -1));
    const all = [...lead, ...days];
    const offKind: (string | null)[] = [];
    const states: SandwichState[] = all.map((d, i) => {
      offKind[i] = null;
      if (d < joined || (exited && d > exited)) return "OTHER";
      const rec = records.get(dayKey(d));
      if (rec) {
        if (rec.status === "ABSENT" || (rec.status === "LEAVE" && rec.leaveIsPaid === false)) return "ABSENT";
        if (rec.status === "WEEKLY_OFF" || rec.status === "HOLIDAY") {
          offKind[i] = rec.status;
          return "OFF";
        }
        return "OTHER";
      }
      const kind = i >= lead.length && moved.has(dayKey(d)) ? "WORKING" : dayKind(cal, shift, d);
      if (kind === "WORKING") return "OTHER"; // unmarked: paid, as everywhere else
      offKind[i] = kind;
      return "OFF";
    });
    for (const run of offRuns(states)) {
      if (run.before !== "ABSENT" || run.after !== "ABSENT") continue;
      for (let i = Math.max(run.from, lead.length); i <= run.to; i++) {
        const kind = offKind[i];
        if (!sandwichable(kind ?? undefined, rules.sandwich)) continue;
        // Already unpaid as the month's weekly offs of someone absent all month.
        if (kind === "WEEKLY_OFF" && s.unpaidWeeklyOffs > 0) continue;
        s.sandwichDays += 1;
        codes[i - lead.length] = "SW";
      }
    }
    s.lopDays += s.sandwichDays;
  }
  if (penaltyDays > 0) {
    s.penaltyDays = Math.min(penaltyDays, Math.max(0, days.length - s.lopDays));
    s.lopDays += s.penaltyDays;
  }
  return { codes, summary: s };
}

/* ------------------------------------------------------------------ */
/* Payroll lock                                                        */
/* ------------------------------------------------------------------ */

/**
 * Attendance and leave are frozen for an employee once their payroll for the month is approved or paid.
 * A month can be paid department by department, so pass the employees being changed: only their own
 * payslips lock them. Without employees, any approved payroll in the month locks it.
 */
export async function assertPayrollOpen(businessId: Types.ObjectId, dates: Date[], employeeIds?: unknown[]): Promise<void> {
  const months = monthsOf(dates);
  if (months.length === 0) return;
  if (employeeIds) {
    const lock = await payrollLockFor(businessId, months, employeeIds);
    if (lock) {
      const name = employeeIds.length > 1 ? (await Employee.findOne({ businessId, _id: lock.employeeId }, { name: 1 }).lean<AnyDoc>())?.name : null;
      const who = name ? ` for ${name}` : "";
      throw AppError.badRequest(
        `Payroll for ${lock.month}/${lock.year} is already ${lock.status.toLowerCase()}${who}, so ${who ? "their" : "the"} attendance and leave for that month are locked.`,
        "PAYROLL_LOCKED"
      );
    }
    return;
  }
  const locked = await PayrollRun.findOne({ businessId, status: { $in: ["APPROVED", "PAID"] }, $or: months }).lean<AnyDoc>();
  if (locked) {
    throw AppError.badRequest(
      `Payroll for ${locked.month}/${locked.year} is already ${String(locked.status).toLowerCase()}, so attendance and leave for that month are locked.`,
      "PAYROLL_LOCKED"
    );
  }
}

/* ------------------------------------------------------------------ */
/* Daily sheet                                                         */
/* ------------------------------------------------------------------ */

export async function dailySheet(ctx: AuthContext, dateStr: string) {
  const date = toDay(dateStr);
  const [emps, cal, records] = await Promise.all([
    employeesDuring(ctx.businessId, date, date),
    loadCalendar(ctx.businessId, date, date),
    Attendance.find({ businessId: ctx.businessId, date }).lean<AnyDoc[]>(),
  ]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const byEmp = new Map(records.map((r) => [String(r.employeeId), r]));
  // Locked per employee: a month can be paid department by department.
  const locks = await monthLocks(ctx.businessId, date.getUTCFullYear(), date.getUTCMonth() + 1);

  const rows = emps.map((e) => {
    // The shift worked that day (set on the Shift Rotation, else their own).
    const shift = ruleOn(shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id), date);
    const kind = dayKind(cal, shift, date);
    const rec = byEmp.get(String(e._id));
    const label = labels.get(String(e._id));
    return {
      employeeId: String(e._id),
      employeeCode: e.employeeCode,
      name: e.name,
      department: label?.department ?? "",
      designation: label?.designation ?? "",
      shift: { name: shift.name, startTime: shift.startTime, endTime: shift.endTime },
      dayKind: kind,
      suggested: kind === "HOLIDAY" ? "HOLIDAY" : kind === "WEEKLY_OFF" ? "WEEKLY_OFF" : "PRESENT",
      /** Their payroll for the month is approved or paid. */
      locked: locks.isLocked(e._id),
      record: rec
        ? {
            id: String(rec._id),
            checkInPlace: placeDto(rec.checkIn, rec.checkInLocation),
            checkOutPlace: placeDto(rec.checkOut, rec.checkOutLocation),
            status: rec.status,
            checkIn: rec.checkIn ?? "",
            checkOut: rec.checkOut ?? "",
            workedMinutes: rec.workedMinutes ?? 0,
            lateMinutes: rec.lateMinutes ?? 0,
            notes: rec.notes ?? "",
            source: rec.source,
            fromLeave: Boolean(rec.leaveApplicationId),
            presentHalf: (rec.presentHalf as string) ?? "",
          }
        : null,
    };
  });

  const counts: Record<string, number> = {};
  for (const r of rows) if (r.record) counts[r.record.status] = (counts[r.record.status] ?? 0) + 1;

  return {
    date: dayKey(date),
    // The holiday most people have that day (everyone's or the default calendar's); rows carry each person's own day kind.
    holiday: holidaysFor(cal).get(dayKey(date)) ?? null,
    /** Everyone's payroll for the month is approved or paid. */
    locked: rows.length > 0 && rows.every((r) => r.locked),
    /** How many of them are locked (department-wise payroll can lock some). */
    lockedCount: rows.filter((r) => r.locked).length,
    rows,
    counts,
    unmarked: rows.filter((r) => !r.record).length,
  };
}

const hhmm = z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, "Use HH:mm").optional().default("");
const WORKING_MARKS = new Set(["PRESENT", "HALF_DAY", "ON_DUTY"]);
/** The half worked on a half day: as chosen, else from In / Out. */
const presentHalfInput = z.enum(["", ...DAY_HALVES]).optional();

/**
 * The write for one marked day (a bulkWrite op): times are worked out from the
 * employee's shift for working statuses and cleared otherwise. Days on
 * approved leave are never passed here.
 */
function markDayOp(
  ctx: AuthContext,
  emp: AnyDoc,
  shift: ShiftRule,
  date: Date,
  row: { status: string; checkIn: string; checkOut: string; notes: string; presentHalf?: string },
  rounding?: ShiftRounding
) {
  const working = WORKING_MARKS.has(row.status);
  const rule = ruleOn(shift, date);
  const times = working ? computeTimes(rule, row.checkIn, row.checkOut, rounding) : { workedMinutes: 0, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0 };
  const presentHalf = row.status === "HALF_DAY" ? row.presentHalf || halfFromTimes(rule, row.checkIn, row.checkOut) : "";
  return {
    updateOne: {
      filter: { businessId: ctx.businessId, employeeId: emp._id, date },
      update: {
        $set: {
          status: row.status,
          checkIn: working ? row.checkIn : "",
          checkOut: working ? row.checkOut : "",
          ...times,
          presentHalf,
          source: "MANUAL",
          leaveApplicationId: null,
          leaveIsPaid: true,
          notes: row.notes,
          updatedBy: ctx.userId,
        },
        $setOnInsert: { createdBy: ctx.userId },
      },
      upsert: true,
    },
  };
}

export const saveSheetSchema = z.object({
  date: z.string().trim().min(1, "Choose a date"),
  rows: z
    .array(
      z.object({
        employeeId: objectId,
        status: z.enum(ATTENDANCE_STATUSES),
        checkIn: z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, "Use HH:mm").optional().default(""),
        checkOut: z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, "Use HH:mm").optional().default(""),
        presentHalf: presentHalfInput,
        notes: z.string().trim().max(300).optional().default(""),
      })
    )
    .min(1, "Nothing to save")
    .max(2000),
});

/**
 * Saves a day's attendance for many employees at once (upsert per employee).
 * Days created by an approved leave are left alone — cancel the leave to
 * change them — and a month with approved payroll is locked.
 */
export async function saveDailySheet(ctx: AuthContext, input: z.infer<typeof saveSheetSchema>, opts: ApprovedRun & { dryRun?: boolean } = {}) {
  const date = toDay(input.date);
  await assertPayrollOpen(ctx.businessId, [date], input.rows.map((r) => r.employeeId));
  const policy = await attendancePolicy(ctx.businessId);
  // A change an approver is releasing was checked when it was raised.
  if (!opts.approved) {
    assertHalfDayAllowed(policy, input.rows.map((r) => r.status));
    assertMarkingDatesAllowed(policy, [date], todayIn(await businessTimeZone(ctx.businessId)));
  }
  const rounding = roundingOf(policy);

  const ids = input.rows.map((r) => new Types.ObjectId(r.employeeId));
  const [emps, cal, existing] = await Promise.all([
    employeesDuring(ctx.businessId, date, date),
    loadCalendar(ctx.businessId, date, date),
    Attendance.find({ businessId: ctx.businessId, date, employeeId: { $in: ids } }).lean<AnyDoc[]>(),
  ]);
  const empMap = new Map(emps.map((e) => [String(e._id), e]));
  const leaveDays = new Set(existing.filter((r) => r.leaveApplicationId).map((r) => String(r.employeeId)));

  let saved = 0;
  let skipped = 0;
  const ops = [];
  for (const row of input.rows) {
    const emp = empMap.get(row.employeeId);
    if (!emp) throw AppError.badRequest("One of the employees is not on the rolls on this date", "EMPLOYEE_NOT_EMPLOYED");
    if (leaveDays.has(row.employeeId)) {
      skipped += 1;
      continue;
    }
    ops.push(markDayOp(ctx, emp, shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id), date, row, rounding));
    saved += 1;
  }
  // An import's preview runs every check above without writing or asking for approval.
  if (opts.dryRun) return { date: dayKey(date), saved, skipped };
  if (!opts.approved && ops.length > 0) {
    const held = await holdForApproval(ctx, {
      document: "hr-attendance-daily",
      targetKey: `attendance-daily:${dayKey(date)}`,
      summary: `Attendance of ${saved} employee(s) for ${dayKey(date)}`,
      details: [{ label: "Date", value: dayKey(date) }, { label: "Employees", value: String(saved) }, ...statusLines(input.rows.filter((r) => !leaveDays.has(r.employeeId)))],
      payload: input,
    });
    if (held) return held;
  }
  if (ops.length > 0) await Attendance.bulkWrite(ops);

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.attendance",
    documentType: "Attendance",
    newValue: { date: dayKey(date), saved, skipped },
  });

  return { date: dayKey(date), saved, skipped };
}

/* ------------------------------------------------------------------ */
/* One employee, whole month                                           */
/* ------------------------------------------------------------------ */

export const monthSheetQuery = z.object({
  employeeId: z.string().trim().regex(/^([a-f\d]{24})?$/i).optional(),
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});

export const saveMonthSchema = z.object({
  employeeId: objectId,
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  rows: z
    .array(
      z.object({
        date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-mm-dd"),
        status: z.enum(ATTENDANCE_STATUSES).refine((s) => s !== "LEAVE", "Leave is recorded through a leave request"),
        checkIn: hhmm,
        checkOut: hhmm,
        presentHalf: presentHalfInput,
        notes: z.string().trim().max(300).optional().default(""),
      })
    )
    .min(1, "Nothing to save")
    .max(31),
});

/**
 * One employee's whole month, day by day, for marking it in one go: each
 * day's kind (working, weekly off, holiday from their calendar), what is
 * recorded, whether they were employed, and the month's totals. Also lists
 * everyone on the rolls that month, for the employee picker.
 */
export async function employeeMonthSheet(ctx: AuthContext, query: z.infer<typeof monthSheetQuery>) {
  const { start, end } = monthRange(query.year, query.month);
  const emps = await employeesDuring(ctx.businessId, start, end);
  const employees = emps.map((e) => ({ id: String(e._id), name: e.name as string, code: e.employeeCode as string }));
  const emp = query.employeeId ? emps.find((e) => String(e._id) === query.employeeId) : undefined;
  if (!emp) return { year: query.year, month: query.month, employees, employee: null, locked: false, days: [], summary: null };

  const days = eachDay(start, end);
  const rules = await monthRules(ctx.businessId);
  const [cal, records, locked, labels, lead] = await Promise.all([
    loadCalendar(ctx.businessId, countingStart(start, rules), end),
    Attendance.find({ businessId: ctx.businessId, employeeId: emp._id, date: { $gte: start, $lte: end } }).lean<AnyDoc[]>(),
    payrollLockFor(ctx.businessId, [{ year: query.year, month: query.month }], [emp._id]),
    employeeLabels(ctx.businessId, [emp._id]),
    leadAttendance(ctx.businessId, [emp._id], start, rules),
  ]);
  const byDay = new Map(records.map((r) => [dayKey(toDay(r.date)), r]));
  const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
  const joined = toDay(emp.dateOfJoining);
  const exited = emp.dateOfExit ? toDay(emp.dateOfExit) : null;
  const penalty = (await monthPenalties(ctx.businessId, [emp], query.year, query.month)).get(String(emp._id))?.lopDays ?? 0;
  const { summary } = summarizeMonth(emp, cal, days, withLead(lead, emp._id, byDay), penalty, rules);
  const label = labels.get(String(emp._id));

  return {
    year: query.year,
    month: query.month,
    employees,
    employee: {
      id: String(emp._id),
      name: emp.name as string,
      code: emp.employeeCode as string,
      department: label?.department ?? "",
      designation: label?.designation ?? "",
      shift: { name: shift.name, startTime: shift.startTime, endTime: shift.endTime },
      /** On the day-wise Shift Rotation in this month: each day carries the shift worked (`days[].shift`). */
      rotating: Boolean(shift.roster),
    },
    locked: Boolean(locked),
    days: days.map((d) => {
      const kind = dayKind(cal, shift, d);
      const rec = byDay.get(dayKey(d));
      return {
        date: dayKey(d),
        weekday: d.getUTCDay(),
        dayKind: kind,
        holiday: shift.holidays?.get(dayKey(d)) ?? null,
        shift: shift.roster ? shiftLabel(ruleOn(shift, d)) : null,
        employed: d >= joined && (!exited || d <= exited),
        suggested: kind === "HOLIDAY" ? "HOLIDAY" : kind === "WEEKLY_OFF" ? "WEEKLY_OFF" : "PRESENT",
        record: rec
          ? {
              id: String(rec._id),
              checkInPlace: placeDto(rec.checkIn, rec.checkInLocation),
              checkOutPlace: placeDto(rec.checkOut, rec.checkOutLocation),
              status: rec.status as string,
              checkIn: (rec.checkIn as string) ?? "",
              checkOut: (rec.checkOut as string) ?? "",
              workedMinutes: rec.workedMinutes ?? 0,
              lateMinutes: rec.lateMinutes ?? 0,
              notes: (rec.notes as string) ?? "",
              source: rec.source as string,
              fromLeave: Boolean(rec.leaveApplicationId),
              presentHalf: (rec.presentHalf as string) ?? "",
            }
          : null,
      };
    }),
    summary,
  };
}

/**
 * Saves the days changed on the month sheet. Days on approved leave are left
 * alone (counted as skipped); days before joining or after the last working
 * day, or outside the month, are refused, as is a payroll-locked month.
 */
export async function saveEmployeeMonth(ctx: AuthContext, input: z.infer<typeof saveMonthSchema>, opts: ApprovedRun & { dryRun?: boolean } = {}) {
  const { start, end } = monthRange(input.year, input.month);
  const emp = await Employee.findOne({ _id: input.employeeId, businessId: ctx.businessId, deletedAt: null }).lean<AnyDoc>();
  if (!emp) throw AppError.notFound("Employee not found");
  const dates = input.rows.map((r) => toDay(r.date));
  if (new Set(input.rows.map((r) => r.date)).size !== input.rows.length) throw AppError.badRequest("A day is listed twice", "DUPLICATE_DAY");
  if (dates.some((d) => d < start || d > end)) throw AppError.badRequest("Every day must be in the chosen month", "OUTSIDE_MONTH");
  const joined = toDay(emp.dateOfJoining);
  const exited = emp.dateOfExit ? toDay(emp.dateOfExit) : null;
  if (dates.some((d) => d < joined || (exited && d > exited))) {
    throw AppError.badRequest(`${emp.name} was not on the rolls on some of these days`, "EMPLOYEE_NOT_EMPLOYED");
  }
  await assertPayrollOpen(ctx.businessId, dates, [emp._id]);
  const policy = await attendancePolicy(ctx.businessId);
  if (!opts.approved) {
    assertHalfDayAllowed(policy, input.rows.map((r) => r.status));
    assertMarkingDatesAllowed(policy, dates, todayIn(await businessTimeZone(ctx.businessId)));
  }
  const rounding = roundingOf(policy);

  const [cal, onLeave] = await Promise.all([
    loadCalendar(ctx.businessId, start, end),
    Attendance.find({ businessId: ctx.businessId, employeeId: emp._id, date: { $in: dates }, leaveApplicationId: { $ne: null } }, { date: 1 }).lean<AnyDoc[]>(),
  ]);
  const leaveDays = new Set(onLeave.map((r) => dayKey(toDay(r.date))));
  const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
  const rows = input.rows.filter((r) => !leaveDays.has(r.date));
  const monthKey = `${input.year}-${String(input.month).padStart(2, "0")}`;
  // An import's preview runs every check above without writing or asking for approval.
  if (opts.dryRun) return { saved: rows.length, skipped: input.rows.length - rows.length };
  if (!opts.approved && rows.length > 0) {
    const held = await holdForApproval(ctx, {
      document: "hr-attendance-monthly",
      targetKey: `attendance-month:${emp._id}:${monthKey}`,
      recordId: emp._id,
      number: emp.employeeCode,
      summary: `${emp.employeeCode} ${emp.name}: ${rows.length} day(s) of ${monthKey}`,
      details: [{ label: "Employee", value: `${emp.employeeCode} ${emp.name}` }, { label: "Month", value: monthKey }, { label: "Days", value: String(rows.length) }, ...statusLines(rows)],
      employeeId: emp._id,
      payload: input,
    });
    if (held) return held;
  }
  if (rows.length > 0) await Attendance.bulkWrite(rows.map((r) => markDayOp(ctx, emp, shift, toDay(r.date), r, rounding)));

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.attendance",
    documentType: "Attendance",
    documentId: emp._id,
    newValue: { employee: emp.employeeCode, month: `${input.year}-${String(input.month).padStart(2, "0")}`, saved: rows.length, skipped: input.rows.length - rows.length },
  });
  return { saved: rows.length, skipped: input.rows.length - rows.length };
}

/* ------------------------------------------------------------------ */
/* Reset a month                                                       */
/* ------------------------------------------------------------------ */

export const resetMonthSchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    month: z.coerce.number().int().min(1).max(12),
    /** One employee's month, or everyone's (optionally one department's). */
    scope: z.enum(["EMPLOYEE", "ALL"]),
    employeeId: z.string().trim().regex(/^([a-f\d]{24})?$/i).optional().default(""),
    departmentId: z.string().trim().regex(/^([a-f\d]{24})?$/i).optional().default(""),
    reason: z.string().trim().min(3, "Say why the month is being reset").max(300),
  })
  .refine((v) => v.scope !== "EMPLOYEE" || v.employeeId !== "", { message: "Choose the employee", path: ["employeeId"] });

export interface ResetMonthResult {
  /** Days whose marking was removed. */
  deleted: number;
  /** Employees who had at least one such day. */
  employees: number;
  /** Days on approved leave, which stay (cancel the leave to change them). */
  keptLeave: number;
}

/**
 * Clears what was marked for a month (daily sheet, monthly sheet, import, punches, approved corrections),
 * so it can be marked or imported again from scratch. Days written by an approved leave stay. Refused when
 * the month's payroll is approved or paid, and subject to the backdating limit like any attendance change;
 * a draft payroll for the month goes stale and must be regenerated. Goes through the "hr-attendance-reset"
 * approval scheme when one is active. The removed days are kept in the audit log.
 */
export async function resetMonthAttendance(
  ctx: AuthContext,
  input: z.infer<typeof resetMonthSchema>,
  opts: ApprovedRun & { dryRun?: boolean } = {}
): Promise<ResetMonthResult | HeldResult> {
  const { start, end } = monthRange(input.year, input.month);
  const monthKey = `${input.year}-${String(input.month).padStart(2, "0")}`;

  let emps = await employeesDuring(ctx.businessId, start, end);
  if (input.scope === "EMPLOYEE") {
    emps = emps.filter((e) => String(e._id) === input.employeeId);
    if (emps.length === 0) throw AppError.badRequest("That employee was not on the rolls in this month", "EMPLOYEE_NOT_EMPLOYED");
  } else if (input.departmentId) {
    emps = emps.filter((e) => String(e.departmentId ?? "") === input.departmentId);
  }
  const ids = emps.map((e) => e._id as Types.ObjectId);
  // Employees whose payroll for the month is approved (department-wise payroll locks some only).
  await assertPayrollOpen(ctx.businessId, [start], ids);
  const inMonth = { businessId: ctx.businessId, date: { $gte: start, $lte: end }, employeeId: { $in: ids } };
  const [rows, keptLeave] = await Promise.all([
    Attendance.find({ ...inMonth, leaveApplicationId: null }, { employeeId: 1, date: 1, status: 1, checkIn: 1, checkOut: 1, notes: 1, source: 1 }).lean<AnyDoc[]>(),
    Attendance.countDocuments({ ...inMonth, leaveApplicationId: { $ne: null } }),
  ]);
  const result: ResetMonthResult = { deleted: rows.length, employees: new Set(rows.map((r) => String(r.employeeId))).size, keptLeave };
  if (opts.dryRun || rows.length === 0) return result;

  if (!opts.approved) {
    const policy = await attendancePolicy(ctx.businessId);
    assertMarkingDatesAllowed(policy, rows.map((r) => toDay(r.date)), todayIn(await businessTimeZone(ctx.businessId)));
  }

  const one = input.scope === "EMPLOYEE" ? emps[0] : null;
  const who = one ? `${one.employeeCode} ${one.name}` : input.departmentId ? `Department (${emps.length} employee(s))` : "All employees";
  if (!opts.approved) {
    const held = await holdForApproval(ctx, {
      document: "hr-attendance-reset",
      targetKey: `attendance-reset:${monthKey}:${one ? String(one._id) : input.departmentId || "all"}`,
      recordId: one?._id,
      number: one?.employeeCode,
      summary: `Reset attendance of ${monthKey} for ${who}: ${result.deleted} day(s)`,
      details: [
        { label: "Month", value: monthKey },
        { label: "Employees", value: who },
        { label: "Days removed", value: String(result.deleted) },
        { label: "Reason", value: input.reason },
      ],
      employeeId: one?._id,
      payload: input,
    });
    if (held) return held;
  }

  // Only the rows counted above: a day marked meanwhile is left as it is.
  const res = await Attendance.deleteMany({ businessId: ctx.businessId, _id: { $in: rows.map((r) => r._id) }, leaveApplicationId: null });
  const codes = new Map(emps.map((e) => [String(e._id), String(e.employeeCode)]));
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "DELETE",
    module: "hr.attendance",
    documentType: "Attendance",
    documentId: one?._id,
    reason: input.reason,
    // What was removed, compactly, so the month can be put back by hand if the reset was a mistake.
    oldValue: {
      month: monthKey,
      days: rows.map((r) => ({ employee: codes.get(String(r.employeeId)), date: dayKey(toDay(r.date)), status: r.status, checkIn: r.checkIn ?? "", checkOut: r.checkOut ?? "", notes: r.notes ?? "", source: r.source })),
    },
    newValue: { month: monthKey, scope: who, deleted: res.deletedCount, keptLeave },
  });
  return { ...result, deleted: res.deletedCount ?? result.deleted };
}

/* ------------------------------------------------------------------ */
/* Monthly register                                                    */
/* ------------------------------------------------------------------ */

export async function monthlyRegister(ctx: AuthContext, year: number, month: number, filter: { employeeId?: string; departmentId?: string } = {}) {
  const { start, end } = monthRange(year, month);
  const days = eachDay(start, end);
  let emps = await employeesDuring(ctx.businessId, start, end);
  if (filter.employeeId) emps = emps.filter((e) => String(e._id) === filter.employeeId);
  if (filter.departmentId) emps = emps.filter((e) => String(e.departmentId ?? "") === filter.departmentId);

  const rules = await monthRules(ctx.businessId);
  const [cal, records, labels, penalties, lead] = await Promise.all([
    loadCalendar(ctx.businessId, countingStart(start, rules), end),
    Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, employeeId: { $in: emps.map((e) => e._id) } }).lean<AnyDoc[]>(),
    employeeLabels(ctx.businessId, emps.map((e) => e._id)),
    monthPenalties(ctx.businessId, emps, year, month),
    leadAttendance(ctx.businessId, emps.map((e) => e._id), start, rules),
  ]);
  const byEmp = new Map<string, Map<string, AnyDoc>>();
  for (const r of records) {
    const k = String(r.employeeId);
    if (!byEmp.has(k)) byEmp.set(k, new Map());
    byEmp.get(k)!.set(dayKey(toDay(r.date)), r);
  }
  // Loaded when needed: overtime.ts reaches back into this module through payroll.
  const { monthOvertime } = await import("./overtime");
  const overtime = await monthOvertime(ctx.businessId, emps, year, month, { cal, records: byEmp });

  const rows = emps.map((e) => {
    const { codes, summary } = summarizeMonth(e, cal, days, withLead(lead, e._id, byEmp.get(String(e._id))), penalties.get(String(e._id))?.lopDays ?? 0, rules);
    const label = labels.get(String(e._id));
    const ot = overtime.get(String(e._id));
    return {
      employeeId: String(e._id),
      employeeCode: e.employeeCode,
      name: e.name,
      department: label?.department ?? "",
      codes,
      summary,
      payableDays: days.length - summary.lopDays,
      /** OT-applicable employees only: the month's overtime and OT days, paid (OVERTIME) or credited as leave (LEAVE). */
      overtime: ot ? { as: ot.as, minutes: ot.minutes, otDays: ot.otDays, matrix: Boolean(ot.matrix) } : null,
    };
  });

  return {
    year,
    month,
    days: days.map((d) => ({ date: dayKey(d), day: d.getUTCDate(), weekday: d.getUTCDay(), holiday: holidaysFor(cal).get(dayKey(d)) ?? null })),
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* Self-service punch                                                  */
/* ------------------------------------------------------------------ */

/** Yesterday's check-in that has no check-out, if any. */
function openPunchFromYesterday(businessId: Types.ObjectId, employeeId: Types.ObjectId, today: Date) {
  return Attendance.findOne({
    businessId,
    employeeId,
    date: addDays(today, -1),
    checkIn: { $nin: [null, ""] },
    $or: [{ checkOut: { $exists: false } }, { checkOut: { $in: [null, ""] } }],
  });
}

/** True when `now` today is at most `hours` after yesterday's `checkIn` (both "HH:mm"). */
export function withinCloseWindow(checkIn: string | undefined | null, now: string, hours: number): boolean {
  const inMin = minutesOf(checkIn);
  const nowMin = minutesOf(now);
  return inMin !== null && nowMin !== null && nowMin + 24 * 60 - inMin <= hours * 60;
}

/**
 * Check in (first punch of the day) or check out (second), in the business's
 * time zone. A new date starts with a check-in even when yesterday's check-out
 * was missed, unless Attendance Settings turn "Start each day with a fresh In
 * punch" off: then a punch soon enough after yesterday's open check-in closes it.
 */
export async function punch(ctx: AuthContext, location?: PunchLocation) {
  const emp = await selfEmployee(ctx);
  const place = await punchPlace(ctx.businessId, location);
  const tz = await businessTimeZone(ctx.businessId);
  const date = todayIn(tz);
  const now = nowTimeIn(tz);
  const policy = await attendancePolicy(ctx.businessId);
  const rounding = roundingOf(policy);
  const rec = await Attendance.findOne({ businessId: ctx.businessId, employeeId: emp._id, date });

  if (!policy.punchResetOnDayChange && !rec?.checkIn) {
    const open = await openPunchFromYesterday(ctx.businessId, emp._id, date);
    if (open && withinCloseWindow(open.checkIn, now, policy.punchCloseWithinHours)) {
      const day = toDay(open.date);
      await assertPayrollOpen(ctx.businessId, [day], [emp._id]);
      const yCal = await loadCalendar(ctx.businessId, day, day);
      const yShift = ruleOn(shiftFor(yCal, emp.shiftId, emp.holidayCalendarId, emp._id), day);
      const times = computeTimes(yShift, open.checkIn, now, rounding);
      const status = open.leaveApplicationId ? open.status : dayStatusFromHours(policy, statusFromHours(yShift, times.workedMinutes));
      const presentHalf = open.leaveApplicationId ? open.presentHalf : status === "HALF_DAY" ? halfFromTimes(yShift, open.checkIn, now) : "";
      open.set({ checkOut: now, checkOutLocation: place, ...times, status, presentHalf, updatedBy: ctx.userId });
      await open.save();
      return { action: "CHECK_OUT" as const, time: now, date: dayKey(day), workedMinutes: times.workedMinutes, status };
    }
  }

  await assertPayrollOpen(ctx.businessId, [date], [emp._id]);
  const cal = await loadCalendar(ctx.businessId, date, date);
  const shift = ruleOn(shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id), date);

  if (rec?.leaveApplicationId && rec.status === "LEAVE") {
    throw AppError.badRequest("You are on approved leave today.", "ON_LEAVE");
  }

  if (!rec || !rec.checkIn) {
    const times = computeTimes(shift, now, "", rounding);
    await Attendance.updateOne(
      { businessId: ctx.businessId, employeeId: emp._id, date },
      {
        $set: { status: rec?.status === "HALF_DAY" ? "HALF_DAY" : "PRESENT", checkIn: now, checkOut: "", checkInLocation: place, checkOutLocation: null, ...times, source: "SELF", updatedBy: ctx.userId },
        $setOnInsert: { createdBy: ctx.userId, leaveApplicationId: null, leaveIsPaid: true, notes: "" },
      },
      { upsert: true }
    );
    return { action: "CHECK_IN" as const, time: now, date: dayKey(date), lateMinutes: times.lateMinutes };
  }

  if (rec.checkOut) throw AppError.badRequest(`You already checked out at ${rec.checkOut} today.`, "ALREADY_CHECKED_OUT");

  const times = computeTimes(shift, rec.checkIn, now, rounding);
  // A half-day leave keeps its status; otherwise the hours decide (a half day only where half days are allowed).
  const status = rec.leaveApplicationId ? rec.status : dayStatusFromHours(policy, statusFromHours(shift, times.workedMinutes));
  // A half-day leave keeps the half it leaves free; otherwise the punches say which half was worked.
  const presentHalf = rec.leaveApplicationId ? rec.presentHalf : status === "HALF_DAY" ? halfFromTimes(shift, rec.checkIn, now) : "";
  rec.set({ checkOut: now, checkOutLocation: place, ...times, status, presentHalf, updatedBy: ctx.userId });
  await rec.save();
  return { action: "CHECK_OUT" as const, time: now, date: dayKey(date), workedMinutes: times.workedMinutes, status };
}

/** Today's punch state plus the month so far, for the self-service screen. */
export async function myAttendance(ctx: AuthContext, year: number, month: number) {
  const emp = await selfEmployee(ctx);
  const tz = await businessTimeZone(ctx.businessId);
  const today = todayIn(tz);
  const { start, end } = monthRange(year, month);
  const days = eachDay(start, end);
  const rules = await monthRules(ctx.businessId);
  const [cal, records, pendingLeaves, lead] = await Promise.all([
    loadCalendar(ctx.businessId, countingStart(start, rules), end),
    Attendance.find({ businessId: ctx.businessId, employeeId: emp._id, date: { $gte: start, $lte: end } }).lean<AnyDoc[]>(),
    LeaveApplication.countDocuments({ businessId: ctx.businessId, employeeId: emp._id, status: "PENDING" }),
    leadAttendance(ctx.businessId, [emp._id], start, rules),
  ]);
  const map = new Map(records.map((r) => [dayKey(toDay(r.date)), r]));
  const penalty = (await monthPenalties(ctx.businessId, [emp], year, month)).get(String(emp._id))?.lopDays ?? 0;
  const { codes, summary } = summarizeMonth(emp, cal, days, withLead(lead, emp._id, map), penalty, rules);
  const todayRec = await Attendance.findOne({ businessId: ctx.businessId, employeeId: emp._id, date: today }).lean<AnyDoc>();
  const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
  // Yesterday's check-in still open: the next punch closes it (night-shift carry-over), or it is a missed check-out.
  const policy = await attendancePolicy(ctx.businessId);
  const open = await openPunchFromYesterday(ctx.businessId, emp._id, today);
  const carried = open && !policy.punchResetOnDayChange && !todayRec?.checkIn && withinCloseWindow(open.checkIn, nowTimeIn(tz), policy.punchCloseWithinHours) ? open : null;
  return {
    today: {
      date: dayKey(today),
      checkIn: carried?.checkIn ?? todayRec?.checkIn ?? "",
      checkOut: carried ? "" : (todayRec?.checkOut ?? ""),
      status: carried ? carried.status : (todayRec?.status ?? null),
      /** On a half day, the half worked ("" when not known). */
      presentHalf: ((carried ? carried.presentHalf : todayRec?.presentHalf) as string) ?? "",
      shift: (({ name, startTime, endTime }) => ({ name, startTime, endTime }))(ruleOn(shift, today)),
      /** The day the open check-in belongs to when it is yesterday's (the next punch checks out of that day). */
      openFrom: carried ? dayKey(toDay(carried.date)) : null,
      /** Yesterday's check-in that was never checked out, when each day starts afresh. */
      missedCheckOut: open && !carried ? dayKey(toDay(open.date)) : null,
    },
    days: days.map((d, i) => ({
      date: dayKey(d),
      day: d.getUTCDate(),
      weekday: d.getUTCDay(),
      code: codes[i],
      checkIn: map.get(dayKey(d))?.checkIn ?? "",
      checkOut: map.get(dayKey(d))?.checkOut ?? "",
      holiday: shift.holidays?.get(dayKey(d)) ?? null,
    })),
    summary,
    pendingLeaves,
  };
}
