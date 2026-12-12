import ExcelJS from "exceljs";
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { dmy } from "@/lib/format/excelDate";
import { parseDay, type ParsedSheet } from "@/lib/import/service";
import type { ImportPreviewResult, ImportPreviewRow, ImportRowError } from "@/lib/import/types";
import { isHeld } from "@/lib/approvals/catalog";
import { Contractor, ContractWorker, ContractAttendance } from "@/models/contractLabour";
import { dayKey, dayKind, eachDay, loadCalendar, monthRange, toDay, todayIn } from "./calendar";
import { computeTimes, statusFromHours } from "./attendance";
import { parseClock, readStatus } from "./attendanceImport";
import { dayOvertimeMinutes, saveLabourSheet, workerShift } from "./contractLabour";
import { saveLabourMonth } from "./labourMonth";
import { businessTimeZone, type AnyDoc } from "./common";

/*
 * Contract labour attendance import, the same flow as the Employee attendance import (download an Excel
 * or CSV template, fill it, upload, preview, commit). One row is one worker on one day, booked to one of
 * their contractors, with Status, In, Out and Note. Two entry points share that format:
 *
 *  - "daily":   opened from Labour attendance; the file is for the one date that screen shows
 *               (saved like the daily sheet, under the labour attendance approval scheme).
 *  - "monthly": opened from Monthly labour attendance; the file is for the month chosen
 *               (saved like the monthly sheet, one worker's month at a time).
 *
 * The preview runs the same save as a dry run, so labour payroll locks, the rolls and the contractor a
 * worker works for behave exactly as on the screens. Unlike employees, a day nobody marked is not paid,
 * so the template never suggests "present": working days are left blank to be filled in. A day after
 * today can't be imported. Worked and Overtime are calculated from In / Out and the shift; a P / HD
 * day given without In / Out takes the Overtime typed in (stored as `overtimeManual`).
 */

export type LabourImportKind = "daily" | "monthly";
export const LABOUR_IMPORT_KINDS: LabourImportKind[] = ["daily", "monthly"];

/** The permission each layout needs: the screen it is opened from. */
export const LABOUR_IMPORT_PERMISSION: Record<LabourImportKind, string> = {
  daily: "hr-contract-attendance.edit",
  monthly: "hr-contract-attendance-monthly.edit",
};

const MAX_ROWS = 20000;

interface Column {
  header: string;
  required: boolean;
  calculated?: boolean;
  hint: string;
}

const COLUMNS: Column[] = [
  { header: "Worker Code", required: true, hint: "Code of a contract worker on the rolls that day. Leave as it is." },
  { header: "Worker Name", required: false, hint: "For your reference only — ignored on import." },
  { header: "Contractor Code", required: false, hint: "Contractor the day is booked to (code or name), one the worker works for. Blank = the day's current booking, else the worker's first contractor." },
  { header: "Date", required: true, hint: "DD-MM-YYYY. Can't be after today." },
  { header: "Status", required: false, hint: "P present · A absent · HD half day · WO weekly off · HO holiday. Blank = worked out from In and Out against the worker's shift." },
  { header: "In", required: false, hint: "Check-in, HH:mm 24-hour (09:30). Needed unless a Status is given." },
  { header: "Out", required: false, hint: "Check-out, HH:mm 24-hour (18:30). Needed unless a Status is given. Earlier than In = night shift." },
  { header: "Worked", required: false, calculated: true, hint: "Calculated from In and Out — shown for reference, ignored on import." },
  { header: "Overtime", required: false, hint: "For a P / HD day without In / Out: the overtime worked — 2:30, 2h 30m, 150m or 2.5 (hours). With In and Out it is calculated from them (time beyond the shift's length, above the contractor's minimum) and this cell is ignored." },
  { header: "Note", required: false, hint: "Up to 300 characters." },
];

const LABOUR_STATUSES = new Set(["PRESENT", "ABSENT", "HALF_DAY", "WEEKLY_OFF", "HOLIDAY"]);
const CODE_OF: Record<string, string> = { PRESENT: "P", ABSENT: "A", HALF_DAY: "HD", WEEKLY_OFF: "WO", HOLIDAY: "HO" };
const WORKING = new Set(["PRESENT", "HALF_DAY"]);

/** "9h 10m" / "20m", blank for none. */
function span(minutes: number): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/**
 * Overtime typed into the sheet, in minutes: "2:30", "2h 30m", "2h", "150m" or decimal hours "2.5".
 * "" when blank, null when it can't be read or is over 24 hours.
 */
