import ExcelJS from "exceljs";
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { parseDay, type ParsedGrid, type ParsedSheet } from "@/lib/import/service";
import { dmy } from "@/lib/format/excelDate";
import type { ImportPreviewResult, ImportPreviewRow, ImportRowError } from "@/lib/import/types";
import { Attendance, LeaveApplication, LeaveType } from "@/models/hr";
import { dayKey, dayKind, eachDay, employeesDuring, loadCalendar, monthRange, ruleOn, shiftFor, toDay, todayIn } from "./calendar";
import { assertPayrollOpen, computeTimes, halfFromTimes, saveDailySheet, saveEmployeeMonth, statusFromHours } from "./attendance";
import { attendancePolicy, dayStatusFromHours, leaveSandwich, roundingOf, type AttendancePolicy } from "./attendancePolicy";
import { sandwichedLeaveDays } from "./sandwich";
import { isHeld } from "@/lib/approvals/catalog";
import { businessTimeZone, type AnyDoc } from "./common";
import { approvesEnteredLeave, balancesFor, fileEnteredLeave, type LeaveBalance } from "./leave";

/*
 * Attendance import, the same flow as the Employee import (download an Excel or CSV template, fill it,
 * upload, preview, commit). Each line is one employee on one day, with the columns the attendance screens
 * show: Status, In, Out, Worked, Late and Note. Two entry points:
 *
 *  - "daily":   opened from Daily attendance; the file is for the one date that screen shows, one row per
 *               employee (saved like the daily sheet, under the daily approval scheme).
 *  - "monthly": opened from Monthly attendance; the file is for the month chosen and is a month grid:
 *               one row per employee (EmpCode, EmployeeName, AttMonth, AttYear, Day1 … Day31, each day
 *               cell a status such as P, A or W), the layout many punch machines and older payroll
 *               software export. Saved like the monthly sheet, one employee's month at a time. A day
 *               already saved keeps its In / Out and note, since the grid carries only a status.
 *
 * Both are read by readAttendanceGrid(), which also takes the older layouts, so files made from an earlier
 * template still import: flat (one row per employee per day with an Employee Code and a Date column) and
 * vertical (one block per employee: "Employee Code | E001 | Employee Name | …", a heading line, then the
 * days down the sheet).
 * Dates are written DD-MM-YYYY; yyyy-mm-dd and dd/mm/yyyy are read too.
 *
 * A day with no Status and no In / Out is left as it is, or marked Absent when Attendance Settings say
 * "Blank status in an uploaded sheet counts as Absent". W / WO on a working day moves that week's weekly
 * off to it (see movedWeeklyOffs in calendar.ts).
 *
 * The preview runs the same save as a dry run, so payroll locks, the half-day setting, backdating limits,
 * joining / exit dates and approved leave behave exactly as on the screens. A day that hasn't happened yet
 * can't be imported, and a month can be imported only once it has finished. Worked and Late are always calculated from In / Out and the shift, never typed in.
 */

export type AttendanceImportKind = "daily" | "monthly";
export const ATTENDANCE_IMPORT_KINDS: AttendanceImportKind[] = ["daily", "monthly"];

/** The permission each layout needs: the screen it is opened from. */
export const IMPORT_PERMISSION: Record<AttendanceImportKind, string> = {
  daily: "hr-attendance.edit",
  monthly: "hr-attendance-monthly.edit",
};

const MAX_ROWS = 20000;

interface Column {
  header: string;
  required: boolean;
  calculated?: boolean;
  hint: string;
}

const COLUMNS: Column[] = [
  { header: "Employee Code", required: true, hint: "Code of an employee on the rolls that day. Leave as it is." },
  { header: "Employee Name", required: false, hint: "For your reference only — ignored on import." },
  { header: "Date", required: true, hint: "DD-MM-YYYY. Can't be after today." },
  { header: "Status", required: false, hint: "P present · A absent · HD half day (HD1 present in the 1st half, HD2 in the 2nd) · OD on duty · WO weekly off · HO holiday · L loss of pay (or a paid leave type's code, e.g. CL). Blank = worked out from In and Out against the employee's shift." },
  { header: "In", required: false, hint: "Check-in, HH:mm 24-hour (09:30). Needed unless a Status is given." },
  { header: "Out", required: false, hint: "Check-out, HH:mm 24-hour (18:30). Needed unless a Status is given. Earlier than In = night shift." },
  { header: "Worked", required: false, calculated: true, hint: "Calculated from In and Out — shown for reference, ignored on import." },
  { header: "Late", required: false, calculated: true, hint: "Calculated from In, the shift start and its grace time — ignored on import." },
  { header: "Note", required: false, hint: "Up to 300 characters." },
];

/** The columns of a day line inside an employee's block (monthly, vertical). */
const BLOCK_COLUMNS: Column[] = [
  { header: "Date", required: true, hint: "DD-MM-YYYY, a day of the month chosen. Can't be after today." },
  { header: "Day", required: false, calculated: true, hint: "Weekday, for your reference only — ignored on import." },
  ...COLUMNS.filter((c) => !["Employee Code", "Employee Name", "Date"].includes(c.header)),
];

/** The monthly template: a month grid, one row per employee and a column per day (Day1 … Day31). */
const GRID_DAYS = 31;
const GRID_COLUMNS: Column[] = [
  { header: "EmpCode", required: true, hint: "Code of an employee on the rolls in the month. Leave as it is." },
  { header: "EmployeeName", required: false, hint: "For your reference only — ignored on import." },
  { header: "AttMonth", required: true, hint: "Month number, 1–12. Leave as it is." },
  { header: "AttYear", required: true, hint: "Year, e.g. 2026. Leave as it is." },
  ...Array.from({ length: GRID_DAYS }, (_, i): Column => ({
    header: `Day${i + 1}`,
    required: false,
    hint: i === 0 ? "Day1 … Day31: P present · A absent · HD half day (HD1 present in the 1st half, HD2 in the 2nd) · OD on duty · W weekly off · HO holiday · L loss of pay (or a paid leave type's code, e.g. CL). Grey cells are not days of the month or of the employee's time on the rolls." : "",
  })),
];

const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const norm = (v: string | undefined) => (v ?? "").trim().toLowerCase();
/** Header text without spaces, dots, underscores or dashes: "Emp. Code" → "empcode". */
const squash = (v: string | undefined) => norm(v).replace(/[\s._-]+/g, "");
/** Marks a line made from a month grid's day cell (see readAttendanceGrid); never a real column. */
export const GRID_LINE = "__gridDay";
const CODE_HEADERS = new Set(["empcode", "employeecode", "empno", "employeeno", "code", "ecode", "empid", "employeeid"]);
/** A month grid's day column: "Day1", "Day 1", "D1" or just "1". */
const dayHeader = (v: string | undefined): number | null => {
  const m = /^(?:day|d)?(\d{1,2})$/.exec(squash(v));
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= 31 ? n : null;
};
/** The header row of a month grid: an employee code column and at least 7 day columns. */
const isGridHeader = (cells: string[]) => cells.some((c) => CODE_HEADERS.has(squash(c))) && cells.filter((c) => dayHeader(c) !== null).length >= 7;
/** A punch grid's day column: "Day1 In", "Day 1 Out", "D1 In" or "1 In". */
const punchHeader = (v: string | undefined): { day: number; side: "in" | "out" } | null => {
  const m = /^(?:day|d)?(\d{1,2})(in|out)$/.exec(squash(v));
  const n = m ? Number(m[1]) : 0;
  return m && n >= 1 && n <= 31 ? { day: n, side: m[2] as "in" | "out" } : null;
};
/** The header row of a punch grid: an employee code column and In / Out columns for at least 7 days. */
const isPunchGridHeader = (cells: string[]) => cells.some((c) => CODE_HEADERS.has(squash(c))) && cells.filter((c) => punchHeader(c) !== null).length >= 14;
/** "Employee Code | E001 | …" opens an employee's block; a flat file's header row also names a Date column. */
const opensBlock = (cells: string[]) => norm(cells[0]) === "employee code" && !cells.some((c) => norm(c) === "date");
const isBlockHeading = (cells: string[]) => cells.some((c) => norm(c) === "date") && cells.some((c) => ["status", "in", "check in"].includes(norm(c)));

