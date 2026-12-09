import ExcelJS from "exceljs";
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { parseDay, type ParsedSheet } from "@/lib/import/service";
import type { ImportPreviewResult, ImportPreviewRow, ImportRowError } from "@/lib/import/types";
import { Attendance } from "@/models/hr";
import { dayKey, dayKind, eachDay, employeesDuring, loadCalendar, monthRange, ruleOn, shiftFor, toDay, todayIn } from "./calendar";
import { computeTimes, saveDailySheet, saveEmployeeMonth, statusFromHours } from "./attendance";
import { attendancePolicy, dayStatusFromHours, roundingOf } from "./attendancePolicy";
import { isHeld } from "@/lib/approvals/catalog";
import { businessTimeZone, type AnyDoc } from "./common";

/*
 * Attendance import, the same flow as the Employee import (download an Excel or CSV template, fill it,
 * upload, preview, commit). One row is one employee on one day, with the columns the attendance screens
 * show: Status, In, Out, Worked, Late and Note. Two entry points share that format:
 *
 *  - "daily":   opened from Daily attendance; the file is for the one date that screen shows
 *               (saved like the daily sheet, under the daily approval scheme).
 *  - "monthly": opened from Monthly attendance; the file is for the month chosen
 *               (saved like the monthly sheet, one employee's month at a time).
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
  { header: "Date", required: true, hint: "yyyy-mm-dd or dd-mm-yyyy. Can't be after today." },
  { header: "Status", required: false, hint: "P present · A absent · HD half day · OD on duty · WO weekly off · HO holiday. Blank = worked out from In and Out against the employee's shift." },
  { header: "In", required: false, hint: "Check-in, HH:mm 24-hour (09:30). Needed unless a Status is given." },
  { header: "Out", required: false, hint: "Check-out, HH:mm 24-hour (18:30). Needed unless a Status is given. Earlier than In = night shift." },
  { header: "Worked", required: false, calculated: true, hint: "Calculated from In and Out — shown for reference, ignored on import." },
  { header: "Late", required: false, calculated: true, hint: "Calculated from In, the shift start and its grace time — ignored on import." },
  { header: "Note", required: false, hint: "Up to 300 characters." },
];

const STATUS_WORDS: Record<string, string> = {
  P: "PRESENT", PRESENT: "PRESENT",
  A: "ABSENT", ABSENT: "ABSENT",
  HD: "HALF_DAY", HALF: "HALF_DAY", HALFDAY: "HALF_DAY",
  OD: "ON_DUTY", ONDUTY: "ON_DUTY", FIELD: "ON_DUTY",
  WO: "WEEKLY_OFF", WEEKLYOFF: "WEEKLY_OFF", OFF: "WEEKLY_OFF",
  HO: "HOLIDAY", H: "HOLIDAY", HOLIDAY: "HOLIDAY",
};
const CODE_OF: Record<string, string> = { PRESENT: "P", ABSENT: "A", HALF_DAY: "HD", ON_DUTY: "OD", WEEKLY_OFF: "WO", HOLIDAY: "HO", LEAVE: "L" };
const WORKING = new Set(["PRESENT", "HALF_DAY", "ON_DUTY"]);

/** "L" / "Leave": approved leave comes from a leave request, so the row is read but never written. */
const isLeaveWord = (v: string) => /^(l|leave|pl|cl|sl|el)$/i.test(v.trim());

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
}

interface DayEntry {
  date: string;
  status: string;
  checkIn: string;
  checkOut: string;
  notes: string;
}

interface Plan {
  result: ImportPreviewResult;
  groups: { employeeId: string; code: string; days: DayEntry[] }[];
}

const titleOf = (t: ImportTarget) => (t.kind === "daily" ? `attendance for ${t.date}` : `attendance for ${t.year}-${String(t.month).padStart(2, "0")}`);

/**
 * What a file may cover: Daily is the one date the screen shows (not a day that hasn't happened); Monthly is a
 * month that has finished — a month still running is entered day by day on Daily attendance.
 */
