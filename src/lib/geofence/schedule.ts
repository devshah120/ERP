/**
 * Working hours of a geofence ("Mon–Fri 09:00–18:00"), read in the
 * workspace's time zone. Pure. A window whose end is before its start runs
 * overnight (22:00–06:00 belongs to the day it starts on).
 */

export interface GeofenceSchedule {
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  start: string;
  end: string;
}

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday (0–6) and minutes since midnight of `at` in `timeZone`. */
export function localClock(at: Date, timeZone: string): { weekday: number; minutes: number; dayKey: string } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: WEEKDAY[get("weekday")] ?? 0,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
    dayKey: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Whether `at` falls inside the schedule. No schedule = always. */
export function withinSchedule(schedule: GeofenceSchedule | null | undefined, at: Date, timeZone: string): boolean {
  if (!schedule || !schedule.days?.length) return true;
  const { weekday, minutes } = localClock(at, timeZone);
  const s = toMinutes(schedule.start);
  const e = toMinutes(schedule.end);
  if (s === e) return schedule.days.includes(weekday);
  if (s < e) return schedule.days.includes(weekday) && minutes >= s && minutes < e;
  // Overnight: the evening part belongs to today, the early-morning part to yesterday.
  if (minutes >= s) return schedule.days.includes(weekday);
  return minutes < e && schedule.days.includes((weekday + 6) % 7);
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Mon–Fri · 09:00–18:00", "Always". */
export function scheduleLabel(schedule: GeofenceSchedule | null | undefined): string {
  if (!schedule || !schedule.days?.length) return "Always";
  const days = [...schedule.days].sort((a, b) => a - b);
  const run = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  const dayText = days.length === 7 ? "Every day" : run ? `${DAY_SHORT[days[0]]}–${DAY_SHORT[days[days.length - 1]]}` : days.map((d) => DAY_SHORT[d]).join(", ");
  return `${dayText} · ${schedule.start}–${schedule.end}`;
}