/**
 * The uploaded file as rows of named cells, whichever layout it is in:
 *  - vertical (the monthly template): every line under an "Employee Code" line belongs to that employee,
 *    named by the block's heading line (Date, Day, Status, In, Out, …); title lines above the first block
 *    and the blank lines between blocks are skipped. Each day keeps its own line number for messages.
 *  - flat (the daily template and older monthly files): the first line is the header row.
 */
export function readAttendanceGrid(grid: ParsedGrid, month?: { year: number; month: number }): ParsedSheet {
  const punchHead = grid.rows.slice(0, 10).find((r) => isPunchGridHeader(r.cells));
  if (punchHead) return readPunchGrid(grid, punchHead, month);
  const gridHead = grid.rows.slice(0, 10).find((r) => isGridHeader(r.cells));
  if (gridHead) return readMonthGrid(grid, gridHead, month);
  if (!grid.rows.some((r) => opensBlock(r.cells))) {
    const [head, ...rest] = grid.rows;
    if (!head) return { headers: [], rows: [] };
    const headers = head.cells.map((c) => (c ?? "").trim());
    return {
      headers: headers.filter(Boolean),
      rows: rest.map((r) => {
        const cells: Record<string, string> = {};
        headers.forEach((h, i) => {
          if (h) cells[h] = (r.cells[i] ?? "").trim();
        });
        return { rowNumber: r.rowNumber, cells };
      }),
    };
  }
  const rows: ParsedSheet["rows"] = [];
  let code: string | null = null;
  let columns = BLOCK_COLUMNS.map((c) => c.header);
  const seen = new Set<string>(["Employee Code"]);
  for (const r of grid.rows) {
    if (opensBlock(r.cells)) {
      code = (r.cells[1] ?? "").trim();
      continue;
    }
    if (code === null) continue; // the title lines above the first employee
    if (isBlockHeading(r.cells)) {
      columns = r.cells.map((c) => (c ?? "").trim());
      continue;
    }
    const cells: Record<string, string> = { "Employee Code": code };
    columns.forEach((h, i) => {
      if (!h) return;
      cells[h] = (r.cells[i] ?? "").trim();
      seen.add(h);
    });
    rows.push({ rowNumber: r.rowNumber, cells });
  }
  return { headers: [...seen], rows };
}

/**
 * A month grid (EmpCode | EmployeeName | AttMonth | AttYear | Day1 … Day31) as one line per employee per
 * day, with the Date built from AttMonth / AttYear (else the month being imported). Days past the end of
 * the month are dropped. A row whose month can't be read gives one line with no Date, so the problem is
 * reported once instead of for every day.
 */
function readMonthGrid(grid: ParsedGrid, head: ParsedGrid["rows"][number], fallback?: { year: number; month: number }): ParsedSheet {
  const dayCols = head.cells.map((c, i) => ({ day: dayHeader(c), i })).filter((c): c is { day: number; i: number } => c.day !== null);
  const rows = readGridRows(grid, head, fallback, dayCols.map((c) => c.day), (cell, day) => ({ Status: cell(dayCols.find((c) => c.day === day)!.i) }));
  return { headers: ["Employee Code", "Date", "Status"], rows };
}

/**
 * A punch grid (EmpCode | EmployeeName | AttMonth | AttYear | Day1 In | Day1 Out | … | Day31 Out) as one line
 * per employee per day. The In cell holds the check-in time, or a status / leave code for the day (WO, HO, A,
 * HD1, CL…) with Out left blank: letters (and one digit, as in HD1) are a code, anything else a time.
 */
function readPunchGrid(grid: ParsedGrid, head: ParsedGrid["rows"][number], fallback?: { year: number; month: number }): ParsedSheet {
  const cols = new Map<number, { in: number; out: number }>();
  head.cells.forEach((c, i) => {
    const p = punchHeader(c);
    if (!p) return;
    const at = cols.get(p.day) ?? { in: -1, out: -1 };
    at[p.side] = i;
    cols.set(p.day, at);
  });
  const rows = readGridRows(grid, head, fallback, [...cols.keys()], (cell, day) => {
    const at = cols.get(day)!;
    const first = cell(at.in);
    const isCode = /^[a-z]+\d?$/i.test(first);
    return { Status: isCode ? first : "", In: isCode ? "" : first, Out: cell(at.out) };
  });
  return { headers: ["Employee Code", "Date", "Status", "In", "Out"], rows };
}

/**
 * The rows of a month-wide grid: one line per employee per day, with the Date built from AttMonth / AttYear
 * (else the month being imported) and the day's cells from `dayCells`. Days past the end of the month are
 * dropped; a row whose month can't be read gives one line with no Date, so the problem is reported once.
 */
function readGridRows(
  grid: ParsedGrid,
  head: ParsedGrid["rows"][number],
  fallback: { year: number; month: number } | undefined,
  days: number[],
  dayCells: (cell: (i: number) => string, day: number) => Record<string, string>
): ParsedSheet["rows"] {
  const at = (names: string[]) => head.cells.findIndex((c) => names.includes(squash(c)));
  const codeCol = head.cells.findIndex((c) => CODE_HEADERS.has(squash(c)));
  const monthCol = at(["attmonth", "month", "mm"]);
  const yearCol = at(["attyear", "year", "yyyy"]);
  const pad = (n: number) => String(n).padStart(2, "0");
  const rows: ParsedSheet["rows"] = [];
  for (const r of grid.rows.filter((x) => x.rowNumber > head.rowNumber)) {
    const cell = (i: number) => (i >= 0 ? (r.cells[i] ?? "").trim() : "");
    const code = cell(codeCol);
    const perDay = days.map((day) => ({ day, cells: dayCells(cell, day) }));
    if (!code && perDay.every((d) => Object.values(d.cells).every((v) => !v))) continue; // a blank line
    const m = Number(cell(monthCol) || fallback?.month);
    const y = Number(cell(yearCol) || fallback?.year);
    if (!(m >= 1 && m <= 12 && y >= 2000 && y <= 2100)) {
      rows.push({ rowNumber: r.rowNumber, cells: { "Employee Code": code, Date: "", Status: "", [GRID_LINE]: "1" } });
      continue;
    }
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (const d of perDay) {
      if (d.day > last) continue;
      rows.push({ rowNumber: r.rowNumber, cells: { "Employee Code": code, Date: `${pad(d.day)}-${pad(m)}-${y}`, ...d.cells, [GRID_LINE]: "1" } });
    }
  }
  return rows;
}

