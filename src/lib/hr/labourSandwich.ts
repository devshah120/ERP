import type { Types } from "mongoose";
import { Contractor, ContractAttendance } from "@/models/contractLabour";
import { toDay, dayKey, eachDay, addDays, todayIn, loadCalendar, dayKind, type DayKind, type HrCalendar } from "./calendar";
import { workerShift } from "./contractLabour";
import { offRuns, SANDWICH_LOOKBACK_DAYS, type SandwichState } from "./sandwich";
import { businessTimeZone, type AnyDoc } from "./common";

/*
 * Paid weekly offs and holidays for contract labour, and the sandwich rule that withholds them.
 * A contract worker is paid for the days they work; a contractor may also pay their weekly offs
 * and holidays (`Contractor.weeklyOffPaid` / `holidayPaid`) to workers who worked in the month.
 * Its `sandwichRule` withholds such a day when the working day just before the run of off days and
 * the one just after were both missed (BOTH_SIDES), or either was (EITHER_SIDE). Missed = absent,
 * unmarked (unpaid, as everywhere in contract labour) or off the rolls; a day still to come is not
 * judged. The week before the month is read for a run at its start; at its end only its own days
 * count, so a month's wages never change once it is over.
 *
 * overtimeReport (the wages), the labour register and the month sheet all count them from here.
 */

export interface LabourOffTerms {
  weeklyOffPaid: boolean;
  holidayPaid: boolean;
  sandwichRule: "NONE" | "BOTH_SIDES" | "EITHER_SIDE";
}

export function offTermsOf(c: AnyDoc | undefined): LabourOffTerms {
  const rule = c?.sandwichRule;
  return {
    weeklyOffPaid: c?.weeklyOffPaid === true,
    holidayPaid: c?.holidayPaid === true,
    sandwichRule: rule === "BOTH_SIDES" || rule === "EITHER_SIDE" ? rule : "NONE",
  };
}

export const paysOffDays = (t: LabourOffTerms) => t.weeklyOffPaid || t.holidayPaid;

/** One day of a worker, as the rule reads it. */
export interface LabourOffDay {
  kind: DayKind;
  onRolls: boolean;
  /** After today: not judged yet. */
  future: boolean;
  record?: { status: string; contractorId?: unknown } | null;
}

const WORKED = new Set(["PRESENT", "HALF_DAY"]);

/**
 * The paid off days of one worker: day index (into `days`, from `lead` on; the first `lead` days are
 * the week before the month) → the contractor paying it. A recorded off day belongs to its contractor;
 * an unrecorded one to the contractor of the nearest recorded day before it, else after it, else
 * `defaultContractor`. Nothing is paid to a worker who worked no day of the month.
 */
export function paidOffDays(days: LabourOffDay[], lead: number, termsOf: (contractorId: string) => LabourOffTerms, defaultContractor: string): Map<number, string> {
  const paid = new Map<number, string>();
  if (!days.slice(lead).some((d) => d.record && WORKED.has(d.record.status))) return paid;

  const offKind = (d: LabourOffDay): DayKind | null => {
    if (d.record) return d.record.status === "WEEKLY_OFF" || d.record.status === "HOLIDAY" ? (d.record.status as DayKind) : null;
    return d.onRolls && d.kind !== "WORKING" ? d.kind : null;
  };
  const states: SandwichState[] = days.map((d) => {
    if (offKind(d)) return "OFF";
    if (d.record) return WORKED.has(d.record.status) ? "OTHER" : "ABSENT";
    if (d.future) return "OTHER";
    return "ABSENT";
  });

  const owner = (i: number): string => {
    if (days[i].record?.contractorId) return String(days[i].record!.contractorId);
    for (let j = i - 1; j >= 0; j--) if (days[j].record?.contractorId) return String(days[j].record!.contractorId);
    for (let j = i + 1; j < days.length; j++) if (days[j].record?.contractorId) return String(days[j].record!.contractorId);
    return defaultContractor;
  };

  for (const run of offRuns(states)) {
    const missed = [run.before, run.after].filter((s) => s === "ABSENT").length;
    for (let i = Math.max(run.from, lead); i <= run.to; i++) {
      const contractor = owner(i);
      const t = termsOf(contractor);
      const kind = offKind(days[i]);
      if (!(kind === "WEEKLY_OFF" ? t.weeklyOffPaid : t.holidayPaid)) continue;
      if (t.sandwichRule === "BOTH_SIDES" && missed === 2) continue;
      if (t.sandwichRule === "EITHER_SIDE" && missed > 0) continue;
      paid.set(i, contractor);
    }
  }
  return paid;
}

