/** What the leave calendar's API and screens share. Kept free of server imports. */

/** Where employees without a department are listed. */
export const NO_DEPARTMENT = "Unassigned";

/** One employee's leave on one day. */
export interface LeaveDay {
  /** Leave type code and name, e.g. "CL", "Casual Leave". */
  code: string;
  name: string;
  half: boolean;
  /** On a half day, the half taken off ("" when not known). */
  halfOff?: "FIRST" | "SECOND" | "";
  /** Asked for, not approved yet. */
  pending: boolean;
  leaveNumber: string;
}

export interface LeaveCalendarMonth {
  year: number;
  month: number;
  days: { date: string; holiday: string | null; weeklyOff: boolean }[];
  /** Every department with someone on the rolls this month. */
  departments: string[];
  /** Only people with leave in the month; `leave` is keyed by date. */
  people: { employeeId: string; name: string; department: string; leave: Record<string, LeaveDay> }[];
}

/** "2026-12-05" → "d5", the report's column for that day. */
export const dayColumn = (date: string) => `d${Number(date.slice(8))}`;

const halfMark = (l: LeaveDay) => (!l.half ? "" : l.halfOff === "FIRST" ? " ½₁" : l.halfOff === "SECOND" ? " ½₂" : " ½");

/** A day as the report's cell: "CL", "CL ½" (½₁ / ½₂: 1st / 2nd half off), "CL ?" (pending). */
export const leaveCellText = (l: LeaveDay) => `${l.code}${halfMark(l)}${l.pending ? " ?" : ""}`;

/** The same in words, for tooltips and lists. */
export const leaveWords = (l: LeaveDay) =>
  `${l.name}${!l.half ? "" : l.halfOff === "FIRST" ? ", 1st half off" : l.halfOff === "SECOND" ? ", 2nd half off" : ", half day"}${l.pending ? ", waiting for approval" : ""}`;
