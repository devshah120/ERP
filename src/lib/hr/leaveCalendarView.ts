/** What the leave calendar's API and screens share. Kept free of server imports. */

/** Where employees without a department are listed. */
export const NO_DEPARTMENT = "Unassigned";

/** One employee's leave on one day. */
export interface LeaveDay {
  /** Leave type code and name, e.g. "CL", "Casual Leave". */
  code: string;
  name: string;
  half: boolean;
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

/** A day as the report's cell: "CL", "CL ½", "CL ?" (pending). */
export const leaveCellText = (l: LeaveDay) => `${l.code}${l.half ? " ½" : ""}${l.pending ? " ?" : ""}`;

/** The same in words, for tooltips and lists. */
export const leaveWords = (l: LeaveDay) => `${l.name}${l.half ? ", half day" : ""}${l.pending ? ", waiting for approval" : ""}`;
