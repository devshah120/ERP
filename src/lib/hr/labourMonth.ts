import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { Contractor, ContractWorker, ContractAttendance } from "@/models/contractLabour";
import type { AuthContext } from "@/lib/auth/context";
import { holdUnderFirstActive } from "@/lib/approvals/service";
import { toDay, dayKey, eachDay, monthRange, todayIn, loadCalendar, dayKind, holidaysFor, type DayKind, type HrCalendar } from "./calendar";
import { hoursOf, labourDayFields, labourDayOp, shiftLengthMinutes, workerShift } from "./contractLabour";
import { assertLabourDaysOpen, labourLockKey, labourLocks } from "./labourLocks";
import type { ApprovedRun } from "./attendance";
import { businessTimeZone, objectId, type AnyDoc } from "./common";
import { monthPaidOffDays } from "./labourSandwich";

/*
 * Contract workers' attendance by the month: one worker's whole month marked
 * in one go, and the register (muster roll) of every worker. Both count days
 * the way the wages do (overtimeReport): only recorded days are paid, so a day
 * nobody marked is unpaid, unlike an employee's.
 */

/* ------------------------------------------------------------------ */
/* Pure rules                                                          */
/* ------------------------------------------------------------------ */

export interface LabourMonthSummary {
  present: number;
  halfDays: number;
  absent: number;
  weeklyOffs: number;
  holidays: number;
  /** Working days up to today with nothing recorded: not paid. */
  unmarked: number;
  /** Days booked to a contractor other than the one asked for; in none of the other figures. */
  otherContractor: number;
  /** Weekly offs / holidays the contractor pays (its terms and sandwich rule, labourSandwich.ts). */
  paidOffDays: number;
  /** Present days plus half of each half day, plus paid off days, as the wages count them. */
  payableDays: number;
  overtimeMinutes: number;
}

export interface LabourMonthDay {
  kind: DayKind;
  /** On the rolls that day (joined, not left, record active). */
  onRolls: boolean;
  /** After today: not expected to be marked yet. */
  future: boolean;
  record?: { status: string; contractorId?: unknown; overtimeMinutes?: number } | null;
}

const CODES: Record<string, string> = { PRESENT: "P", HALF_DAY: "HD", ABSENT: "A", WEEKLY_OFF: "WO", HOLIDAY: "H" };

/**
 * A worker's day codes and totals for a month. With `contractorId`, only days
 * booked to that contractor count; the rest show as "OC". A recorded day counts
 * even when the worker is off the rolls by then, because it is still paid.
 */
