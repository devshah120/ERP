import type { Types } from "mongoose";
import { Holiday, HolidayCalendar, Shift, ShiftRotation, ShiftRosterDay, Employee, WEEKDAYS, WORKING_STATUSES, ROTATION_SHIFT_FIELDS } from "@/models/hr";
import { AppError } from "@/lib/errors/AppError";
import { shiftHours } from "./shiftHours";

export { shiftHours };

/**
 * Calendar days in HR are stored as UTC midnight of the date, so "2026-11-22"
 * is the same instant whatever the server's time zone. Every date the HR
 * services accept or return goes through these helpers.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2026-11-22" (or any parseable date) → UTC midnight of that calendar day. */
export function toDay(value: string | Date): Date {
  if (value instanceof Date) return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw AppError.badRequest("Enter a valid date", "BAD_DATE");
    return toDay(d);
  }
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** UTC midnight → "2026-11-22". */
export function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * DAY_MS);
}

/** Every calendar day from `from` to `to`, inclusive. */
export function eachDay(from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let d = toDay(from); d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function monthRange(year: number, month: number): { start: Date; end: Date; days: number } {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  return { start, end, days: end.getUTCDate() };
}

export function weekdayName(d: Date): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[d.getUTCDay()];
}

/** "09:30" → 570. Blank or malformed → null. */
export function minutesOf(time: string | undefined | null): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Today's calendar day in the business's time zone (India by default), or the day of `at` there. */
export function todayIn(timeZone = "Asia/Kolkata", at: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return toDay(parts);
}

/** Current "HH:mm" in the business's time zone. */
export function nowTimeIn(timeZone = "Asia/Kolkata"): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

export interface ShiftRule {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  halfDayHours: number;
  fullDayHours: number;
  weeklyOffs: string[];
  /**
   * Holidays (day key → name) of the employee this rule was made for, from
   * their holiday calendar. Absent: the calendar's holidays for everyone.
   */
  holidays?: Map<string, string>;
  /**
   * The employee's shift rotations (latest start first). On a day one covers,
   * its shift replaces this rule: read a day's rule with `ruleOn()`.
   */
  rotations?: RotationSpan[];
  /**
   * Days set on the Day-wise Shift Roster (day key → entry). They outrank
   * rotations and the employee's own shift: read a day's rule with `ruleOn()`.
   */
  roster?: Map<string, RosterEntry>;
}

/** One Day-wise Shift Roster day, with its shift resolved. */
export interface RosterEntry {
  /** Absent: the usual shift (rotation or own) keeps its timings. */
  shift?: ShiftRule;
  weeklyOff: boolean;
}

/** A roster day as loaded, before its shift is resolved. */
export interface RosterRow {
  shiftId: string | null;
  weeklyOff: boolean;
  workLocation: string;
}

/** One shift rotation of an employee, with its shifts' rules resolved. */
export interface RotationSpan {
  from: Date;
  /** null = open-ended. */
  to: Date | null;
  everyDays: number;
  shifts: ShiftRule[];
}

/** A rotation as loaded, before its shifts are resolved. */
export interface RotationRow {
  from: Date;
  to: Date | null;
  everyDays: number;
  shiftIds: string[];
}

const FALLBACK_SHIFT: ShiftRule = {
  id: "",
  name: "General",
  startTime: "09:30",
  endTime: "18:30",
  graceMinutes: 15,
  ...shiftHours("09:30", "18:30"),
  weeklyOffs: ["SUNDAY"],
};

/**
 * Everything needed to classify days for a date range: holidays by day and
 * each shift's rules, plus the shift an employee without one falls back to.
 * Holidays on no calendar (`holidays`) apply to everyone; `calendarHolidays`
 * adds each holiday calendar's own, and an employee without a calendar
 * follows `defaultCalendarId`.
 */
export interface HrCalendar {
  holidays: Map<string, string>;
  calendarHolidays?: Map<string, Map<string, string>>;
  defaultCalendarId?: string | null;
  shifts: Map<string, ShiftRule>;
  defaultShift: ShiftRule;
  /** Shift rotations overlapping the range, per employee id, latest start first. */
  rotations?: Map<string, RotationRow[]>;
  /** Day-wise Shift Roster days in the range, per employee id, then day key. */
  roster?: Map<string, Map<string, RosterRow>>;
}

/** One employee's holidays: everyone's plus their calendar's (or the default calendar's). */
export function holidaysFor(cal: HrCalendar, holidayCalendarId?: unknown): Map<string, string> {
  const id = holidayCalendarId ? String(holidayCalendarId) : cal.defaultCalendarId ?? null;
  const own = id ? cal.calendarHolidays?.get(id) : undefined;
  if (!own || own.size === 0) return cal.holidays;
  return new Map([...cal.holidays, ...own]);
}