export function parseOvertime(raw: string): number | "" | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "-" || s === "—") return "";
  let minutes: number | null = null;
  let hit: RegExpExecArray | null;
  if ((hit = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(s))) minutes = Number(hit[1]) * 60 + Number(hit[2]);
  else if ((hit = /^(\d+)\s*h(?:rs?|ours?)?\s*(?:(\d+)\s*m(?:ins?|inutes?)?)?$/.exec(s))) minutes = Number(hit[1]) * 60 + Number(hit[2] ?? 0);
  else if ((hit = /^(\d+)\s*m(?:ins?|inutes?)?$/.exec(s))) minutes = Number(hit[1]);
  else if (/^\d+(\.\d+)?$/.test(s)) minutes = Math.round(Number(s) * 60);
  return minutes !== null && minutes <= 24 * 60 ? minutes : null;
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

/** Can be marked that day: an active record, joined by then and not left (as on the screens). */
function onRolls(w: AnyDoc, date: string): boolean {
  return w.status === "ACTIVE" && !w.deletedAt && (!w.dateOfJoining || date >= dayKey(toDay(w.dateOfJoining))) && (!w.dateOfExit || date <= dayKey(toDay(w.dateOfExit)));
}

export interface LabourImportTarget {
  kind: LabourImportKind;
  year: number;
  month: number;
  /** Daily only: the one day the file is for (yyyy-mm-dd). */
  date?: string;
  /** The contractor the screen is filtered to: the template lists only its workers, and it is the default booking. */
  contractorId?: string;
  /** Rows identical to what is already saved are left out (the default); false saves them again. */
  skipDuplicates?: boolean;
}

interface DayEntry {
  date: string;
  contractorId: string;
  status: string;
  checkIn: string;
  checkOut: string;
  notes: string;
  /** Typed-in overtime (minutes) for a working day without In / Out. */
  overtimeMinutes?: number;
}

interface Plan {
  result: ImportPreviewResult;
  groups: { workerId: string; code: string; days: DayEntry[] }[];
}

const labelOf = (t: LabourImportTarget) => (t.kind === "daily" ? dmy(t.date as string) : `${String(t.month).padStart(2, "0")}-${t.year}`);

function rangeOf(t: LabourImportTarget) {
  return t.kind === "daily" ? { start: toDay(t.date as string), end: toDay(t.date as string) } : monthRange(t.year, t.month);
}

function assertNotFuture(t: LabourImportTarget, today: string) {
  if (t.kind === "daily" && (t.date as string) > today) {
    throw AppError.badRequest(`${dmy(t.date as string)} hasn't happened yet (today is ${dmy(today)}), so its attendance can't be imported.`, "IMPORT_FUTURE_DAY");
  }
  if (t.kind === "monthly" && dayKey(monthRange(t.year, t.month).start) > today) {
    throw AppError.badRequest(`${String(t.month).padStart(2, "0")}-${t.year} hasn't started yet (today is ${dmy(today)}), so its attendance can't be imported.`, "IMPORT_FUTURE_MONTH");
  }
}

/** Workers on the rolls at some point in the range (optionally one contractor's), with the live contractors they work for. */
async function workersDuring(ctx: AuthContext, start: Date, end: Date, contractorId?: string) {
  const filter: Record<string, unknown> = {
    businessId: ctx.businessId,
    deletedAt: null,
    status: "ACTIVE",
    $and: [{ $or: [{ dateOfJoining: null }, { dateOfJoining: { $lte: end } }] }, { $or: [{ dateOfExit: null }, { dateOfExit: { $gte: start } }] }],
  };
  if (contractorId) filter.contractorIds = new Types.ObjectId(contractorId);
  const workers = await ContractWorker.find(filter).sort({ workerCode: 1 }).lean<AnyDoc[]>();
  const contractors = await Contractor.find(
    { businessId: ctx.businessId, deletedAt: null, _id: { $in: [...new Set(workers.flatMap((w) => (w.contractorIds as Types.ObjectId[]).map(String)))] } },
    { contractorCode: 1, name: 1, shiftId: 1, minOvertimeMinutes: 1 }
  ).lean<AnyDoc[]>();
  return { workers, contractors: new Map(contractors.map((c) => [String(c._id), c])) };
}

/** The worker's live contractors, in their own order. */
const contractorsOf = (w: AnyDoc, contractors: Map<string, AnyDoc>) => (w.contractorIds as Types.ObjectId[]).map(String).filter((id) => contractors.has(id));