const STATUS_WORDS: Record<string, string> = {
  P: "PRESENT", PRESENT: "PRESENT",
  A: "ABSENT", ABSENT: "ABSENT",
  HD: "HALF_DAY", HALF: "HALF_DAY", HALFDAY: "HALF_DAY", HD1: "HALF_DAY", HD2: "HALF_DAY",
  OD: "ON_DUTY", ONDUTY: "ON_DUTY", FIELD: "ON_DUTY",
  W: "WEEKLY_OFF", WO: "WEEKLY_OFF", WEEKLYOFF: "WEEKLY_OFF", OFF: "WEEKLY_OFF",
  HO: "HOLIDAY", H: "HOLIDAY", HOLIDAY: "HOLIDAY",
};
const CODE_OF: Record<string, string> = { PRESENT: "P", ABSENT: "A", HALF_DAY: "HD", ON_DUTY: "OD", WEEKLY_OFF: "WO", HOLIDAY: "HO", LEAVE: "L" };
const WORKING = new Set(["PRESENT", "HALF_DAY", "ON_DUTY"]);

/** The half worked written in a status cell: HD1 = present in the 1st half, HD2 = the 2nd; "" otherwise. */
function halfAsked(cell: string): "FIRST" | "SECOND" | "" {
  const s = cell.trim().toUpperCase().replace(/[\s_.-]+/g, "");
  return s === "HD1" ? "FIRST" : s === "HD2" ? "SECOND" : "";
}

/** A status as its file code; a half day with its half known is HD1 / HD2. */
function codeOf(status: string, presentHalf?: string): string {
  if (status === "HALF_DAY" && presentHalf === "FIRST") return "HD1";
  if (status === "HALF_DAY" && presentHalf === "SECOND") return "HD2";
  return CODE_OF[status] ?? status;
}

/**
 * Leave written in a status cell: "L" / "Leave" (unpaid leave, LOP), or a leave type's
 * code (CL, PL, LOP…) when it isn't also a status. undefined = not leave; null = L without a type.
 */
function leaveAsked(cell: string, typeCodes: Set<string>): string | null | undefined {
  const s = cell.trim().toUpperCase();
  if (!s) return undefined;
  if (s === "L" || s === "LEAVE") return typeCodes.has(s) ? s : null;
  if (/^(PL|CL|SL|EL)$/.test(s) || (typeCodes.has(s) && readStatus(s) === null)) return s;
  return undefined;
}

/** A status from a cell: undefined for blank, null when not recognised. */
export function readStatus(raw: string): string | null | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  return STATUS_WORDS[s.toUpperCase().replace(/[\s_.-]+/g, "")] ?? null;
}

/**
 * A clock time as "HH:mm". Takes 9:30, 09:30, 09:30:00, 9.30, "9:30 PM", and the fraction of a day
 * Excel stores a time as (0.3958…). "" for blank, null when it is not a time.
 */
