import type { Types } from "mongoose";
import { Attendance } from "@/models/hr";
import { attendancePolicy, type AttendancePolicy } from "./attendancePolicy";
import { dayKey, monthRange, toDay } from "./calendar";
import type { AnyDoc } from "./common";

/*
 * Late coming and early leaving (Attendance Settings → Late coming / Early
 * leaving). Both turn into loss-of-pay days, added in summarizeMonth, so the
 * attendance register, payroll and full & final settlement all agree.
 *
 * For each rule:
 *  - A day is "late" (or "early") when its minutes are more than Threshold 1.
 *    Late minutes are already net of the shift's grace; early minutes are how
 *    far before the shift's end the check-out was.
 *  - Counting rule: every N such days within a period costs one penalty, where
 *    N is "No. of occurrences". Periods are `periodMonths` long, starting at
 *    `periodStartMonth`, and never begin before "Rules apply from". The penalty
 *    falls in the month the Nth day is reached.
 *  - Tolerance rule: a day beyond Threshold 2 costs its own penalty in its own
 *    month, and is not counted again by the counting rule.
 *  - A penalty is half a day (Half absent) or a whole day (Absent) of loss of
 *    pay. Permanent work-from-home employees are never penalized.
 */

export type PenaltyKind = "HALF_ABSENT" | "ABSENT";

/** Loss-of-pay days one penalty costs. */
export const penaltyDaysOf = (kind: PenaltyKind): number => (kind === "ABSENT" ? 1 : 0.5);

export interface PenaltyRule {
  activate: boolean;
  threshold1: number;
  occurrences: number;
  periodMonths: number;
  periodStartMonth: number;
  penalty: PenaltyKind;
  toleranceActivate: boolean;
  threshold2: number;
  tolerancePenalty: PenaltyKind;
}

export function ruleOf(p: AttendancePolicy, kind: "late" | "early"): PenaltyRule {
  return kind === "late"
    ? {
        activate: p.lateActivate,
        threshold1: p.lateThreshold1,
        occurrences: p.lateOccurrences,
        periodMonths: p.latePeriodMonths,
        periodStartMonth: p.latePeriodStartMonth,
        penalty: p.latePenalty,
        toleranceActivate: p.lateToleranceActivate,
        threshold2: p.lateThreshold2,
        tolerancePenalty: p.lateTolerancePenalty,
      }
    : {
        activate: p.earlyActivate,
        threshold1: p.earlyThreshold1,
        occurrences: p.earlyOccurrences,
        periodMonths: p.earlyPeriodMonths,
        periodStartMonth: p.earlyPeriodStartMonth,
        penalty: p.earlyPenalty,
        toleranceActivate: p.earlyToleranceActivate,
        threshold2: p.earlyThreshold2,
        tolerancePenalty: p.earlyTolerancePenalty,
      };
}

const countingOn = (r: PenaltyRule) => r.activate && r.occurrences > 0;
const toleranceOn = (r: PenaltyRule) => r.toleranceActivate && r.threshold2 > 0;
export const ruleIsOn = (r: PenaltyRule): boolean => countingOn(r) || toleranceOn(r);

/** Months since year 0 (year × 12 + month − 1): an index periods can be counted in. */
export const monthIndex = (year: number, month: number): number => year * 12 + (month - 1);

/** The first month of the period that contains `index`, for periods of `periodMonths` starting at `startMonth` (1–12). */
export function periodStartIndex(index: number, periodMonths: number, startMonth: number): number {
  const offset = startMonth - 1;
  return index - ((((index - offset) % periodMonths) + periodMonths) % periodMonths);
}