const isActive = (w: AnyDoc) => w.status === "ACTIVE" && !w.deletedAt;
const onRolls = (w: AnyDoc, d: Date) => isActive(w) && (!w.dateOfJoining || d >= toDay(w.dateOfJoining)) && (!w.dateOfExit || d <= toDay(w.dateOfExit));

/** A worker's days over [from, to] for the rule; unrecorded days follow the shift of the contractor they would be booked to. */
export function labourOffDays(cal: HrCalendar, worker: AnyDoc, contractors: Map<string, AnyDoc>, defaultContractor: string, dates: Date[], records: Map<string, AnyDoc>, today: Date): LabourOffDay[] {
  return dates.map((date) => {
    const record = records.get(dayKey(date)) ?? null;
    const shift = workerShift(cal, worker, contractors.get(record ? String(record.contractorId) : defaultContractor));
    return { kind: dayKind(cal, shift, date), onRolls: onRolls(worker, date), future: date > today, record };
  });
}

/**
 * Paid off days of a month for these workers: worker id → contractor id → days. Empty when no contractor
 * involved pays weekly offs or holidays (the common case, read without loading anything more).
 */
export async function monthPaidOffDays(businessId: Types.ObjectId, workers: AnyDoc[], start: Date, end: Date): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (workers.length === 0) return out;
  const contractorIds = [...new Set(workers.flatMap((w) => ((w.contractorIds as unknown[]) ?? []).map(String)))];
  const from = addDays(start, -SANDWICH_LOOKBACK_DAYS);
  const records = await ContractAttendance.find(
    { businessId, workerId: { $in: workers.map((w) => w._id) }, date: { $gte: from, $lte: end } },
    { workerId: 1, contractorId: 1, date: 1, status: 1 }
  ).lean<AnyDoc[]>();
  for (const r of records) contractorIds.push(String(r.contractorId));
  const contractorRows = await Contractor.find({ businessId, _id: { $in: [...new Set(contractorIds)] } }, { shiftId: 1, weeklyOffPaid: 1, holidayPaid: 1, sandwichRule: 1 }).lean<AnyDoc[]>();
  const contractors = new Map(contractorRows.map((c) => [String(c._id), c]));
  if (!contractorRows.some((c) => paysOffDays(offTermsOf(c)))) return out;

  const [cal, tz] = await Promise.all([loadCalendar(businessId, from, end), businessTimeZone(businessId)]);
  const today = todayIn(tz);
  const dates = eachDay(from, end);
  const byWorker = new Map<string, Map<string, AnyDoc>>();
  for (const r of records) {
    const k = String(r.workerId);
    if (!byWorker.has(k)) byWorker.set(k, new Map());
    byWorker.get(k)!.set(dayKey(toDay(r.date)), r);
  }
  const termsOf = (id: string) => offTermsOf(contractors.get(id));
  for (const w of workers) {
    const own = ((w.contractorIds as unknown[]) ?? []).map(String);
    const days = labourOffDays(cal, w, contractors, own[0] ?? "", dates, byWorker.get(String(w._id)) ?? new Map(), today);
    const paid = paidOffDays(days, SANDWICH_LOOKBACK_DAYS, termsOf, own[0] ?? "");
    if (paid.size === 0) continue;
    const per = new Map<string, number>();
    for (const c of paid.values()) per.set(c, (per.get(c) ?? 0) + 1);
    out.set(String(w._id), per);
  }
  return out;
}