function assertImportable(t: ImportTarget, today: string) {
  if (t.kind === "daily") {
    if ((t.date as string) > today) throw AppError.badRequest(`${t.date} hasn't happened yet (today is ${today}), so its attendance can't be imported.`, "IMPORT_FUTURE_DAY");
    return;
  }
  const last = dayKey(monthRange(t.year, t.month).end);
  if (last > today) {
    throw AppError.badRequest(
      `${String(t.month).padStart(2, "0")}/${t.year} is not over yet (today is ${today}), so its attendance can't be imported as a month. Use Daily attendance → Import for each day up to today, or choose a finished month.`,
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
  if (missingHeaders.length > 0) return { result: result(), groups: [] };
  if (sheet.rows.length > MAX_ROWS) {
    const tooMany = { row: 1, message: `The file has ${sheet.rows.length} rows; the most one import takes is ${MAX_ROWS}. Split it by month or department.` };
    errors.push(tooMany);
    rows.push({ row: 1, values: {}, errors: [tooMany] });
    return { result: result(), groups: [] };
  }

  const [employees, cal, policy, tz] = await Promise.all([
    employeesDuring(ctx.businessId, start, end),
    loadCalendar(ctx.businessId, start, end),
    attendancePolicy(ctx.businessId),
    businessTimeZone(ctx.businessId),
  ]);
  // What is already saved, to tell a row that changes a day from one that repeats it.
  const savedDays = new Map(
    (await Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end } }, { employeeId: 1, date: 1, status: 1, checkIn: 1, checkOut: 1, notes: 1 }).lean<AnyDoc[]>()).map((r) => [`${r.employeeId}:${dayKey(toDay(r.date))}`, r])
  );
  const rounding = roundingOf(policy);
  const today = dayKey(todayIn(tz));
  assertImportable(t, today);
  const byCode = new Map<string, AnyDoc>(employees.map((e) => [String(e.employeeCode).toUpperCase(), e]));

  const groups = new Map<string, Plan["groups"][number]>();
  const rowsOf = new Map<string, ImportPreviewRow[]>();
  const seen = new Set<string>();

  for (const line of sheet.rows) {
    const get = cellReader(line.cells);
    const row: ImportPreviewRow = { row: line.rowNumber, values: {}, errors: [] };
    const fail = (message: string, column?: string) => row.errors.push({ row: line.rowNumber, column, message });
    rows.push(row);

    const code = get("Employee Code").toUpperCase();
    const emp = code ? byCode.get(code) : undefined;
    if (!code) fail("Employee Code is required", "Employee Code");
    else if (!emp) fail(`No employee ${code} was on the rolls in this period`, "Employee Code");

    const dateCell = get("Date");
    const date = dateCell ? parseDay(dateCell) : undefined;
    if (!dateCell) fail("Date is required", "Date");
    else if (!date) fail("Not a date — use yyyy-mm-dd or dd-mm-yyyy", "Date");
    else if (t.kind === "daily" && date !== t.date) fail(`This import is for ${t.date} only — this row is ${date}`, "Date");
    else if (!days.includes(date)) fail(`${date} is outside the month you chose`, "Date");
    else if (date > today) fail(`${date} is after today (${today}) — attendance can't be imported for a day that hasn't happened yet`, "Date");
    else if (emp && !employedOn(emp, date)) fail(`${emp.employeeCode} was not on the rolls on ${date}`, "Date");
    row.values = { Employee: emp ? `${emp.employeeCode} ${emp.name}` : code, Date: date ?? dateCell };
    if (!emp || !date) continue;

    const statusCell = get("Status");
    const checkIn = parseClock(get("In", "Check In"));
    const checkOut = parseClock(get("Out", "Check Out"));
    let status = readStatus(statusCell);
    const key = String(emp._id);
    const dup = `${key}:${date}`;
    if (seen.has(dup)) fail(`${emp.employeeCode} already has a row for ${date} in this file`, "Date");
    seen.add(dup);

    // Approved leave comes from a leave request: such a row is read, never written.
    if (statusCell && isLeaveWord(statusCell)) {
      row.summary = "On approved leave — left as it is";
      continue;
    }
    if (status === null) fail("Use P, A, HD, OD, WO or HO (or Present, Absent, Half day, On duty, Weekly off, Holiday)", "Status");
    if (checkIn === null) fail("Not a time — use HH:mm, e.g. 09:30", "In");
    if (checkOut === null) fail("Not a time — use HH:mm, e.g. 18:30", "Out");
    if (row.errors.length > 0) continue;

    if (status === undefined && checkIn === "" && checkOut === "") {
      row.summary = "Blank — left as it is";
      continue;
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
    const inT = working ? (checkIn as string) : "";
    const outT = working ? (checkOut as string) : "";
    const times = working && inT && outT ? computeTimes(shift, inT, outT, rounding) : null;
    row.summary = [
      `${CODE_OF[st] ?? st}${derived ? " (from the hours)" : ""}`,
      inT || outT ? `${inT || "—"}–${outT || "—"}` : "",
      times?.workedMinutes ? `worked ${span(times.workedMinutes)}` : "",
      times?.lateMinutes ? `late ${span(times.lateMinutes)}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const notes = get("Note", "Notes").slice(0, 300);
    const was = savedDays.get(`${key}:${date}`);
    if (was && was.status === st && (was.checkIn ?? "") === inT && (was.checkOut ?? "") === outT && (was.notes ?? "") === notes && t.skipDuplicates !== false) {
      // Already saved exactly like this: nothing to do (shown as a duplicate, like the Employee import).
      row.duplicate = true;
      row.summary = `Already saved the same — ${row.summary}`;
      continue;
    }
    if (was) row.summary = `Replaces ${CODE_OF[was.status as string] ?? was.status}${was.checkIn ? ` ${was.checkIn}–${was.checkOut ?? ""}` : ""} → ${row.summary}`;
    const group: Plan["groups"][number] = groups.get(key) ?? { employeeId: key, code: emp.employeeCode, days: [] };
    groups.set(key, group);
    rowsOf.set(key, [...(rowsOf.get(key) ?? []), row]);
    group.days.push({ date, status: st, checkIn: inT, checkOut: outT, notes });
  }

  // The same checks as a save (payroll lock, half days, backdating, approved leave), nothing written.
  const asRows = (list: DayEntry[]) => list.map(({ date, status, checkIn, checkOut, notes }) => ({ date, status: status as never, checkIn, checkOut, notes }));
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

  return { result: result(), groups: [...groups.values()].filter((g) => g.days.length > 0) };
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
  const { result, groups } = await plan(ctx, target, sheet);
  if (result.missingHeaders.length > 0 || result.errors.length > 0 || result.errorRows > 0) {
    throw AppError.badRequest(`Cannot import: ${result.errorRows || result.errors.length} problem(s) in the file. Fix them and upload again — nothing has been saved.`, "IMPORT_HAS_ERRORS");
  }
  const asRows = (list: DayEntry[]) => list.map(({ date, status, checkIn, checkOut, notes }) => ({ date, status: status as never, checkIn, checkOut, notes }));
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
  const parts = [`Saved ${saved} day(s) for ${employees} employee(s)`];
  if (skipped > 0) parts.push(`${skipped} on approved leave were left as they are`);
  if (held > 0) parts.push(target.kind === "daily" ? "the day was sent for approval" : `${held} employee(s) sent for approval`);
  return { employees, days: saved, skipped, held, pendingApproval: held > 0, message: parts.join(", ") };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Every employee on the rolls × every day the file covers (the one day, or the finished month), filled
 * with what is already saved or else what the calendar suggests (P on working days, WO weekly off, HO holiday),
 * so only the exceptions and the times need typing.
 */
export async function attendanceImportTemplate(ctx: AuthContext, t: ImportTarget, format: "xlsx" | "csv") {
  const { start, end } = rangeOf(t);
  const [employees, cal, tz] = await Promise.all([employeesDuring(ctx.businessId, start, end), loadCalendar(ctx.businessId, start, end), businessTimeZone(ctx.businessId)]);
  const today = dayKey(todayIn(tz));
  assertImportable(t, today);
  const days = eachDay(start, end);
  const records = await Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, employeeId: { $in: employees.map((e) => new Types.ObjectId(String(e._id))) } }).lean<AnyDoc[]>();
  const saved = new Map(records.map((r) => [`${r.employeeId}:${dayKey(toDay(r.date))}`, r]));

  const rows: string[][] = [];
  for (const e of employees) {
    const shift = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id);
    for (const d of days) {
      const k = dayKey(d);
      if (!employedOn(e, k)) continue;
      const rec = saved.get(`${e._id}:${k}`);
      if (rec) {
        rows.push([e.employeeCode, e.name, k, CODE_OF[rec.status as string] ?? "", rec.checkIn ?? "", rec.checkOut ?? "", span(rec.workedMinutes ?? 0), span(rec.lateMinutes ?? 0), rec.notes ?? ""]);
      } else {
        const kind = dayKind(cal, shift, d);
        rows.push([e.employeeCode, e.name, k, kind === "HOLIDAY" ? "HO" : kind === "WEEKLY_OFF" ? "WO" : "P", "", "", "", "", ""]);
      }
    }
  }

  const label = t.kind === "daily" ? (t.date as string) : `${t.year}-${String(t.month).padStart(2, "0")}`;
  const filename = `attendance-${label}-import-template`;
  if (format === "csv") {
    const text = [COLUMNS.map((c) => csvCell(c.header)).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
    return { buffer: Buffer.from(`﻿${text}\r\n`, "utf8"), filename: `${filename}.csv`, contentType: "text/csv; charset=utf-8" };
  }

  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `Attendance — ${label} import template`;
  info.getCell("A1").font = { bold: true, size: 14 };
  const lines = [
    "One row per employee per day. Keep the header row exactly as it is — columns are matched by header name.",
    "Every row is filled with what is already saved, or else what the calendar suggests. Change the Status and type the In / Out times that differ.",
    "Status blank: it is worked out from In and Out against the employee's shift. A row with nothing in Status, In and Out is left as it is.",
    "Worked and Late are calculated by the system from In / Out and the shift; they are shown for reference and ignored on import.",
    "Days on approved leave (L) are never overwritten. The file covers only that day (Daily) or only a finished month (Monthly); the month still running is entered day by day on Daily attendance.",
  ];
  lines.forEach((text, i) => (info.getCell(`A${3 + i}`).value = text));
  info.getColumn(1).width = 28;
  info.getColumn(2).width = 12;
  info.getColumn(3).width = 110;
  const hdr = 4 + lines.length;
  info.getRow(hdr).values = ["Column", "Required", "Notes"];
  info.getRow(hdr).font = { bold: true };
  COLUMNS.forEach((c, i) => (info.getRow(hdr + 1 + i).values = [c.header, c.required ? "Yes" : "No", c.hint]));

  const data = wb.addWorksheet("Data");
  data.columns = COLUMNS.map((c) => ({ header: c.header, key: c.header, width: Math.min(28, Math.max(10, c.header.length + 4)) }));
  data.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  data.getRow(1).eachCell((cell, col) => {
    const c = COLUMNS[col - 1];
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c?.required ? "FFB3261E" : c?.calculated ? "FF8A94A6" : "FF3B4A6B" } };
  });
  data.views = [{ state: "frozen", ySplit: 1 }];
  // Text columns, so Excel keeps a date as typed and a time as 09:30 instead of turning it into a serial number.
  [1, 2, 3, 4, 5, 6, 7, 8, 9].forEach((c) => (data.getColumn(c).numFmt = "@"));
  rows.forEach((r) => data.addRow(r));
  for (let r = 2; r <= rows.length + 200; r++) {
    data.getCell(r, 4).dataValidation = { type: "list", allowBlank: true, showErrorMessage: false, formulae: ['"P,A,HD,OD,WO,HO"'] };
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `${filename}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}
