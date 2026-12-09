import type { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { PayrollRun, Payslip } from "@/models/hr";
import type { AnyDoc } from "./common";
import { MAX_RANGE_MONTHS, monthName, monthNumber, monthsIn, rangeLabel, type MonthRange, type YearMonth } from "./periodRange";

/*
 * Loading the payroll of a month, or of several months, for the salary reports.
 */

/** The range a report was asked for; without one, the single month given. Either order of From and To works. */
export function reportRange(from: YearMonth | undefined, to: YearMonth | undefined, single: YearMonth): MonthRange {
  const a = from ?? to ?? single;
  const b = to ?? from ?? single;
  const range = monthNumber(a) <= monthNumber(b) ? { from: a, to: b } : { from: b, to: a };
  if (monthsIn(range).length > MAX_RANGE_MONTHS) {
    throw AppError.badRequest(`Choose at most ${MAX_RANGE_MONTHS} months at a time.`, "RANGE_TOO_LONG");
  }
  return range;
}

/**
 * The payroll runs (not cancelled) of the months in a range, their payslips in
 * month then employee-code order, and the months that have no payroll. Refused
 * when none of the months has one.
 */
export async function payrollInRange(businessId: Types.ObjectId, range: MonthRange): Promise<{ runs: AnyDoc[]; slips: AnyDoc[]; missing: YearMonth[] }> {
  const months = monthsIn(range);
  const found = await PayrollRun.find({ businessId, status: { $ne: "CANCELLED" }, $or: months.map((m) => ({ year: m.year, month: m.month })) }).lean<AnyDoc[]>();
  const runs = found.sort((a, b) => a.year - b.year || a.month - b.month);
  if (runs.length === 0) throw AppError.notFound(`There is no payroll for ${rangeLabel(range)} yet.`, "NO_PAYROLL");
  const slips = (await Payslip.find({ businessId, payrollRunId: { $in: runs.map((r) => r._id) } }).sort({ year: 1, month: 1, "employee.code": 1 }).lean<AnyDoc[]>()) as AnyDoc[];
  const has = new Set(runs.map((r) => monthNumber({ year: r.year, month: r.month })));
  return { runs, slips, missing: months.filter((m) => !has.has(monthNumber(m))) };
}

/** "PAY-000003 · approved" for one month; for several, each month's run and status and what has no payroll. */
export function runsNote(runs: AnyDoc[], missing: YearMonth[]): string {
  const one = (r: AnyDoc) => `${r.runNumber} · ${String(r.status).toLowerCase()}`;
  const list = runs.length === 1 && missing.length === 0 ? one(runs[0]) : runs.map((r) => `${monthName({ year: r.year, month: r.month })}: ${one(r)}`).join("; ");
  const gaps = missing.length ? ` No payroll for ${missing.map(monthName).join(", ")}.` : "";
  return `${list}.${gaps}`;
}