export function summarizeLabourMonth(
  days: LabourMonthDay[],
  contractorId?: string,
  /** The worker's paid off days this month by contractor (monthPaidOffDays). */
  paidOff?: Map<string, number>
): { codes: string[]; summary: LabourMonthSummary } {
  const s: LabourMonthSummary = { present: 0, halfDays: 0, absent: 0, weeklyOffs: 0, holidays: 0, unmarked: 0, otherContractor: 0, paidOffDays: 0, payableDays: 0, overtimeMinutes: 0 };
  const codes = days.map((d) => {
    if (d.record && contractorId && String(d.record.contractorId) !== contractorId) {
      s.otherContractor += 1;
      return "OC";
    }
    if (!d.record && !d.onRolls) return "";
    const status = d.record?.status ?? (d.kind === "WORKING" ? "" : d.kind);
    s.overtimeMinutes += d.record?.overtimeMinutes ?? 0;
    if (status === "PRESENT") s.present += 1;
    else if (status === "HALF_DAY") s.halfDays += 1;
    else if (status === "ABSENT") s.absent += 1;
    else if (status === "WEEKLY_OFF") s.weeklyOffs += 1;
    else if (status === "HOLIDAY") s.holidays += 1;
    else if (d.future) return "";
    else s.unmarked += 1;
    return CODES[status] ?? "-";
  });
  for (const [c, n] of paidOff ?? []) if (!contractorId || c === contractorId) s.paidOffDays += n;
  s.payableDays = s.present + s.halfDays / 2 + s.paidOffDays;
  return { codes, summary: s };
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

interface MonthWorker {
  doc: AnyDoc;
  /** Contractors they can be booked to now. */
  current: string[];
  /** Those, plus any they are booked to this month (they may have moved since). */
  contractorIds: string[];
}

/**
 * The month's workers: everyone on the rolls at some point in it, and anyone
 * with a day recorded in it even if they have left or been deactivated since
 * (those days are still paid).
 */
async function workersDuring(ctx: AuthContext, start: Date, end: Date) {
  const pairs = await ContractAttendance.aggregate<{ _id: { w: Types.ObjectId; c: Types.ObjectId } }>([
    { $match: { businessId: ctx.businessId, date: { $gte: start, $lte: end } } },
    { $group: { _id: { w: "$workerId", c: "$contractorId" } } },
  ]);
  const booked = new Map<string, string[]>();
  for (const { _id } of pairs) booked.set(String(_id.w), [...(booked.get(String(_id.w)) ?? []), String(_id.c)]);

  const docs = await ContractWorker.find({
    businessId: ctx.businessId,
    $or: [
      { _id: { $in: [...booked.keys()].map((id) => new Types.ObjectId(id)) } },
      {
        deletedAt: null,
        status: "ACTIVE",
        $and: [{ $or: [{ dateOfJoining: null }, { dateOfJoining: { $lte: end } }] }, { $or: [{ dateOfExit: null }, { dateOfExit: { $gte: start } }] }],
      },
    ],
  })
    .sort({ workerCode: 1 })
    .lean<AnyDoc[]>();
  const ids = new Set([...docs.flatMap((w) => (w.contractorIds as Types.ObjectId[]).map(String)), ...[...booked.values()].flat()]);
  const rows = await Contractor.find(
    { businessId: ctx.businessId, _id: { $in: [...ids] } },
    { contractorCode: 1, name: 1, shiftId: 1, minOvertimeMinutes: 1, deletedAt: 1 }
  )
    .sort({ name: 1 })
    .lean<AnyDoc[]>();
  const contractors = new Map(rows.map((c) => [String(c._id), c]));

  const workers: MonthWorker[] = docs
    .map((doc) => {
      const current = (doc.contractorIds as Types.ObjectId[]).map(String).filter((id) => contractors.has(id) && !contractors.get(id).deletedAt);
      const contractorIds = [...new Set([...current, ...(booked.get(String(doc._id)) ?? []).filter((id) => contractors.has(id))])];
      return { doc, current, contractorIds };
    })
    .filter((w) => w.contractorIds.length > 0);
  const used = new Set(workers.flatMap((w) => w.contractorIds));
  return {
    workers,
    contractors,
    contractorOptions: rows.filter((c) => used.has(String(c._id))).map((c) => ({ id: String(c._id), code: c.contractorCode as string, name: c.name as string })),
  };
}

const isActive = (w: AnyDoc) => w.status === "ACTIVE" && !w.deletedAt;

/** Whether the worker can be marked on a day: an active record, joined by then and not left. */
function onRolls(w: AnyDoc, d: Date): boolean {
  return isActive(w) && (!w.dateOfJoining || d >= toDay(w.dateOfJoining)) && (!w.dateOfExit || d <= toDay(w.dateOfExit));
}

/** Each day of the month for one worker; unrecorded days follow `defaultContractor`'s shift. */
function monthDays(
  cal: HrCalendar,
  worker: AnyDoc,
  contractors: Map<string, AnyDoc>,
  defaultContractor: string,
  days: Date[],
  records: Map<string, AnyDoc>,
  today: Date
) {
  const shifts = new Map<string, ReturnType<typeof workerShift>>();
  const shiftOf = (id: string) => shifts.get(id) ?? shifts.set(id, workerShift(cal, worker, contractors.get(id))).get(id)!;
  return days.map((date) => {
    const record = records.get(dayKey(date)) ?? null;
    const kind = dayKind(cal, shiftOf(record ? String(record.contractorId) : defaultContractor), date);
    return { date, kind, onRolls: onRolls(worker, date), future: date > today, record };
  });
}

/* ------------------------------------------------------------------ */
/* One worker, whole month                                             */
/* ------------------------------------------------------------------ */

const yearField = z.coerce.number().int().min(2000).max(2100);
const monthField = z.coerce.number().int().min(1).max(12);
const optionalId = (message: string) => z.string().trim().regex(/^([a-f\d]{24})?$/i, message).optional();

export const labourMonthQuery = z.object({
  workerId: optionalId("Choose a valid worker"),
  contractorId: optionalId("Choose a valid contractor"),
  year: yearField,
  month: monthField,
});

/**
 * One worker's month, day by day, and the month's workers to choose from
 * (`contractorId` narrows that list to one contractor's).
 */
export async function labourMonthSheet(ctx: AuthContext, q: z.infer<typeof labourMonthQuery>) {
  const { start, end } = monthRange(q.year, q.month);
  const { workers, contractors, contractorOptions } = await workersDuring(ctx, start, end);
  const listed = q.contractorId ? workers.filter((w) => w.contractorIds.includes(q.contractorId!)) : workers;
  const base = {
    year: q.year,
    month: q.month,
    contractors: contractorOptions,
    workers: listed.map((w) => ({ id: String(w.doc._id), name: w.doc.name as string, code: w.doc.workerCode as string })),
  };
  const found = q.workerId ? listed.find((w) => String(w.doc._id) === q.workerId) : undefined;
  if (!found) return { ...base, worker: null, days: [], summary: null };

  const worker = found.doc;
  const [cal, rows, tz, locks] = await Promise.all([
    loadCalendar(ctx.businessId, start, end),
    ContractAttendance.find({ businessId: ctx.businessId, workerId: worker._id, date: { $gte: start, $lte: end } }).lean<AnyDoc[]>(),
    businessTimeZone(ctx.businessId),
    labourLocks(ctx.businessId, [{ year: q.year, month: q.month }]),
  ]);
  const lockOf = (id: string) => locks.get(labourLockKey(id, q.year, q.month))?.runNumber ?? null;
  const records = new Map(rows.map((r) => [dayKey(toDay(r.date)), r]));
  const defaultContractor = q.contractorId && found.current.includes(q.contractorId) ? q.contractorId : found.current[0] ?? found.contractorIds[0];
  const days = monthDays(cal, worker, contractors, defaultContractor, eachDay(start, end), records, todayIn(tz));
  const holidays = holidaysFor(cal);

  return {
    ...base,
    worker: {
      id: String(worker._id),
      name: worker.name as string,
      code: worker.workerCode as string,
      phone: (worker.phone as string) ?? "",
      active: isActive(worker),
      contractors: found.contractorIds.map((id) => {
        const c = contractors.get(id)!;
        const shift = workerShift(cal, worker, c);
        return {
          id,
          name: c.name as string,
          code: c.contractorCode as string,
          /** False: they no longer work for this contractor, so only days already booked to it can stay there. */
          current: found.current.includes(id),
          minOvertimeMinutes: Number(c.minOvertimeMinutes ?? 0),
          shift: { name: shift.name, startTime: shift.startTime, endTime: shift.endTime, lengthMinutes: shiftLengthMinutes(shift) },
        };
      }),
    },
    days: days.map((d) => ({
      date: dayKey(d.date),
      weekday: d.date.getUTCDay(),
      dayKind: d.kind,
      holiday: holidays.get(dayKey(d.date)) ?? null,
      onRolls: d.onRolls,
      future: d.future,
      /** The approved labour payroll that freezes this day, if any. */
      lockedBy: d.record ? lockOf(String(d.record.contractorId)) : found.current.length > 0 && found.current.every(lockOf) ? lockOf(defaultContractor) : null,
      suggested: d.kind === "WORKING" ? "PRESENT" : d.kind,
      contractorId: d.record ? String(d.record.contractorId) : defaultContractor,
      record: d.record
        ? {
            status: d.record.status as string,
            checkIn: (d.record.checkIn as string) ?? "",
            checkOut: (d.record.checkOut as string) ?? "",
            workedMinutes: (d.record.workedMinutes as number) ?? 0,
            overtimeMinutes: (d.record.overtimeMinutes as number) ?? 0,
            notes: (d.record.notes as string) ?? "",
          }
        : null,
    })),
    summary: summarizeLabourMonth(days, undefined, (await monthPaidOffDays(ctx.businessId, [worker], start, end)).get(String(worker._id))).summary,
  };
}

export const saveLabourMonthSchema = z.object({
  workerId: objectId,
  year: yearField,
  month: monthField,
  rows: z
    .array(z.object({ date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-mm-dd"), ...labourDayFields }))
    .min(1, "Nothing to save")
    .max(31),
});

/**
 * Saves the days changed on the month sheet. Days outside the month or when
 * the worker was not on the rolls are refused, and each day must be booked to
 * a contractor they work for (or the one it is already booked to).
 * `dryRun` runs every check and writes nothing (the import preview).
 */
export async function saveLabourMonth(ctx: AuthContext, input: z.infer<typeof saveLabourMonthSchema>, opts: ApprovedRun & { dryRun?: boolean } = {}) {
  const { start, end } = monthRange(input.year, input.month);
  const worker = await ContractWorker.findOne({ _id: input.workerId, businessId: ctx.businessId, deletedAt: null }).lean<AnyDoc>();
  if (!worker) throw AppError.notFound("Worker not found");
  const dates = input.rows.map((r) => toDay(r.date));
  if (new Set(dates.map(dayKey)).size !== dates.length) throw AppError.badRequest("A day is listed twice", "DUPLICATE_DAY");
  if (dates.some((d) => d < start || d > end)) throw AppError.badRequest("Every day must be in the chosen month", "OUTSIDE_MONTH");
  if (dates.some((d) => !onRolls(worker, d))) throw AppError.badRequest(`${worker.name} was not on the rolls on some of these days`, "WORKER_NOT_ACTIVE");

  const [cal, existing, contractorRows] = await Promise.all([
    loadCalendar(ctx.businessId, start, end),
    ContractAttendance.find({ businessId: ctx.businessId, workerId: worker._id, date: { $in: dates } }, { date: 1, contractorId: 1 }).lean<AnyDoc[]>(),
    Contractor.find(
      { businessId: ctx.businessId, _id: { $in: [...new Set(input.rows.map((r) => r.contractorId))] } },
      { name: 1, shiftId: 1, minOvertimeMinutes: 1, deletedAt: 1 }
    ).lean<AnyDoc[]>(),
  ]);
  const contractors = new Map(contractorRows.map((c) => [String(c._id), c]));
  const bookedTo = new Map(existing.map((r) => [dayKey(toDay(r.date)), String(r.contractorId)]));
  const own = new Set((worker.contractorIds as Types.ObjectId[]).map(String));

  let overtimeMinutes = 0;
  const statuses = new Map<string, number>();
  const ops = input.rows.map((row, i) => {
    const contractor = contractors.get(row.contractorId);
    const allowed = contractor && ((own.has(row.contractorId) && !contractor.deletedAt) || bookedTo.get(row.date) === row.contractorId);
    if (!allowed) throw AppError.badRequest(`${worker.name} does not work under the contractor chosen for ${row.date}`, "WORKER_NOT_UNDER_CONTRACTOR");
    const day = labourDayOp(ctx, cal, worker, contractor, dates[i], row);
    overtimeMinutes += day.overtimeMinutes;
    statuses.set(row.status, (statuses.get(row.status) ?? 0) + 1);
    return day.op;
  });

  await assertLabourDaysOpen(ctx.businessId, [
    ...existing.map((r) => ({ contractorId: r.contractorId, date: toDay(r.date) })),
    ...input.rows.map((r, i) => ({ contractorId: r.contractorId, date: dates[i] })),
  ]);
  if (opts.dryRun) return { saved: ops.length };

  const monthKey = `${input.year}-${String(input.month).padStart(2, "0")}`;
  if (!opts.approved) {
    // Without a scheme of its own it goes by the daily sheet's, so a month can't be used to get round it.
    const held = await holdUnderFirstActive(ctx, ["hr-labour-attendance-monthly", "hr-labour-attendance"], {
      targetKey: `labour-attendance-month:${worker._id}:${monthKey}`,
      recordId: worker._id,
      number: worker.workerCode,
      summary: `${worker.workerCode} ${worker.name}: ${ops.length} day(s) of ${monthKey}, ${hoursOf(overtimeMinutes)} h overtime`,
      details: [
        { label: "Worker", value: `${worker.workerCode} ${worker.name}` },
        { label: "Month", value: monthKey },
        { label: "Days", value: String(ops.length) },
        ...[...statuses].map(([s, n]) => ({ label: s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " "), value: String(n) })),
        { label: "Overtime", value: `${hoursOf(overtimeMinutes)} hours` },
      ],
      payload: input,
    });
    if (held) return held;
  }
  await ContractAttendance.bulkWrite(ops);

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.contract-attendance",
    documentType: "Contract labour attendance",
    documentId: worker._id,
    newValue: { worker: worker.workerCode, month: monthKey, saved: ops.length, overtimeMinutes },
  });
  return { saved: ops.length };
}

/* ------------------------------------------------------------------ */
/* Register                                                            */
/* ------------------------------------------------------------------ */

/**
 * Month grid of day codes per worker. With a contractor, its workers with only
 * the days booked to it counted, so the totals agree with its overtime and
 * wages for the month.
 */
export async function labourRegister(ctx: AuthContext, year: number, month: number, contractorId?: string) {
  if (contractorId && !Types.ObjectId.isValid(contractorId)) throw AppError.badRequest("Choose a valid contractor", "BAD_CONTRACTOR");
  const { start, end } = monthRange(year, month);
  const days = eachDay(start, end);
  const { workers, contractors, contractorOptions } = await workersDuring(ctx, start, end);
  const listed = contractorId ? workers.filter((w) => w.contractorIds.includes(contractorId)) : workers;
  const [cal, records, tz, paidOff] = await Promise.all([
    loadCalendar(ctx.businessId, start, end),
    ContractAttendance.find(
      { businessId: ctx.businessId, date: { $gte: start, $lte: end }, workerId: { $in: listed.map((w) => w.doc._id) } },
      { workerId: 1, contractorId: 1, date: 1, status: 1, overtimeMinutes: 1 }
    ).lean<AnyDoc[]>(),
    businessTimeZone(ctx.businessId),
    monthPaidOffDays(ctx.businessId, listed.map((w) => w.doc), start, end),
  ]);
  const today = todayIn(tz);
  const byWorker = new Map<string, Map<string, AnyDoc>>();
  for (const r of records) {
    const k = String(r.workerId);
    if (!byWorker.has(k)) byWorker.set(k, new Map());
    byWorker.get(k)!.set(dayKey(toDay(r.date)), r);
  }

  const rows = listed.map((w) => {
    const id = String(w.doc._id);
    const defaultContractor = contractorId ?? w.current[0] ?? w.contractorIds[0];
    const { codes, summary } = summarizeLabourMonth(monthDays(cal, w.doc, contractors, defaultContractor, days, byWorker.get(id) ?? new Map(), today), contractorId, paidOff.get(id));
    return {
      workerId: id,
      workerCode: w.doc.workerCode as string,
      name: w.doc.name as string,
      contractors: w.contractorIds.map((c) => contractors.get(c)!.name as string).join(", "),
      codes,
      summary,
      overtimeHours: hoursOf(summary.overtimeMinutes),
    };
  });
  const sum = (k: keyof LabourMonthSummary) => rows.reduce((t, r) => t + r.summary[k], 0);
  const holidays = holidaysFor(cal);

  return {
    year,
    month,
    contractors: contractorOptions,
    days: days.map((d) => ({ date: dayKey(d), day: d.getUTCDate(), weekday: d.getUTCDay(), holiday: holidays.get(dayKey(d)) ?? null })),
    rows,
    totals: {
      present: sum("present"),
      halfDays: sum("halfDays"),
      absent: sum("absent"),
      unmarked: sum("unmarked"),
      paidOffDays: sum("paidOffDays"),
      payableDays: sum("payableDays"),
      overtimeHours: hoursOf(sum("overtimeMinutes")),
    },
  };
}