export async function loadCalendar(businessId: Types.ObjectId, from: Date, to: Date): Promise<HrCalendar> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = any;
  const [holidayRows, shiftRows, calendars, rotationRows, rosterRows] = await Promise.all([
    Holiday.find({ businessId, deletedAt: null, status: "ACTIVE", holidayType: { $ne: "OPTIONAL" }, date: { $gte: from, $lte: to } }).lean<Row[]>(),
    Shift.find({ businessId, deletedAt: null }).lean<Row[]>(),
    HolidayCalendar.find({ businessId, deletedAt: null, status: "ACTIVE" }, { isDefault: 1 }).lean<Row[]>(),
    ShiftRotation.find({ businessId, deletedAt: null, status: "ACTIVE", fromDate: { $lte: to }, $or: [{ toDate: null }, { toDate: { $gte: from } }] })
      .sort({ fromDate: -1, createdAt: -1 })
      .lean<Row[]>(),
    ShiftRosterDay.find({ businessId, date: { $gte: from, $lte: to } }, { employeeId: 1, date: 1, shiftId: 1, weeklyOff: 1, workLocation: 1 }).lean<Row[]>(),
  ]);
  // Holidays of a deleted or inactive calendar apply to no one.
  const liveCalendars = new Set(calendars.map((c) => String(c._id)));
  const holidays = new Map<string, string>();
  const calendarHolidays = new Map<string, Map<string, string>>();
  for (const h of holidayRows) {
    if (!h.calendarId) {
      holidays.set(dayKey(toDay(h.date)), h.name);
      continue;
    }
    const id = String(h.calendarId);
    if (!liveCalendars.has(id)) continue;
    if (!calendarHolidays.has(id)) calendarHolidays.set(id, new Map());
    calendarHolidays.get(id)!.set(dayKey(toDay(h.date)), h.name);
  }
  const defaultCalendar = calendars.find((c) => c.isDefault);
  const shifts = new Map<string, ShiftRule>();
  for (const s of shiftRows) {
    shifts.set(String(s._id), {
      id: String(s._id),
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
      graceMinutes: s.graceMinutes ?? 0,
      ...shiftHours(s.startTime, s.endTime, { fullDayHours: s.fullDayHours ?? 8, halfDayHours: s.halfDayHours ?? 4 }),
      weeklyOffs: [s.weeklyOff1, s.weeklyOff2].filter(Boolean),
    });
  }
  const def = shiftRows.find((s) => s.isDefault && s.status === "ACTIVE") ?? shiftRows.find((s) => s.status === "ACTIVE");
  const rotations = new Map<string, RotationRow[]>();
  for (const r of rotationRows) {
    const key = String(r.employeeId);
    if (!rotations.has(key)) rotations.set(key, []);
    rotations.get(key)!.push({
      from: toDay(r.fromDate),
      to: r.toDate ? toDay(r.toDate) : null,
      everyDays: Math.max(1, Math.floor(Number(r.rotateEveryDays) || 1)),
      shiftIds: ROTATION_SHIFT_FIELDS.map((f) => r[f]).filter(Boolean).map(String),
    });
  }
  const roster = new Map<string, Map<string, RosterRow>>();
  for (const r of rosterRows) {
    const key = String(r.employeeId);
    if (!roster.has(key)) roster.set(key, new Map());
    roster.get(key)!.set(dayKey(toDay(r.date)), { shiftId: r.shiftId ? String(r.shiftId) : null, weeklyOff: Boolean(r.weeklyOff), workLocation: r.workLocation ?? "" });
  }
  return {
    holidays,
    calendarHolidays,
    defaultCalendarId: defaultCalendar ? String(defaultCalendar._id) : null,
    shifts,
    defaultShift: (def && shifts.get(String(def._id))) || FALLBACK_SHIFT,
    rotations,
    roster,
  };
}

/**
 * The day rules for one employee: their shift (or the default shift) and,
 * when their holiday calendar is given, that calendar's holidays. With the
 * employee's id their shift rotations come too, so `ruleOn()` / `dayKind()`
 * use the rotated shift on the days a rotation covers.
 */
export function shiftFor(cal: HrCalendar, shiftId: unknown, holidayCalendarId?: unknown, employeeId?: unknown): ShiftRule {
  const own = shiftId ? cal.shifts.get(String(shiftId)) : undefined;
  const rule: ShiftRule = { ...(own ?? cal.defaultShift), holidays: holidaysFor(cal, holidayCalendarId) };
  const rows = employeeId ? cal.rotations?.get(String(employeeId)) : undefined;
  if (rows?.length) {
    const spans = rows
      .map((r) => ({ from: r.from, to: r.to, everyDays: r.everyDays, shifts: r.shiftIds.map((id) => cal.shifts.get(id)).filter((x): x is ShiftRule => Boolean(x)) }))
      // A rotation whose shifts were all deleted no longer applies.
      .filter((r) => r.shifts.length > 0);
    if (spans.length > 0) rule.rotations = spans;
  }
  const days = employeeId ? cal.roster?.get(String(employeeId)) : undefined;
  if (days?.size) {
    const roster = new Map<string, RosterEntry>();
    for (const [day, r] of days) {
      // A roster day whose shift was deleted falls back to the usual shift.
      const shift = r.shiftId ? cal.shifts.get(r.shiftId) : undefined;
      if (shift || r.weeklyOff) roster.set(day, { shift, weeklyOff: r.weeklyOff });
    }
    if (roster.size > 0) rule.roster = roster;
  }
  return rule;
}