const pad = (n: number) => String(n).padStart(2, "0");
const monthKeyOf = (index: number) => `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;

export interface PenaltyDay {
  /** yyyy-mm-dd */
  key: string;
  /** Late (or early) minutes that day. */
  minutes: number;
}

/**
 * Loss-of-pay days one rule costs in the given month. `days` are the late (or
 * early) days from the start of the period through the end of that month;
 * `from` is "Rules apply from" (yyyy-mm-dd).
 */
export function rulePenalty(rule: PenaltyRule, from: string, days: PenaltyDay[], year: number, month: number): number {
  if (!ruleIsOn(rule)) return 0;
  const current = `${year}-${pad(month)}`;
  const eligible = days.filter((d) => d.key >= from && d.key.slice(0, 7) <= current);
  const tolerated = (d: PenaltyDay) => toleranceOn(rule) && d.minutes > rule.threshold2;
  let total = 0;

  if (toleranceOn(rule)) {
    total += eligible.filter((d) => d.key.slice(0, 7) === current && tolerated(d)).length * penaltyDaysOf(rule.tolerancePenalty);
  }
  if (countingOn(rule)) {
    const counted = eligible.filter((d) => !tolerated(d) && d.minutes > rule.threshold1);
    const through = counted.length;
    const before = counted.filter((d) => d.key.slice(0, 7) < current).length;
    total += (Math.floor(through / rule.occurrences) - Math.floor(before / rule.occurrences)) * penaltyDaysOf(rule.penalty);
  }
  return total;
}

export interface EmployeePenalty {
  /** Loss-of-pay days both rules cost this month. */
  lopDays: number;
  lateDays: number;
  earlyDays: number;
}

/**
 * The late and early penalties of the given employees for a month, by employee
 * id. Empty (and no database read beyond the settings) while no rule is on.
 */
export async function monthPenalties(
  businessId: Types.ObjectId,
  emps: { _id: unknown; permanentWfh?: boolean }[],
  year: number,
  month: number
): Promise<Map<string, EmployeePenalty>> {
  const out = new Map<string, EmployeePenalty>();
  if (emps.length === 0) return out;
  const policy = await attendancePolicy(businessId);
  const late = ruleOf(policy, "late");
  const early = ruleOf(policy, "early");
  if (!policy.penaltiesFrom || (!ruleIsOn(late) && !ruleIsOn(early))) return out;

  const index = monthIndex(year, month);
  // Where each rule's period starts; a rule with only a tolerance looks at this month alone.
  const startOf = (r: PenaltyRule) => (countingOn(r) ? periodStartIndex(index, r.periodMonths, r.periodStartMonth) : index);
  const starts = [late, early].filter(ruleIsOn).map(startOf);
  const earliest = Math.min(...starts);
  const rangeStart = dayKey(toDay(`${monthKeyOf(earliest)}-01`));
  const { end } = monthRange(year, month);

  const rows = await Attendance.find(
    {
      businessId,
      employeeId: { $in: emps.filter((e) => !e.permanentWfh).map((e) => e._id) },
      date: { $gte: toDay(rangeStart > policy.penaltiesFrom ? rangeStart : policy.penaltiesFrom), $lte: end },
      $or: [{ lateMinutes: { $gt: 0 } }, { earlyMinutes: { $gt: 0 } }],
    },
    { employeeId: 1, date: 1, lateMinutes: 1, earlyMinutes: 1 }
  ).lean<AnyDoc[]>();

  const byEmployee = new Map<string, AnyDoc[]>();
  for (const r of rows) {
    const k = String(r.employeeId);
    byEmployee.set(k, [...(byEmployee.get(k) ?? []), r]);
  }
  for (const [id, mine] of byEmployee) {
    const minutes = (field: "lateMinutes" | "earlyMinutes", rule: PenaltyRule): PenaltyDay[] => {
      const periodFrom = `${monthKeyOf(startOf(rule))}-01`;
      return mine
        .map((r) => ({ key: dayKey(toDay(r.date)), minutes: Number(r[field] ?? 0) }))
        .filter((d) => d.minutes > 0 && d.key >= periodFrom);
    };
    const lateDays = rulePenalty(late, policy.penaltiesFrom, minutes("lateMinutes", late), year, month);
    const earlyDays = rulePenalty(early, policy.penaltiesFrom, minutes("earlyMinutes", early), year, month);
    if (lateDays + earlyDays > 0) out.set(id, { lopDays: lateDays + earlyDays, lateDays, earlyDays });
  }
  return out;
}
