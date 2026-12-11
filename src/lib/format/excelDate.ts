/**
 * Dates in every spreadsheet the app writes (exports, reports, import templates) read DD-MM-YYYY.
 * Excel cells holding a real date get these number formats (custom formats are shown as written,
 * whatever the PC's regional setting); CSV files and text cells get the same text.
 * Pure: safe on the client and the server.
 */

export const EXCEL_DATE_FORMAT = "dd-mm-yyyy";
export const EXCEL_DATETIME_FORMAT = "dd-mm-yyyy hh:mm";

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** A yyyy-mm-dd inside running text, not part of a longer number or code (INV-2026-2027-000001). */
const ISO_DAY_IN_TEXT = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g;

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-11" → "11-12-2026"; anything else unchanged. */
export function dmy(isoDay: string): string {
  const hit = ISO_DAY.exec(isoDay.trim());
  return hit ? `${hit[3]}-${hit[2]}-${hit[1]}` : isoDay;
}

/** Every yyyy-mm-dd in a line of text (a filter note, a summary) as dd-mm-yyyy. */
export function dmyInText(text: string): string {
  return text.replace(ISO_DAY_IN_TEXT, (_m, y, mo, d) => `${d}-${mo}-${y}`);
}

/** True when the date has no time of day (UTC midnight, how calendar days are stored). */
export function isWholeDay(d: Date): boolean {
  return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
}

/** A Date as "dd-mm-yyyy", or "dd-mm-yyyy hh:mm" when `withTime` (UTC, as Excel shows it). */
export function formatDmy(d: Date, withTime = false): string {
  const day = `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
  return withTime ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
}

/**
 * A value that is a date though its column isn't typed as one: a Date, a "yyyy-mm-dd" day or an
 * ISO timestamp string. Null for anything else.
 */
export function asDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (ISO_DAY.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (ISO_DATETIME.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}
