import type { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { getSettings } from "@/lib/settings/service";
import type { AttendanceRegularizationSettings } from "@/lib/settings/definitions";
import { addDays, dayKey } from "./calendar";
import type { MonthRules } from "./attendance";
import type { SandwichKinds } from "./sandwich";

/*
 * Attendance Settings, the rules outside regularization. The screen stores
 * everything under one section (see attendanceRegularizationSchema); the
 * regularization fields are read by regularization.ts, the rest here.
 *
 *  - Allow half day: HR marking, correction requests and the web punch.
 *  - Backdated marking: HR's daily and monthly attendance sheets.
 *  - Shift rounding: wherever check-in / check-out times are turned into late,
 *    worked and overtime minutes (computeTimes).
 *
 * Every default leaves behaviour as it was before the setting existed.
 */

export type AttendancePolicy = AttendanceRegularizationSettings;

export function attendancePolicy(businessId: Types.ObjectId): Promise<AttendancePolicy> {
  return getSettings<AttendancePolicy>(businessId, "attendance-regularization");
}

/** The settings summarizeMonth follows; every caller that counts a month passes them, so register, payroll and F&F agree. */
export async function monthRules(businessId: Types.ObjectId): Promise<MonthRules> {
  const p = await attendancePolicy(businessId);
  const kinds = sandwichKinds(p);
  return {
    weeklyOffUnpaidIfAbsent: Boolean(p.weeklyOffUnpaidIfAbsentMonth),
    ...(p.sandwichAbsent && (kinds.weeklyOffs || kinds.holidays) ? { sandwich: kinds } : {}),
  };
}

/** Which off days the sandwich rule reaches (Attendance Settings → Sandwich rule). */
export function sandwichKinds(p: Pick<AttendancePolicy, "sandwichWeeklyOffs" | "sandwichHolidays">): SandwichKinds {
  return { weeklyOffs: p.sandwichWeeklyOffs !== false, holidays: p.sandwichHolidays !== false };
}

/**
 * The sandwich rule for leave of this type: the off days it counts inside a request, or null when the
 * rule is off, the type is not on its list, or it reaches no kind of off day.
 */
export function leaveSandwich(p: Pick<AttendancePolicy, "sandwichLeave" | "sandwichLeaveTypes" | "sandwichWeeklyOffs" | "sandwichHolidays">, leaveTypeId: unknown): SandwichKinds | null {
  if (!p.sandwichLeave) return null;
  if ((p.sandwichLeaveTypes ?? []).length > 0 && !p.sandwichLeaveTypes.includes(String(leaveTypeId ?? ""))) return null;
  const kinds = sandwichKinds(p);
  return kinds.weeklyOffs || kinds.holidays ? kinds : null;
}

/* ------------------------------------------------------------------ */
/* Shift rounding                                                      */
/* ------------------------------------------------------------------ */

export interface ShiftRounding {
  beforeIn: number;
  afterIn: number;
  beforeOut: number;
  afterOut: number;
}

/** The rounding to apply, or undefined when every window is 0 (the common case). */
export function roundingOf(p: Pick<AttendancePolicy, "roundBeforeIn" | "roundAfterIn" | "roundBeforeOut" | "roundAfterOut">): ShiftRounding | undefined {
  const r = { beforeIn: p.roundBeforeIn, afterIn: p.roundAfterIn, beforeOut: p.roundBeforeOut, afterOut: p.roundAfterOut };
  return r.beforeIn || r.afterIn || r.beforeOut || r.afterOut ? r : undefined;
}

const DAY = 24 * 60;

/** Signed minutes from b to a on a 24-hour clock, in (-720, 720]. */
export function clockGap(a: number, b: number): number {
  let d = (((a - b) % DAY) + DAY) % DAY;
  if (d > DAY / 2) d -= DAY;
  return d;
}

/**
 * A punch (minutes after midnight) within `before` minutes ahead of, or
 * `after` minutes past, the anchor (the shift's start or end) counts as exactly
 * the anchor. Works across midnight, so night shifts round too.
 */
export function roundPunch(punch: number, anchor: number, before: number, after: number): number {
  const g = clockGap(punch, anchor);
  if (g < 0 && -g <= before) return anchor;
  if (g > 0 && g <= after) return anchor;
  return punch;
}

/* ------------------------------------------------------------------ */
/* Half day and backdated marking                                      */
/* ------------------------------------------------------------------ */

/** Refuses a half day when the workspace doesn't allow them. */
export function assertHalfDayAllowed(p: Pick<AttendancePolicy, "allowHalfDay">, statuses: Iterable<string>): void {
  if (p.allowHalfDay) return;
  for (const s of statuses) {
    if (s === "HALF_DAY") throw AppError.badRequest("Half days are not allowed in Attendance Settings.", "HALF_DAY_NOT_ALLOWED");
  }
}

/** With half days off, hours short of a full day count as absent instead of a half day. */
export function dayStatusFromHours<T extends string>(p: Pick<AttendancePolicy, "allowHalfDay">, status: T): T | "ABSENT" {
  return status === "HALF_DAY" && !p.allowHalfDay ? "ABSENT" : status;
}

/**
 * Refuses cancelling an approved leave the settings don't allow: cancellation
 * switched off, a leave type that isn't on the list, or a leave that started
 * further back than the limit. `app` is the leave application; `today` is the
 * workspace's current day.
 */
export function assertLeaveCancellable(
  p: Pick<AttendancePolicy, "leaveCancelAllowed" | "leaveCancelTypes" | "leaveCancelPastDaysLimit">,
  app: { leaveTypeId?: unknown; fromDate: Date },
  today: Date
): void {
  if (!p.leaveCancelAllowed) {
    throw AppError.badRequest("Cancelling approved leave is turned off in Attendance Settings.", "LEAVE_CANCEL_OFF");
  }
  if (p.leaveCancelTypes.length > 0 && !p.leaveCancelTypes.includes(String(app.leaveTypeId ?? ""))) {
    throw AppError.badRequest("This leave type can't be cancelled once approved (Attendance Settings → Leave cancellation).", "LEAVE_CANCEL_TYPE");
  }
  if (p.leaveCancelPastDaysLimit > 0 && app.fromDate < addDays(today, -p.leaveCancelPastDaysLimit)) {
    throw AppError.badRequest(`Leave that started more than ${p.leaveCancelPastDaysLimit} day(s) ago can't be cancelled.`, "LEAVE_CANCEL_PAST_LIMIT");
  }
}

/**
 * Refuses HR marking attendance further back than the settings allow: not at
 * all before today when backdating is off, or beyond N days when it has a
 * limit. `today` is the workspace's current day.
 */
export function assertMarkingDatesAllowed(p: Pick<AttendancePolicy, "markBackdatedApplicable" | "markPastDaysLimit">, dates: Date[], today: Date): void {
  if (p.markBackdatedApplicable && p.markPastDaysLimit === 0) return;
  const oldest = p.markBackdatedApplicable ? addDays(today, -p.markPastDaysLimit) : today;
  const tooOld = dates.filter((d) => d < oldest).sort((a, b) => a.getTime() - b.getTime())[0];
  if (!tooOld) return;
  throw AppError.badRequest(
    p.markBackdatedApplicable
      ? `Attendance can be marked only for the last ${p.markPastDaysLimit} day(s). ${dayKey(tooOld)} is earlier than ${dayKey(oldest)}.`
      : `Backdated attendance is not allowed in Attendance Settings. ${dayKey(tooOld)} is before today.`,
    "BACKDATED_ATTENDANCE_NOT_ALLOWED"
  );
}