async function plan(ctx: AuthContext, t: LabourImportTarget, sheet: ParsedSheet): Promise<Plan> {
  const { start, end } = rangeOf(t);
  const days = new Set(eachDay(start, end).map(dayKey));
  const headersLower = sheet.headers.map((h) => h.trim().toLowerCase());
  const missingHeaders = ["Worker Code", "Date"].filter((h) => !headersLower.includes(h.toLowerCase()));
  if (!headersLower.includes("status") && !(headersLower.includes("in") || headersLower.includes("check in"))) missingHeaders.push("Status or In / Out");

  const rows: ImportPreviewRow[] = [];
  const errors: ImportRowError[] = [];
  const result = (): ImportPreviewResult => ({
    resource: `hr-labour-attendance-${t.kind}`,
    title: `labour attendance for ${labelOf(t)}`,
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
    const tooMany = { row: 1, message: `The file has ${sheet.rows.length} rows; the most one import takes is ${MAX_ROWS}. Split it by month or contractor.` };
    errors.push(tooMany);
    rows.push({ row: 1, values: {}, errors: [tooMany] });
    return { result: result(), groups: [] };
  }

  const tz = await businessTimeZone(ctx.businessId);
  const today = dayKey(todayIn(tz));
  assertNotFuture(t, today);
  const [{ workers, contractors }, cal, saved] = await Promise.all([
    workersDuring(ctx, start, end),
    loadCalendar(ctx.businessId, start, end),
    ContractAttendance.find(
      { businessId: ctx.businessId, date: { $gte: start, $lte: end } },
      { workerId: 1, contractorId: 1, date: 1, status: 1, checkIn: 1, checkOut: 1, notes: 1, overtimeMinutes: 1 }
    ).lean<AnyDoc[]>(),
  ]);
  const savedDays = new Map(saved.map((r) => [`${r.workerId}:${dayKey(toDay(r.date))}`, r]));
  const byCode = new Map<string, AnyDoc>(workers.map((w) => [String(w.workerCode).toUpperCase(), w]));
  const contractorByKey = new Map<string, string>();
  for (const [id, c] of contractors) {
    contractorByKey.set(String(c.name).trim().toUpperCase(), id);
    if (c.contractorCode) contractorByKey.set(String(c.contractorCode).toUpperCase(), id);
  }

  const groups = new Map<string, Plan["groups"][number]>();
  const rowsOf = new Map<string, ImportPreviewRow[]>();
  const seen = new Set<string>();

  for (const line of sheet.rows) {
    const get = cellReader(line.cells);
    const row: ImportPreviewRow = { row: line.rowNumber, values: {}, errors: [] };
    const fail = (message: string, column?: string) => row.errors.push({ row: line.rowNumber, column, message });
    rows.push(row);

    const code = get("Worker Code").toUpperCase();
    const worker = code ? byCode.get(code) : undefined;
    if (!code) fail("Worker Code is required", "Worker Code");
    else if (!worker) fail(`No contract worker ${code} was on the rolls in this period`, "Worker Code");

    const dateCell = get("Date");
    const date = dateCell ? parseDay(dateCell) : undefined;
    if (!dateCell) fail("Date is required", "Date");
    else if (!date) fail("Not a date — use DD-MM-YYYY, e.g. 01-12-2026", "Date");
    else if (t.kind === "daily" && date !== t.date) fail(`This import is for ${dmy(t.date as string)} only — this row is ${dmy(date)}`, "Date");
    else if (!days.has(date)) fail(`${dmy(date)} is outside the month you chose`, "Date");
    else if (date > today) fail(`${dmy(date)} is after today (${dmy(today)}) — attendance can't be imported for a day that hasn't happened yet`, "Date");
    else if (worker && !onRolls(worker, date)) fail(`${worker.workerCode} was not on the rolls on ${dmy(date)}`, "Date");
    row.values = { Worker: worker ? `${worker.workerCode} ${worker.name}` : code, Date: date ? dmy(date) : dateCell };
    if (!worker || !date) continue;

    const key = String(worker._id);
    const dup = `${key}:${date}`;
    if (seen.has(dup)) fail(`${worker.workerCode} already has a row for ${dmy(date)} in this file`, "Date");
    seen.add(dup);

    // The contractor: the one named, else the day's booking, else the screen's contractor, else the worker's first.
    const own = contractorsOf(worker, contractors);
    const was = savedDays.get(dup);
    const contractorCell = get("Contractor Code", "Contractor");
    let contractorId: string | undefined;
    if (contractorCell) {
      contractorId = contractorByKey.get(contractorCell.toUpperCase());
      if (!contractorId) fail(`No contractor ${contractorCell} that ${worker.workerCode} works for`, "Contractor Code");
    } else {
      contractorId = was ? String(was.contractorId) : t.contractorId && own.includes(t.contractorId) ? t.contractorId : own[0];
      if (!contractorId) fail(`${worker.workerCode} works for no active contractor`, "Contractor Code");
    }

    const statusCell = get("Status");
    const checkIn = parseClock(get("In", "Check In"));
    const checkOut = parseClock(get("Out", "Check Out"));
    const otCell = parseOvertime(get("Overtime", "OT", "OT Hours", "Overtime Hours"));
    let status = readStatus(statusCell);
    if (status === null || (status && !LABOUR_STATUSES.has(status))) fail("Use P, A, HD, WO or HO (or Present, Absent, Half day, Weekly off, Holiday)", "Status");
    if (checkIn === null) fail("Not a time — use HH:mm, e.g. 09:30", "In");
    if (checkOut === null) fail("Not a time — use HH:mm, e.g. 18:30", "Out");
    if (otCell === null) fail("Not an overtime — use 2:30, 2h 30m, 150m or 2.5 (hours), at most 24 hours", "Overtime");
    if (row.errors.length > 0 || !contractorId) continue;

    if (status === undefined && checkIn === "" && checkOut === "") {
      if (typeof otCell === "number" && otCell > 0) fail("Give a Status (P or HD) for the day the overtime was worked", "Status");
      else row.summary = "Blank — left as it is";
      continue;
    }
    if (status === undefined && (checkIn === "" || checkOut === "")) {
      fail("Give both In and Out, or a Status", checkIn === "" ? "In" : "Out");
      continue;
    }

    const contractor = contractors.get(contractorId);
    if (!contractor) {
      fail(`${worker.workerCode} works for no active contractor of that name — give a Contractor Code`, "Contractor Code");
      continue;
    }
    const shift = workerShift(cal, worker, contractor);
    let derived = false;
    if (status === undefined) {
      status = statusFromHours(shift, computeTimes(shift, checkIn as string, checkOut as string).workedMinutes);
      derived = true;
    }
    const st = status as string;
    const working = WORKING.has(st);
    const inT = working ? (checkIn as string) : "";
    const outT = working ? (checkOut as string) : "";
    const notes = get("Note", "Notes").slice(0, 300);
    // Typed-in overtime counts only on a working day without In / Out; with both times it is calculated.
    const timed = Boolean(inT && outT);
    if (!working && typeof otCell === "number" && otCell > 0) {
      fail(`Overtime can only be given for a P or HD day, not ${CODE_OF[st] ?? st}`, "Overtime");
      continue;
    }
    const typedOt = working && !timed && typeof otCell === "number" ? otCell : undefined;
    const times = working && timed ? dayOvertimeMinutes(shift, inT, outT, Number(contractor.minOvertimeMinutes ?? 0)) : null;
    const overtime = typedOt ?? times?.overtimeMinutes ?? 0;

    if (
      was &&
      t.skipDuplicates !== false &&
      String(was.contractorId) === contractorId &&
      was.status === st &&
      (was.checkIn ?? "") === inT &&
      (was.checkOut ?? "") === outT &&
      (was.notes ?? "") === notes &&
      (was.overtimeMinutes ?? 0) === overtime
    ) {
      row.duplicate = true;
      row.summary = `Already saved the same — ${CODE_OF[st] ?? st}${inT ? ` ${inT}–${outT}` : ""}${overtime ? ` · OT ${span(overtime)}` : ""}`;
      continue;
    }
    // A day already booked to a contractor they have left may stay there (as on the monthly sheet), nowhere else.
    const allowed = own.includes(contractorId) || (t.kind === "monthly" && was && String(was.contractorId) === contractorId);
    if (!allowed) {
      fail(`${worker.workerCode} does not work for ${contractor?.name ?? contractorCell}`, "Contractor Code");
      continue;
    }

    row.summary = [
      `${CODE_OF[st] ?? st}${derived ? " (from the hours)" : ""}`,
      own.length > 1 || contractorCell ? String(contractor.name) : "",
      inT || outT ? `${inT || "—"}–${outT || "—"}` : "",
      times?.workedMinutes ? `worked ${span(times.workedMinutes)}` : "",
      overtime ? `OT ${span(overtime)}${typedOt !== undefined ? " (as given)" : ""}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    if (was) row.summary = `Replaces ${CODE_OF[was.status as string] ?? was.status}${was.checkIn ? ` ${was.checkIn}–${was.checkOut ?? ""}` : ""} → ${row.summary}`;

    const group = groups.get(key) ?? { workerId: key, code: worker.workerCode as string, days: [] };
    groups.set(key, group);
    rowsOf.set(key, [...(rowsOf.get(key) ?? []), row]);
    group.days.push({ date, contractorId, status: st, checkIn: inT, checkOut: outT, notes, ...(typedOt !== undefined ? { overtimeMinutes: typedOt } : {}) });
  }

  // The same checks as a save (rolls, contractor, payroll lock), nothing written.
  const clean = [...groups.values()].filter((g) => g.days.length > 0 && !(rowsOf.get(g.workerId) ?? []).some((r) => r.errors.length > 0));
  if (t.kind === "daily") {
    if (clean.length > 0) {
      try {
        await saveLabourSheet(ctx, dailyInput(t, clean), { dryRun: true });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        const first = rows.find((r) => r.errors.length === 0) ?? rows[0];
        first.errors.push({ row: first.row, message: err.message });
      }
    }
  } else {
    for (const g of clean) {
      const own = rowsOf.get(g.workerId) ?? [];
      try {
        await saveLabourMonth(ctx, monthInput(t, g), { dryRun: true });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        own[0].errors.push({ row: own[0].row, message: `${g.code}: ${err.message}` });
      }
    }
  }

  return { result: result(), groups: [...groups.values()].filter((g) => g.days.length > 0) };
}

const dailyInput = (t: LabourImportTarget, groups: Plan["groups"]) => ({
  date: t.date as string,
  rows: groups.map((g) => {
    const { contractorId, status, checkIn, checkOut, notes, overtimeMinutes } = g.days[0];
    return { workerId: g.workerId, contractorId, status: status as never, checkIn, checkOut, notes, overtimeMinutes };
  }),
});

const monthInput = (t: LabourImportTarget, g: Plan["groups"][number]) => ({
  workerId: g.workerId,
  year: t.year,
  month: t.month,
  rows: g.days.map(({ date, contractorId, status, checkIn, checkOut, notes, overtimeMinutes }) => ({ date, contractorId, status: status as never, checkIn, checkOut, notes, overtimeMinutes })),
});

export async function previewLabourAttendanceImport(ctx: AuthContext, target: LabourImportTarget, sheet: ParsedSheet) {
  return (await plan(ctx, target, sheet)).result;
}

export interface LabourImportOutcome {
  workers: number;
  days: number;
  /** Workers (monthly) or the whole day (daily) sent to approval instead of being saved. */
  held: number;
  pendingApproval: boolean;
  message: string;
}

/** Saves a clean file. Each save goes through its approval scheme (daily or monthly labour attendance), if there is one. */
export async function commitLabourAttendanceImport(ctx: AuthContext, target: LabourImportTarget, sheet: ParsedSheet): Promise<LabourImportOutcome> {
  const { result, groups } = await plan(ctx, target, sheet);
  if (result.missingHeaders.length > 0 || result.errors.length > 0 || result.errorRows > 0) {
    throw AppError.badRequest(`Cannot import: ${result.errorRows || result.errors.length} problem(s) in the file. Fix them and upload again — nothing has been saved.`, "IMPORT_HAS_ERRORS");
  }
  let saved = 0;
  let held = 0;
  let workers = 0;
  if (target.kind === "daily") {
    if (groups.length > 0) {
      const res = await saveLabourSheet(ctx, dailyInput(target, groups));
      if (isHeld(res)) held = 1;
      else {
        workers = res.saved;
        saved = res.saved;
      }
    }
  } else {
    for (const g of groups) {
      const res = await saveLabourMonth(ctx, monthInput(target, g));
      if (isHeld(res)) held += 1;
      else {
        workers += 1;
        saved += res.saved;
      }
    }
  }
  const parts = [`Saved ${saved} day(s) for ${workers} worker(s)`];
  if (held > 0) parts.push(target.kind === "daily" ? "the day was sent for approval" : `${held} worker(s) sent for approval`);
  return { workers, days: saved, held, pendingApproval: held > 0, message: parts.join(", ") };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Every worker on the rolls (the screen's contractor's, if filtered) × every day the file covers up to today,
 * filled with what is already saved. Unsaved weekly offs and holidays are suggested (WO / HO); unsaved working
 * days stay blank, because a day left unmarked is not paid and must not be guessed as present.
 */
export async function labourAttendanceImportTemplate(ctx: AuthContext, t: LabourImportTarget, format: "xlsx" | "csv") {
  const { start, end } = rangeOf(t);
  const tz = await businessTimeZone(ctx.businessId);
  const today = dayKey(todayIn(tz));
  assertNotFuture(t, today);
  const [{ workers, contractors }, cal] = await Promise.all([workersDuring(ctx, start, end, t.contractorId), loadCalendar(ctx.businessId, start, end)]);
  const days = eachDay(start, end).filter((d) => dayKey(d) <= today);
  const records = await ContractAttendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, workerId: { $in: workers.map((w) => w._id) } }).lean<AnyDoc[]>();
  const saved = new Map(records.map((r) => [`${r.workerId}:${dayKey(toDay(r.date))}`, r]));
  const bookedTo = await Contractor.find({ businessId: ctx.businessId, _id: { $in: [...new Set(records.map((r) => String(r.contractorId)))] } }, { contractorCode: 1, name: 1 }).lean<AnyDoc[]>();
  const codeOf = new Map([...bookedTo, ...contractors.values()].map((c) => [String(c._id), String(c.contractorCode || c.name)]));

  const rows: string[][] = [];
  for (const w of workers) {
    const own = contractorsOf(w, contractors);
    if (own.length === 0) continue;
    const defaultContractor = t.contractorId && own.includes(t.contractorId) ? t.contractorId : own[0];
    const shift = workerShift(cal, w, contractors.get(defaultContractor));
    for (const d of days) {
      const k = dayKey(d);
      const rec = saved.get(`${w._id}:${k}`);
      if (rec) {
        rows.push([
          w.workerCode,
          w.name,
          codeOf.get(String(rec.contractorId)) ?? "",
          dmy(k),
          CODE_OF[rec.status as string] ?? "",
          rec.checkIn ?? "",
          rec.checkOut ?? "",
          span(rec.workedMinutes ?? 0),
          span(rec.overtimeMinutes ?? 0),
          rec.notes ?? "",
        ]);
      } else if (onRolls(w, k)) {
        const kind = dayKind(cal, shift, d);
        rows.push([w.workerCode, w.name, codeOf.get(defaultContractor) ?? "", dmy(k), kind === "HOLIDAY" ? "HO" : kind === "WEEKLY_OFF" ? "WO" : "", "", "", "", "", ""]);
      }
    }
  }

  const filename = `labour-attendance-${labelOf(t)}-import-template`;
  if (format === "csv") {
    const text = [COLUMNS.map((c) => csvCell(c.header)).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
    return { buffer: Buffer.from(`﻿${text}\r\n`, "utf8"), filename: `${filename}.csv`, contentType: "text/csv; charset=utf-8" };
  }

  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `Labour attendance — ${labelOf(t)} import template`;
  info.getCell("A1").font = { bold: true, size: 14 };
  const lines = [
    "One row per worker per day. Keep the header row exactly as it is — columns are matched by header name.",
    "Rows are filled with what is already saved. Weekly offs and holidays are suggested; other days are blank — only marked days are paid, so fill in P / A / HD or the In / Out times.",
    "Status blank: it is worked out from In and Out against the worker's shift. A row with nothing in Status, In and Out is left as it is.",
    "Overtime: for a P / HD day without In / Out, type the overtime worked (2:30, 2h 30m, 150m or 2.5 hours); it is saved as given. With In and Out it is calculated and this cell is ignored.",
    "Contractor Code: the contractor the day is booked to; it must be one the worker works for.",
    "Worked is calculated from In / Out and is ignored on import. Days in an approved labour payroll can't be changed.",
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
  COLUMNS.forEach((_, i) => (data.getColumn(i + 1).numFmt = "@"));
  rows.forEach((r) => data.addRow(r));
  const statusCol = COLUMNS.findIndex((c) => c.header === "Status") + 1;
  for (let r = 2; r <= rows.length + 200; r++) {
    data.getCell(r, statusCol).dataValidation = { type: "list", allowBlank: true, showErrorMessage: false, formulae: ['"P,A,HD,WO,HO"'] };
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `${filename}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}
