/*
 * A span of payroll months, for the salary reports. Salary is run by the month,
 * so a range is from one month to another (both included), never part of a
 * month. Pure, so the screen and the server read it the same way.
 */

export interface YearMonth {
  year: number;
  month: number;
}

export interface MonthRange {
  from: YearMonth;
  to: YearMonth;
}

/** Longest span a report loads at once. */
export const MAX_RANGE_MONTHS = 24;

const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const monthNumber = (m: YearMonth): number => m.year * 12 + (m.month - 1);
const fromNumber = (n: number): YearMonth => ({ year: Math.floor(n / 12), month: (n % 12) + 1 });
export const addMonths = (m: YearMonth, by: number): YearMonth => fromNumber(monthNumber(m) + by);
export const monthName = (m: YearMonth): string => `${NAMES[m.month - 1]} ${m.year}`;
export const monthParam = (m: YearMonth): string => `${m.year}-${String(m.month).padStart(2, "0")}`;

/** "2026-11" → { year: 2026, month: 11 }; null for anything else. */
export function parseMonthParam(v: string | null | undefined): YearMonth | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(v ?? ""));
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

export const isSingleMonth = (r: MonthRange): boolean => monthNumber(r.from) === monthNumber(r.to);

export const rangeLabel = (r: MonthRange): string => (isSingleMonth(r) ? monthName(r.from) : `${monthName(r.from)} to ${monthName(r.to)}`);

/** Every month of the range, oldest first. */
export function monthsIn(r: MonthRange): YearMonth[] {
  const first = monthNumber(r.from);
  return Array.from({ length: Math.max(0, monthNumber(r.to) - first + 1) }, (_, i) => fromNumber(first + i));
}

/** The April-to-March year a month falls in. */
function financialYear(m: YearMonth): MonthRange {
  const start = m.month >= 4 ? m.year : m.year - 1;
  return { from: { year: start, month: 4 }, to: { year: start + 1, month: 3 } };
}

export const RANGE_PRESETS = [
  { key: "this-month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "last-3", label: "Last 3 months" },
  { key: "this-fy", label: "This financial year" },
  { key: "last-fy", label: "Last financial year" },
  { key: "this-year", label: "This calendar year" },
  { key: "custom", label: "Custom range" },
] as const;

export type RangePreset = (typeof RANGE_PRESETS)[number]["key"];

/** The months a preset means when "now" is this month; null for a custom range (the user picks). */
export function presetRange(preset: RangePreset, now: YearMonth): MonthRange | null {
  const one = (m: YearMonth) => ({ from: m, to: m });
  if (preset === "this-month") return one(now);
  if (preset === "last-month") return one(addMonths(now, -1));
  if (preset === "last-3") return { from: addMonths(now, -2), to: now };
  if (preset === "this-fy") return financialYear(now);
  if (preset === "last-fy") return financialYear(addMonths(financialYear(now).from, -1));
  if (preset === "this-year") return { from: { year: now.year, month: 1 }, to: { year: now.year, month: 12 } };
  return null;
}