export function parseClock(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  if (/^0?\.\d+$|^0$|^1$/.test(s) || /^\d\.\d{4,}$/.test(s)) {
    const minutes = Math.round((Number(s) % 1) * 24 * 60);
    return minutes >= 0 && minutes < 1440 ? `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}` : null;
  }
  const hit = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([ap]m)?$/i.exec(s);
  if (!hit) return null;
  let h = Number(hit[1]);
  const m = Number(hit[2]);
  if (hit[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (hit[3].toLowerCase() === "pm" ? 12 : 0);
  }
  return h <= 23 && m <= 59 ? `${pad(h)}:${pad(m)}` : null;
}

/** "9h 10m" / "20m", blank for none. */
function span(minutes: number): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** Case-insensitive access to a cell by header, trying each name given (In / Check In). */
function cellReader(cells: Record<string, string>) {
  const lower = new Map(Object.entries(cells).map(([k, v]) => [k.trim().toLowerCase(), v ?? ""]));
  return (...names: string[]) => {
    for (const n of names) {
      const v = lower.get(n.toLowerCase());
      if (v !== undefined) return v.trim();
    }
    return "";
  };
}

/** On the rolls that day: joined by it and not exited before it. */
function employedOn(e: AnyDoc, date: string): boolean {
  return date >= dayKey(toDay(e.dateOfJoining)) && (!e.dateOfExit || date <= dayKey(toDay(e.dateOfExit)));
}

export interface ImportTarget {
  kind: AttendanceImportKind;
  year: number;
  month: number;
  /** Daily only: the one day the file is for (yyyy-mm-dd). */
  date?: string;
  /** Rows identical to what is already saved are left out (the default); false saves them again. */
  skipDuplicates?: boolean;
  /**
   * Monthly template only: "grid" (default) is the status grid, Day1 … Day31; "punches" is the punch grid,
   * Day1 In / Day1 Out … Day31 Out. Uploads are read whichever layout they are in.
   */
  layout?: "grid" | "punches";
}

/** The monthly punch grid: one row per employee, an In and an Out column per day. */
const PUNCH_GRID_COLUMNS = (): Column[] => [
  ...GRID_COLUMNS.slice(0, 4),
  ...Array.from({ length: GRID_DAYS }, (_, i) => [
    { header: `Day${i + 1} In`, required: false, hint: "Check-in HH:mm (09:30), or a status / leave code for the day (WO, HO, A, HD1, CL…) with Out left blank." },
    { header: `Day${i + 1} Out`, required: false, hint: "Check-out HH:mm (18:30). Earlier than In = night shift." },
  ]).flat(),
];

interface DayEntry {
  date: string;
  status: string;
  checkIn: string;
  checkOut: string;
  /** On a half day, the half worked ("" when not known). */
  presentHalf: string;
  notes: string;
}

/** Leave to file for an employee: one request per run of days of one leave type. */
interface LeaveRun {
  employeeId: string;
  leaveTypeId: string;
  fromDate: string;
  toDate: string;
  approve: boolean;
}

interface Plan {
  result: ImportPreviewResult;
  groups: { employeeId: string; code: string; days: DayEntry[] }[];
  leaves: LeaveRun[];
}

const titleOf = (t: ImportTarget) => (t.kind === "daily" ? `attendance for ${dmy(t.date as string)}` : `attendance for ${String(t.month).padStart(2, "0")}-${t.year}`);

/**
 * What a file may cover: Daily is the one date the screen shows (not a day that hasn't happened); Monthly is a
 * month that has finished — a month still running is entered day by day on Daily attendance.
 */
function assertImportable(t: ImportTarget, today: string) {
  if (t.kind === "daily") {
    if ((t.date as string) > today) throw AppError.badRequest(`${dmy(t.date as string)} hasn't happened yet (today is ${dmy(today)}), so its attendance can't be imported.`, "IMPORT_FUTURE_DAY");
    return;
  }
  const last = dayKey(monthRange(t.year, t.month).end);
  if (last > today) {
    throw AppError.badRequest(
      `${String(t.month).padStart(2, "0")}-${t.year} is not over yet (today is ${dmy(today)}), so its attendance can't be imported as a month. Use Daily attendance → Import for each day up to today, or choose a finished month.`,
      "IMPORT_MONTH_RUNNING"
    );
  }
}

function rangeOf(t: ImportTarget) {
  return t.kind === "daily" ? { start: toDay(t.date as string), end: toDay(t.date as string) } : monthRange(t.year, t.month);
}

async function plan(ctx: AuthContext, t: ImportTarget, sheet: ParsedSheet): Promise<Plan> {
  const { start, end } = rangeOf(t);
  const days = eachDay(start, end).map(dayKey);
  const headersLower = sheet.headers.map((h) => h.trim().toLowerCase());
  const missingHeaders = ["Employee Code", "Date"].filter((h) => !headersLower.includes(h.toLowerCase()));
  if (!headersLower.includes("status") && !(headersLower.includes("in") || headersLower.includes("check in"))) missingHeaders.push("Status or In / Out");

  const rows: ImportPreviewRow[] = [];
  const errors: ImportRowError[] = [];
  const result = (): ImportPreviewResult => ({
    resource: `hr-attendance-${t.kind}`,
    title: titleOf(t),
    totalRows: sheet.rows.length,
    validRows: rows.filter((r) => r.errors.length === 0 && !r.duplicate).length,
    errorRows: rows.filter((r) => r.errors.length > 0).length,
    duplicateRows: rows.filter((r) => r.errors.length === 0 && r.duplicate).length,
    rows,
    errors,
    detectedHeaders: sheet.headers,
    missingHeaders,
  });
  if (missingHeaders.length > 0) return { result: result(), groups: [], leaves: [] };
  if (sheet.rows.length > MAX_ROWS) {
    const tooMany = { row: 1, message: `The file has ${sheet.rows.length} rows; the most one import takes is ${MAX_ROWS}. Split it by month or department.` };
    errors.push(tooMany);
    rows.push({ row: 1, values: {}, errors: [tooMany] });
    return { result: result(), groups: [], leaves: [] };
  }

  const [employees, cal, policy, tz, leaveTypes, openLeave] = await Promise.all([
    employeesDuring(ctx.businessId, start, end),
    loadCalendar(ctx.businessId, start, end),
    attendancePolicy(ctx.businessId),
    businessTimeZone(ctx.businessId),
    LeaveType.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }, { code: 1, name: 1 }).sort({ code: 1 }).lean<AnyDoc[]>(),
    LeaveApplication.find({ businessId: ctx.businessId, status: { $in: ["PENDING", "APPROVED"] }, fromDate: { $lte: end }, toDate: { $gte: start } }, { employeeId: 1, fromDate: 1, toDate: 1, leaveNumber: 1, status: 1 }).lean<AnyDoc[]>(),
  ]);
  const typeByCode = new Map(leaveTypes.map((lt) => [String(lt.code).toUpperCase(), lt]));
  const typeCodes = new Set(typeByCode.keys());
  /** Days written as leave, resolved to a leave type once every line has been read. */
  const asks: { row: ImportPreviewRow; employeeId: string; date: string; code: string | null; was?: AnyDoc }[] = [];
  // What is already saved, to tell a row that changes a day from one that repeats it.
  const savedDays = new Map(
    (await Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end } }, { employeeId: 1, date: 1, status: 1, checkIn: 1, checkOut: 1, presentHalf: 1, notes: 1, leaveApplicationId: 1 }).lean<AnyDoc[]>()).map((r) => [`${r.employeeId}:${dayKey(toDay(r.date))}`, r])
  );
  const rounding = roundingOf(policy);
  const today = dayKey(todayIn(tz));
  assertImportable(t, today);
  const byCode = new Map<string, AnyDoc>(employees.map((e) => [String(e.employeeCode).toUpperCase(), e]));

  const groups = new Map<string, Plan["groups"][number]>();
  const rowsOf = new Map<string, ImportPreviewRow[]>();
  const seen = new Set<string>();
  // Month grid rows already reported for an unknown employee or an unreadable month (once per row, not per day).
  const reported = new Set<number>();

  for (const line of sheet.rows) {
    const get = cellReader(line.cells);
    const code = get("Employee Code").toUpperCase();
    const emp = code ? byCode.get(code) : undefined;
    if (line.cells[GRID_LINE]) {
      // A month grid has a cell for every day: a blank one outside the employee's time on the rolls, or
      // after today, is simply not a day to import; an unknown employee or month is reported once.
      const when = parseDay(get("Date"));
      if (!get("Status") && !get("In") && !get("Out") && emp && when && (!employedOn(emp, when) || when > today)) continue;
      if (!emp || !when) {
        if (reported.has(line.rowNumber)) continue;
        reported.add(line.rowNumber);
        if (!when && code) {
          const problem = { row: line.rowNumber, column: "AttMonth", message: "AttMonth / AttYear missing or not a month — use 1–12 and a year such as 2026" };
          rows.push({ row: line.rowNumber, values: { Employee: code }, errors: [problem] });
          continue;
        }
      }
    }
    const row: ImportPreviewRow = { row: line.rowNumber, values: {}, errors: [] };
    const fail = (message: string, column?: string) => row.errors.push({ row: line.rowNumber, column, message });
    rows.push(row);

    if (!code) fail("Employee Code is required", "Employee Code");
    else if (!emp) fail(`No employee ${code} was on the rolls in this period`, "Employee Code");

    const dateCell = get("Date");
    const date = dateCell ? parseDay(dateCell) : undefined;
    if (!dateCell) fail("Date is required", "Date");
    else if (!date) fail("Not a date — use DD-MM-YYYY, e.g. 01-12-2026", "Date");
    else if (t.kind === "daily" && date !== t.date) fail(`This import is for ${dmy(t.date as string)} only — this row is ${dmy(date)}`, "Date");
    else if (!days.includes(date)) fail(`${dmy(date)} is outside the month you chose`, "Date");
    else if (date > today) fail(`${dmy(date)} is after today (${dmy(today)}) — attendance can't be imported for a day that hasn't happened yet`, "Date");
    else if (emp && !employedOn(emp, date)) fail(`${emp.employeeCode} was not on the rolls on ${dmy(date)}`, "Date");
    row.values = { Employee: emp ? `${emp.employeeCode} ${emp.name}` : code, Date: date ? dmy(date) : dateCell };
    if (!emp || !date) continue;

    const statusCell = get("Status");
    const checkIn = parseClock(get("In", "Check In"));
    const checkOut = parseClock(get("Out", "Check Out"));
    let status = readStatus(statusCell);
    const key = String(emp._id);
    const dup = `${key}:${date}`;
    if (seen.has(dup)) fail(`${emp.employeeCode} already has a line for ${dmy(date)} in this file`, "Date");
    seen.add(dup);

    // Leave (L or a leave type's code) becomes a leave request for the day; the request writes the attendance.
    const asked = leaveAsked(statusCell, typeCodes);
    if (asked !== undefined) {
      const was = savedDays.get(dup);
      if (was?.leaveApplicationId) {
        row.summary = "On approved leave — left as it is";
        continue;
      }
      const day = toDay(date);
      const open = openLeave.find((a) => String(a.employeeId) === key && toDay(a.fromDate) <= day && toDay(a.toDate) >= day);
      if (open) {
        row.summary = `Leave request ${open.leaveNumber} (${String(open.status).toLowerCase()}) already covers this day — left as it is`;
        continue;
      }
      if (asked && !typeByCode.has(asked)) {
        fail(`No active leave type ${asked} — write L, or one of: ${[...typeCodes].join(", ") || "(no leave types yet)"}`, "Status");
        continue;
      }
      const kind = dayKind(cal, shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id), day);
      if (kind !== "WORKING") {
        fail(`${dmy(date)} is ${kind === "HOLIDAY" ? "a holiday" : "a weekly off"} for ${emp.employeeCode}, so there is no leave to take — write ${kind === "HOLIDAY" ? "HO" : "W"}`, "Status");
        continue;
      }
      asks.push({ row, employeeId: key, date, code: asked, was });
      rowsOf.set(key, [...(rowsOf.get(key) ?? []), row]);
      continue;
    }
    if (status === null) fail("Use P, A, HD (HD1 / HD2: present in the 1st / 2nd half), OD, W / WO or HO (or Present, Absent, Half day, On duty, Weekly off, Holiday)", "Status");
    if (checkIn === null) fail("Not a time — use HH:mm, e.g. 09:30", "In");
    if (checkOut === null) fail("Not a time — use HH:mm, e.g. 18:30", "Out");
    if (row.errors.length > 0) continue;

    let blank = false;
    if (status === undefined && checkIn === "" && checkOut === "") {
      if (!policy.importBlankAsAbsent) {
        row.summary = "Blank — left as it is";
        continue;
      }
      // Attendance Settings: a blank day in an uploaded sheet is an absence.
      status = "ABSENT";
      blank = true;
    }
    if (status === undefined && (checkIn === "" || checkOut === "")) {
      fail("Give both In and Out, or a Status", checkIn === "" ? "In" : "Out");
      continue;
    }

    const shift = ruleOn(shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id), toDay(date));
    let derived = false;
    if (status === undefined) {
      status = dayStatusFromHours(policy, statusFromHours(shift, computeTimes(shift, checkIn as string, checkOut as string, rounding).workedMinutes));
      derived = true;
    }
    const st = status as string;
    const working = WORKING.has(st);
    const was = savedDays.get(`${key}:${date}`);
    // A month grid carries only a status: a day already saved keeps its In / Out and note.
    const keep = Boolean(line.cells[GRID_LINE]) && was && checkIn === "" && checkOut === "";
    const inT = working ? (keep ? (was.checkIn ?? "") : (checkIn as string)) : "";
    const outT = working ? (keep ? (was.checkOut ?? "") : (checkOut as string)) : "";
    const times = working && inT && outT ? computeTimes(shift, inT, outT, rounding) : null;
    // The half worked: as written (HD1 / HD2), else from In / Out, else what was saved for the day.
    const presentHalf = st !== "HALF_DAY" ? "" : halfAsked(statusCell) || halfFromTimes(shift, inT, outT) || (was?.status === "HALF_DAY" ? String(was.presentHalf ?? "") : "");
    row.summary = [
      `${codeOf(st, presentHalf)}${derived ? " (from the hours)" : blank ? " (blank)" : ""}`,
      inT || outT ? `${inT || "—"}–${outT || "—"}` : "",
      times?.workedMinutes ? `worked ${span(times.workedMinutes)}` : "",
      times?.lateMinutes ? `late ${span(times.lateMinutes)}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const notes = keep ? String(was?.notes ?? "") : get("Note", "Notes").slice(0, 300);
    if (was && was.status === st && (was.checkIn ?? "") === inT && (was.checkOut ?? "") === outT && (was.presentHalf ?? "") === presentHalf && (was.notes ?? "") === notes && t.skipDuplicates !== false) {
      // Already saved exactly like this: nothing to do (shown as a duplicate, like the Employee import).
      row.duplicate = true;
      row.summary = `Already saved the same — ${row.summary}`;
      continue;
    }
    if (was) row.summary = `Replaces ${codeOf(was.status as string, was.presentHalf as string)}${was.checkIn ? ` ${was.checkIn}–${was.checkOut ?? ""}` : ""} → ${row.summary}`;
    const group: Plan["groups"][number] = groups.get(key) ?? { employeeId: key, code: emp.employeeCode, days: [] };
    groups.set(key, group);
    rowsOf.set(key, [...(rowsOf.get(key) ?? []), row]);
    group.days.push({ date, status: st, checkIn: inT, checkOut: outT, presentHalf, notes });
  }

  const leaves = await planLeave(ctx, asks, employees, cal, typeByCode, policy);

  // The same checks as a save (payroll lock, half days, backdating, approved leave), nothing written.
  const asRows = (list: DayEntry[]) => list.map(({ date, status, checkIn, checkOut, presentHalf, notes }) => ({ date, status: status as never, checkIn, checkOut, presentHalf: presentHalf as never, notes }));
  const clean = [...groups.values()].filter((g) => g.days.length > 0 && !(rowsOf.get(g.employeeId) ?? []).some((r) => r.errors.length > 0));
  if (t.kind === "daily") {
    if (clean.length > 0) {
      try {
        const res = await saveDailySheet(
          ctx,
          { date: t.date as string, rows: clean.map((g) => ({ employeeId: g.employeeId, ...asRows(g.days)[0] })) as never },
          { dryRun: true }
        );
        const onLeave = "skipped" in res ? res.skipped : 0;
        if (onLeave > 0 && rows[0]) rows[0].summary = `${rows[0].summary ?? ""}${rows[0].summary ? " · " : ""}(${onLeave} employee(s) on approved leave stay as they are)`;
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        const first = rows.find((r) => r.errors.length === 0) ?? rows[0];
        first.errors.push({ row: first.row, message: err.message });
      }
    }
  } else {
    for (const g of clean) {
      const own = rowsOf.get(g.employeeId) ?? [];
      try {
        const res = await saveEmployeeMonth(ctx, { employeeId: g.employeeId, year: t.year, month: t.month, rows: asRows(g.days) }, { dryRun: true });
        const skipped = "skipped" in res ? res.skipped : 0;
        if (skipped > 0) for (const r of own) r.summary = `${r.summary ?? ""}${r.summary ? " · " : ""}(${skipped} day(s) of this employee are on approved leave and stay as they are)`;
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        own[0].errors.push({ row: own[0].row, message: `${g.code}: ${err.message}` });
      }
    }
  }

  return { result: result(), groups: [...groups.values()].filter((g) => g.days.length > 0), leaves };
}

/**
 * The leave type each leave day takes and whether it is approved on import: a type's code takes that type,
 * a plain L the unpaid type (LOP, else the first unpaid type by code). Balances count the days taken earlier in the
 * same file. Consecutive days of one type (weekly offs and holidays between them allowed) become one request,
 * and with the sandwich rule on for its type, the off days inside it count against the balance too, as filing it will.
 */
async function planLeave(
  ctx: AuthContext,
  asks: { row: ImportPreviewRow; employeeId: string; date: string; code: string | null; was?: AnyDoc }[],
  employees: AnyDoc[],
  cal: Awaited<ReturnType<typeof loadCalendar>>,
  typeByCode: Map<string, AnyDoc>,
  policy: AttendancePolicy
): Promise<LeaveRun[]> {
  if (asks.length === 0) return [];
  const ids = [...new Set(asks.map((a) => a.employeeId))];
  const years = [...new Set(asks.map((a) => Number(a.date.slice(0, 4))))];
  const objectIds = ids.map((id) => new Types.ObjectId(id));
  const balances = new Map(await Promise.all(years.map(async (y) => [y, await balancesFor(ctx.businessId, objectIds, y)] as const)));
  const approves = await approvesEnteredLeave(ctx, ids);
  const empById = new Map(employees.map((e) => [String(e._id), e]));
  const taken = new Map<string, number>();
  const chosen: { employeeId: string; leaveTypeId: string; date: string; row: ImportPreviewRow }[] = [];

  for (const a of [...asks].sort((x, y) => x.employeeId.localeCompare(y.employeeId) || x.date.localeCompare(y.date))) {
    const year = Number(a.date.slice(0, 4));
    const list = balances.get(year)?.get(a.employeeId) ?? [];
    const k = (b: LeaveBalance) => `${a.employeeId}:${year}:${b.leaveTypeId}`;
    const left = (b: LeaveBalance) => b.available - b.pending - (taken.get(k(b)) ?? 0);
    const fail = (message: string) => a.row.errors.push({ row: a.row.row, column: "Status", message });
    let b: LeaveBalance | undefined;
    if (a.code) {
      b = list.find((x) => x.leaveTypeId === String(typeByCode.get(a.code as string)?._id));
      if (!b) {
        fail(`No active leave type ${a.code}`);
        continue;
      }
      if (!b.allowNegative && left(b) < 1) {
        fail(`Not enough ${b.name} (${b.code}) for ${dmy(a.date)}: ${Math.max(0, left(b))} day(s) left — write A for absent, or another leave type's code`);
        continue;
      }
    } else {
      // L is loss of pay; paid leave is written by its code (CL, SL, EL…).
      b = list.find((x) => !x.isPaid && x.code === "LOP") ?? list.find((x) => !x.isPaid);
      if (!b) {
        fail(`L is loss of pay, but there is no unpaid leave type (LOP) — add one under Leave Types, or write a paid leave type's code such as CL`);
        continue;
      }
      if (!b.allowNegative && left(b) < 1) {
        fail(`Not enough ${b.name} (${b.code}) for ${dmy(a.date)}: ${Math.max(0, left(b))} day(s) left — turn on "Allow negative balance" for ${b.code}, or write A for absent`);
        continue;
      }
    }
    taken.set(k(b), (taken.get(k(b)) ?? 0) + 1);
    const approve = approves.has(a.employeeId);
    a.row.summary = `${a.was ? `Replaces ${CODE_OF[a.was.status as string] ?? a.was.status} → ` : ""}Leave · ${b.code} ${b.name} · ${approve ? "leave request approved on import" : "leave request sent for approval"}`;
    chosen.push({ employeeId: a.employeeId, leaveTypeId: b.leaveTypeId, date: a.date, row: a.row });
  }

  // A leave day in a month whose payroll is approved can't be taken.
  for (const id of ids) {
    const own = chosen.filter((c) => c.employeeId === id);
    if (own.length === 0) continue;
    try {
      await assertPayrollOpen(ctx.businessId, own.map((c) => toDay(c.date)), [id]);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      own[0].row.errors.push({ row: own[0].row.row, column: "Status", message: err.message });
    }
  }

  const runs: LeaveRun[] = [];
  const runRows: ImportPreviewRow[][] = [];
  for (const c of chosen) {
    const last = runs[runs.length - 1];
    const emp = empById.get(c.employeeId);
    const joins =
      last &&
      emp &&
      last.employeeId === c.employeeId &&
      last.leaveTypeId === c.leaveTypeId &&
      eachDay(addDay(last.toDate), toDay(c.date))
        .slice(0, -1)
        .every((d) => dayKind(cal, shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id), d) !== "WORKING");
    if (joins) {
      last.toDate = c.date;
      runRows[runRows.length - 1].push(c.row);
    } else {
      runs.push({ employeeId: c.employeeId, leaveTypeId: c.leaveTypeId, fromDate: c.date, toDate: c.date, approve: approves.has(c.employeeId) });
      runRows.push([c.row]);
    }
  }

  // The sandwich rule adds the weekly offs / holidays inside a request to its days (leaveDays() when it is filed),
  // so the balance must cover them too, or the preview passes a file that the import then refuses.
  const sandwichTaken = new Map<string, number>();
  for (const [i, run] of runs.entries()) {
    const kinds = leaveSandwich(policy, run.leaveTypeId);
    const emp = empById.get(run.employeeId);
    if (!kinds || !emp || run.fromDate === run.toDate) continue;
    const shift = shiftFor(cal, emp.shiftId, emp.holidayCalendarId, emp._id);
    const days = eachDay(toDay(run.fromDate), toDay(run.toDate)).map((date) => ({ date, kind: dayKind(cal, shift, date) }));
    const sandwiched = sandwichedLeaveDays(days, kinds).length;
    if (sandwiched === 0) continue;
    const year = Number(run.fromDate.slice(0, 4));
    const b = balances.get(year)?.get(run.employeeId)?.find((x) => x.leaveTypeId === run.leaveTypeId);
    const rowsOfRun = runRows[i];
    const lastRow = rowsOfRun[rowsOfRun.length - 1];
    lastRow.summary = `${lastRow.summary ?? ""} · sandwich rule: +${sandwiched} weekly off / holiday day(s) counted as ${b?.code ?? "leave"}`;
    if (!b || b.allowNegative) continue;
    const key = `${run.employeeId}:${year}:${b.leaveTypeId}`;
    sandwichTaken.set(key, (sandwichTaken.get(key) ?? 0) + sandwiched);
    const needed = (taken.get(key) ?? 0) + (sandwichTaken.get(key) ?? 0);
    const have = b.available - b.pending;
    if (needed > have) {
      lastRow.errors.push({
        row: lastRow.row,
        column: "Status",
        message: `Not enough ${b.name} (${b.code}) for ${dmy(run.fromDate)} to ${dmy(run.toDate)}: the sandwich rule counts the ${sandwiched} weekly off / holiday day(s) inside this leave too, so the file takes ${needed} ${b.code} and ${Math.max(0, have)} are left — write A for absent, or another leave type's code`,
      });
    }
  }
  return runs;
}