/** Which of a rotation's shifts is worked on a day: the cycle counted from its start date. */
export function rotationIndex(from: Date, everyDays: number, count: number, d: Date): number {
  const days = Math.round((toDay(d).getTime() - toDay(from).getTime()) / DAY_MS);
  const period = Math.floor(days / Math.max(1, everyDays));
  return ((period % count) + count) % count;
}

/**
 * The shift an employee works on one day: the Day-wise Shift Roster's entry
 * for it, else the rotation covering it (the one starting latest), else their
 * own shift. Keeps the employee's holidays. A roster day marked weekly off
 * adds that weekday to the rule's weekly offs; a roster shift on its usual
 * weekly off removes it, so `dayKind()` follows the roster.
 */
export function ruleOn(rule: ShiftRule, d: Date): ShiftRule {
  if (!rule.rotations && !rule.roster) return rule;
  const day = toDay(d);
  let base: ShiftRule = rule;
  const span = rule.rotations?.find((s) => s.from <= day && (!s.to || day <= s.to));
  if (span) base = { ...span.shifts[rotationIndex(span.from, span.everyDays, span.shifts.length, day)], holidays: rule.holidays };
  const entry = rule.roster?.get(dayKey(day));
  if (!entry) return base === rule ? rule : base;
  const weekday = weekdayName(day);
  const worked = entry.shift ?? base;
  const others = worked.weeklyOffs.filter((w) => w !== weekday);
  return { ...worked, holidays: rule.holidays, rotations: undefined, roster: undefined, weeklyOffs: entry.weeklyOff ? [...others, weekday] : entry.shift ? others : worked.weeklyOffs };
}

export type DayKind = "WORKING" | "WEEKLY_OFF" | "HOLIDAY";

export function dayKind(cal: HrCalendar, shift: ShiftRule, d: Date): DayKind {
  if ((shift.holidays ?? cal.holidays).has(dayKey(d))) return "HOLIDAY";
  if (ruleOn(shift, d).weeklyOffs.includes(weekdayName(d))) return "WEEKLY_OFF";
  return "WORKING";
}

/** Monday of the week a day falls in, as a day key: weeks run Monday to Sunday. */
function weekOf(d: Date): string {
  return dayKey(addDays(d, -((d.getUTCDay() + 6) % 7)));
}

/**
 * Weekly offs moved by the attendance itself. A day recorded as a weekly off (WO / W in a sheet) that
 * the employee's calendar has as a working day takes the place of a calendar weekly off in the same
 * week (Monday to Sunday), which then counts as a working day. Returns the day keys of those calendar
 * weekly offs. Where a week has more calendar weekly offs than moved ones, a day with something
 * recorded on it (worked or absent) is taken first, then the earliest.
 */
export function movedWeeklyOffs(cal: HrCalendar, shift: ShiftRule, days: Date[], records: Map<string, { status: string }>): Set<string> {
  const weeks = new Map<string, { moved: number; offs: { key: string; marked: boolean }[] }>();
  for (const d of days) {
    const key = dayKey(d);
    const rec = records.get(key);
    const kind = dayKind(cal, shift, d);
    const w = weeks.get(weekOf(d)) ?? { moved: 0, offs: [] };
    weeks.set(weekOf(d), w);
    if (rec?.status === "WEEKLY_OFF" && kind === "WORKING") w.moved += 1;
    else if (kind === "WEEKLY_OFF" && rec?.status !== "WEEKLY_OFF") w.offs.push({ key, marked: Boolean(rec) });
  }
  const out = new Set<string>();
  for (const w of weeks.values()) {
    if (w.moved === 0) continue;
    const order = [...w.offs.filter((o) => o.marked), ...w.offs.filter((o) => !o.marked)];
    for (const o of order.slice(0, w.moved)) out.add(o.key);
  }
  return out;
}

/** Working days between two dates for a shift — what a leave application consumes. */
export function workingDays(cal: HrCalendar, shift: ShiftRule, from: Date, to: Date): Date[] {
  return eachDay(from, to).filter((d) => dayKind(cal, shift, d) === "WORKING");
}

/**
 * Employees on the rolls at any point in [from, to]: joined by the end of the
 * range, not exited before its start, and not soft-deleted.
 */
export function employedDuringFilter(businessId: Types.ObjectId, from: Date, to: Date) {
  return {
    businessId,
    deletedAt: null,
    dateOfJoining: { $lte: to },
    $or: [
      { dateOfExit: null, employmentStatus: { $in: WORKING_STATUSES } },
      { dateOfExit: { $gte: from } },
    ],
  };
}

export async function employeesDuring(businessId: Types.ObjectId, from: Date, to: Date) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return Employee.find(employedDuringFilter(businessId, from, to)).sort({ employeeCode: 1 }).lean<any[]>();
}