/** The day after a yyyy-mm-dd day. */
function addDay(date: string): Date {
  const d = toDay(date);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}

export async function previewAttendanceImport(ctx: AuthContext, target: ImportTarget, sheet: ParsedSheet) {
  return (await plan(ctx, target, sheet)).result;
}

export interface AttendanceImportOutcome {
  employees: number;
  days: number;
  skipped: number;
  /** Employees (monthly) or the whole day (daily) sent to approval instead of being saved. */
  held: number;
  pendingApproval: boolean;
  message: string;
}

/** Saves a clean file. Each save goes through its approval scheme (daily or monthly attendance), if there is one. */
export async function commitAttendanceImport(ctx: AuthContext, target: ImportTarget, sheet: ParsedSheet): Promise<AttendanceImportOutcome> {
  const { result, groups, leaves } = await plan(ctx, target, sheet);
  if (result.missingHeaders.length > 0 || result.errors.length > 0 || result.errorRows > 0) {
    throw AppError.badRequest(`Cannot import: ${result.errorRows || result.errors.length} problem(s) in the file. Fix them and upload again — nothing has been saved.`, "IMPORT_HAS_ERRORS");
  }
  const asRows = (list: DayEntry[]) => list.map(({ date, status, checkIn, checkOut, presentHalf, notes }) => ({ date, status: status as never, checkIn, checkOut, presentHalf: presentHalf as never, notes }));
  let saved = 0;
  let skipped = 0;
  let held = 0;
  let employees = 0;
  if (target.kind === "daily") {
    if (groups.length > 0) {
      const res = await saveDailySheet(ctx, { date: target.date as string, rows: groups.map((g) => ({ employeeId: g.employeeId, ...asRows(g.days)[0] })) as never });
      if (isHeld(res)) held = 1;
      else {
        employees = res.saved;
        saved = res.saved;
        skipped = res.skipped;
      }
    }
  } else {
    for (const g of groups) {
      const res = await saveEmployeeMonth(ctx, { employeeId: g.employeeId, year: target.year, month: target.month, rows: asRows(g.days) });
      if (isHeld(res)) held += 1;
      else {
        employees += 1;
        saved += res.saved;
        skipped += res.skipped;
      }
    }
  }
  // Leave days: a leave request each, approved at once or sent to the leave approvers.
  let leaveApproved = 0;
  let leavePending = 0;
  const leaveFailed: string[] = [];
  for (const run of leaves) {
    try {
      const res = await fileEnteredLeave(ctx, { ...run, reason: `Attendance upload — ${titleOf(target)}` });
      if (res.status === "APPROVED") leaveApproved += 1;
      else leavePending += 1;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      leaveFailed.push(err.message);
    }
  }
  const parts = [`Saved ${saved} day(s) for ${employees} employee(s)`];
  if (skipped > 0) parts.push(`${skipped} on approved leave were left as they are`);
  if (held > 0) parts.push(target.kind === "daily" ? "the day was sent for approval" : `${held} employee(s) sent for approval`);
  if (leaveApproved > 0) parts.push(`${leaveApproved} leave request(s) approved`);
  if (leavePending > 0) parts.push(`${leavePending} leave request(s) sent for approval`);
  if (leaveFailed.length > 0) parts.push(`${leaveFailed.length} leave request(s) not filed: ${leaveFailed.join("; ")}`);
  return { employees, days: saved, skipped, held, pendingApproval: held > 0 || leavePending > 0, message: parts.join(", ") };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

const LEAVE_LINE =
  "L is loss of pay (LOP); write a paid leave type's code (CL, SL, EL…) for paid leave. Either files a leave request for the day. It is approved on upload if you approve anyone's leave and no leave approval scheme is on; otherwise it goes to the leave approvers.";

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** What the template fills a day with: what is saved, else what the calendar suggests. */
type DayCells = { status: string; checkIn: string; checkOut: string; worked: string; late: string; notes: string };

/**
 * Every employee on the rolls × every day the file covers (the one day, or the finished month), filled
 * with what is already saved or else what the calendar suggests (P on working days, WO weekly off, HO holiday),
 * so only the exceptions and the times need typing.
 *
 * Daily is a list, one row per employee. Monthly is a month grid: one row per employee with Day1 … Day31
 * across (see readMonthGrid); a day that isn't in the month or the employee's time on the rolls is blank.
 */
export async function attendanceImportTemplate(ctx: AuthContext, t: ImportTarget, format: "xlsx" | "csv") {
  const { start, end } = rangeOf(t);
  const [employees, cal, tz, policy] = await Promise.all([
    employeesDuring(ctx.businessId, start, end),
    loadCalendar(ctx.businessId, start, end),
    businessTimeZone(ctx.businessId),
    attendancePolicy(ctx.businessId),
  ]);
  const today = dayKey(todayIn(tz));
  assertImportable(t, today);
  const days = eachDay(start, end);
  const blankRule = policy.importBlankAsAbsent
    ? "A row with nothing in Status, In and Out is marked A (absent), as Attendance Settings say."
    : "A row with nothing in Status, In and Out is left as it is.";
  const records = await Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, employeeId: { $in: employees.map((e) => new Types.ObjectId(String(e._id))) } }).lean<AnyDoc[]>();
  const saved = new Map(records.map((r) => [`${r.employeeId}:${dayKey(toDay(r.date))}`, r]));

  // The punch grid shows a day's times wherever they decide its status, else its status code.
  const punches = t.kind === "monthly" && t.layout === "punches";
  const rounding = roundingOf(policy);
  const people = employees.map((e) => {
    const shift = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id);
    const list: { date: Date; key: string; cells: DayCells }[] = [];
    for (const d of days) {
      const k = dayKey(d);
      if (!employedOn(e, k)) continue;
      const rec = saved.get(`${e._id}:${k}`);
      const kind = rec ? null : dayKind(cal, shift, d);
      list.push({
        date: d,
        key: k,
        cells: rec
          ? { status: rec.status ? codeOf(rec.status as string, rec.presentHalf as string) : "", checkIn: rec.checkIn ?? "", checkOut: rec.checkOut ?? "", worked: span(rec.workedMinutes ?? 0), late: span(rec.lateMinutes ?? 0), notes: rec.notes ?? "" }
          : { status: kind === "HOLIDAY" ? "HO" : kind === "WEEKLY_OFF" ? "WO" : punches ? "" : "P", checkIn: "", checkOut: "", worked: "", late: "", notes: "" },
      });
      // Status blank (the times decide it) where the saved status is what its times give, so an unchanged
      // file changes nothing; a status set by hand (a half day despite full hours) stays written.
      const cells = list[list.length - 1].cells;
      if (punches && rec && rec.checkIn && rec.checkOut) {
        const rule = ruleOn(shift, d);
        const fromTimes = dayStatusFromHours(policy, statusFromHours(rule, computeTimes(rule, rec.checkIn, rec.checkOut, rounding).workedMinutes));
        const half = fromTimes === "HALF_DAY" ? halfFromTimes(rule, rec.checkIn, rec.checkOut) : "";
        if (fromTimes === rec.status && (!half || half === (rec.presentHalf ?? ""))) cells.status = "";
      }
    }
    return { code: String(e.employeeCode), name: String(e.name ?? ""), days: list };
  }).filter((p) => p.days.length > 0);

  const label = t.kind === "daily" ? dmy(t.date as string) : `${String(t.month).padStart(2, "0")}-${t.year}`;
  const filename = `attendance-${label}-${punches ? "in-out-" : ""}import-template`;
  const title = t.kind === "daily" ? `Attendance — ${label}` : `Attendance — ${MONTH_LONG[t.month - 1]} ${t.year} (${dmy(dayKey(start))} to ${dmy(dayKey(end))})`;

  // The rows of the Data sheet, as text. Monthly is a month grid: a row per employee, Day1 … Day31 across;
  // a day past the month's end or outside the employee's time on the rolls is left blank.
  const lastDay = days.length;
  const grid: string[][] = [];
  const offRolls: Set<number>[] = [];
  if (t.kind === "daily") {
    grid.push(COLUMNS.map((c) => c.header));
    for (const p of people) for (const d of p.days) grid.push([p.code, p.name, dmy(d.key), d.cells.status, d.cells.checkIn, d.cells.checkOut, d.cells.worked, d.cells.late, d.cells.notes]);
  } else if (punches) {
    grid.push(PUNCH_GRID_COLUMNS().map((c) => c.header));
    for (const p of people) {
      // A day's In / Out: its times when they decide the status, else its status code in In.
      const byDay = new Map(p.days.map((d) => [d.date.getUTCDate(), d.cells.status ? [d.cells.status, ""] : [d.cells.checkIn, d.cells.checkOut]]));
      const blank = new Set<number>();
      const cells = Array.from({ length: GRID_DAYS }, (_, i) => {
        if (!byDay.has(i + 1)) blank.add(i + 1);
        return byDay.get(i + 1) ?? ["", ""];
      }).flat();
      grid.push([p.code, p.name, String(t.month), String(t.year), ...cells]);
      offRolls.push(blank);
    }
  } else {
    grid.push(GRID_COLUMNS.map((c) => c.header));
    for (const p of people) {
      const byDay = new Map(p.days.map((d) => [d.date.getUTCDate(), d.cells.status === "WO" ? "W" : d.cells.status]));
      const blank = new Set<number>();
      const cells = Array.from({ length: GRID_DAYS }, (_, i) => {
        if (!byDay.has(i + 1)) blank.add(i + 1);
        return byDay.get(i + 1) ?? "";
      });
      grid.push([p.code, p.name, String(t.month), String(t.year), ...cells]);
      offRolls.push(blank);
    }
  }

  if (format === "csv") {
    const text = grid.map((r) => r.map(csvCell).join(",")).join("\r\n");
    return { buffer: Buffer.from(`﻿${text}\r\n`, "utf8"), filename: `${filename}.csv`, contentType: "text/csv; charset=utf-8" };
  }

  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `${title} — import template`;
  info.getCell("A1").font = { bold: true, size: 14 };
  const lines =
    t.kind === "daily"
      ? [
          "One row per employee for this date. Keep the header row exactly as it is — columns are matched by header name.",
          "Every row is filled with what is already saved, or else what the calendar suggests. Change the Status and type the In / Out times that differ.",
          `Status blank: it is worked out from In and Out against the employee's shift. ${blankRule}`,
          "Worked and Late are calculated by the system from In / Out and the shift; they are shown for reference and ignored on import.",
          LEAVE_LINE,
          "Days on approved leave are never overwritten. Dates are DD-MM-YYYY.",
        ]
      : punches
      ? [
          "The Data sheet has one row per employee and two columns per day: Day1 In, Day1 Out … Day31 Out. Keep the header row exactly as it is.",
          "Type check-in and check-out times as HH:mm, 24-hour (09:30, 18:30); an Out earlier than In is a night shift. The day's status is worked out from the times against the employee's shift: present, half day (1st / 2nd half) or absent.",
          "Days are filled with what is already saved: the punches where they decide the day, otherwise the day's code in its In cell with Out blank (P, A, HD, HD1, HD2, OD, WO weekly off, HO holiday, or a leave code). Overwrite a code with times to set the punches; a code keeps a day's saved times.",
          `Grey cells are not days of the month or of the employee's time on the rolls; leave them blank. ${policy.importBlankAsAbsent ? "Any other day with both cells blank is marked A (absent), as Attendance Settings say." : "Any other day with both cells blank is left as it is."}`,
          LEAVE_LINE + " Write the code in the day's In cell.",
          "Delete an employee's row to leave them out; days identical to what is saved are skipped. Days on approved leave are never overwritten.",
          "Only a finished month can be imported; the month still running is entered day by day on Daily attendance.",
        ]
      : [
          "The Data sheet has one row per employee and a column per day: Day1 … Day31. Keep the header row exactly as it is.",
          "Every day is filled with what is already saved, or else what the calendar suggests (P working day, W weekly off, HO holiday). Change the days that differ.",
          "Day cells take P, A, HD, OD, W (or WO), HO and L. A half day can say which half was worked: HD1 present in the 1st half (absent in the 2nd), HD2 present in the 2nd. A day already saved with In / Out times keeps them; times are typed on Daily or Monthly attendance.",
          `Grey cells are not days of the month or of the employee's time on the rolls; leave them blank. ${policy.importBlankAsAbsent ? "Any other blank day is marked A (absent), as Attendance Settings say." : "Any other blank day is left as it is."}`,
          "W on a working day makes it that week's weekly off: the usual weekly off of that week (Monday to Sunday) then counts as a working day, so mark it too.",
          LEAVE_LINE,
          "Delete an employee's row to leave them out. Days on approved leave are never overwritten.",
          "Only a finished month can be imported; the month still running is entered day by day on Daily attendance. Files in the older layout (one block per employee, days down the sheet) still import.",
        ];
  lines.forEach((text, i) => (info.getCell(`A${3 + i}`).value = text));
  info.getColumn(1).width = 28;
  info.getColumn(2).width = 12;
  info.getColumn(3).width = 110;
  const hdr = 4 + lines.length;
  info.getRow(hdr).values = ["Column", "Required", "Notes"];
  info.getRow(hdr).font = { bold: true };
  const described = t.kind === "daily" ? COLUMNS : punches ? [...GRID_COLUMNS.slice(0, 4), ...PUNCH_GRID_COLUMNS().slice(4, 6).map((c) => ({ ...c, header: c.header.endsWith("In") ? "Day1 In … Day31 In" : "Day1 Out … Day31 Out" }))] : [...GRID_COLUMNS.slice(0, 4), { ...GRID_COLUMNS[4], header: `Day1 … Day${GRID_DAYS}` }];
  described.forEach((c, i) => (info.getRow(hdr + 1 + i).values = [c.header, c.required ? "Yes" : "No", c.hint]));

  const data = wb.addWorksheet("Data");
  const columns = t.kind === "daily" ? COLUMNS : punches ? PUNCH_GRID_COLUMNS() : GRID_COLUMNS;
  const widths =
    t.kind === "daily" ? columns.map((c) => Math.min(28, Math.max(10, c.header.length + 4))) : [12, 24, 10, 9, ...Array<number>(punches ? GRID_DAYS * 2 : GRID_DAYS).fill(punches ? 9.5 : 6.5)];
  widths.forEach((w, i) => (data.getColumn(i + 1).width = w));
  // Text columns, so Excel keeps a date as typed and a time as 09:30 instead of turning it into a serial number.
  columns.forEach((_c, i) => (data.getColumn(i + 1).numFmt = "@"));
  const fill = (argb: string) => ({ type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } });
  const statusList = { type: "list" as const, allowBlank: true, showErrorMessage: false, formulae: [t.kind === "daily" ? '"P,A,HD,HD1,HD2,OD,WO,HO,L"' : '"P,A,HD,HD1,HD2,OD,W,HO,L"'] };
  grid.forEach((cells, i) => {
    const row = data.getRow(i + 1);
    row.values = cells;
    if (i === 0) {
      row.font = { bold: true, color: { argb: "FFFFFFFF" } };
      columns.forEach((c, ci) => (row.getCell(ci + 1).fill = fill(c.required ? "FFB3261E" : c.calculated ? "FF8A94A6" : "FF3B4A6B")));
      return;
    }
    if (t.kind === "daily") {
      row.getCell(4).dataValidation = statusList;
      return;
    }
    if (punches) {
      for (let d = 1; d <= GRID_DAYS; d++) {
        const inCell = row.getCell(3 + d * 2);
        const outCell = row.getCell(4 + d * 2);
        // Off the rolls: grey. A weekly off / holiday: shaded, so the working days stand out.
        const shade = offRolls[i - 1].has(d) ? "FFE4E7EC" : ["WO", "W", "HO"].includes(String(inCell.value ?? "")) ? "FFF1F3F6" : "";
        if (shade) {
          inCell.fill = fill(shade);
          outCell.fill = fill(shade);
        }
      }
      return;
    }
    for (let d = 1; d <= GRID_DAYS; d++) {
      const cell = row.getCell(4 + d);
      if (offRolls[i - 1].has(d)) cell.fill = fill("FFE4E7EC");
      else cell.dataValidation = statusList;
    }
  });
  if (punches) {
    data.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
    // The weekday of each day, as a note on its In header.
    for (const d of days) data.getCell(1, 3 + d.getUTCDate() * 2).note = `${WEEKDAYS[d.getUTCDay()]} ${dmy(dayKey(d))}`;
    for (let d = lastDay + 1; d <= GRID_DAYS; d++) data.getCell(1, 3 + d * 2).note = `${MONTH_LONG[t.month - 1]} has ${lastDay} days`;
  } else if (t.kind === "daily") {
    data.views = [{ state: "frozen", ySplit: 1 }];
    // Room to add rows under the list with the same drop-down.
    for (let r = grid.length + 1; r <= grid.length + 200; r++) data.getCell(r, 4).dataValidation = statusList;
  } else {
    data.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
    // The weekday of each day, as a note on its header.
    for (const d of days) data.getCell(1, 4 + d.getUTCDate()).note = `${WEEKDAYS[d.getUTCDay()]} ${dmy(dayKey(d))}`;
    for (let d = lastDay + 1; d <= GRID_DAYS; d++) data.getCell(1, 4 + d).note = `${MONTH_LONG[t.month - 1]} has ${lastDay} days`;
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `${filename}.xlsx`, contentType: XLSX_TYPE };
}
