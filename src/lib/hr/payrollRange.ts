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

/** The status a month's runs come to (it may be paid department by department): DRAFT while any is a draft, PAID once all are paid, else APPROVED. */
export function combinedStatus(runs: AnyDoc[]): string {
  if (runs.some((r) => r.status === "DRAFT")) return "DRAFT";
  return runs.length > 0 && runs.every((r) => r.status === "PAID") ? "PAID" : "APPROVED";
}

/** A month's live runs (one, or one per department) as one: run numbers joined, combined status. */
export function monthRunsSummary(runs: AnyDoc[]): { runNumber: string; status: string } {
  return { runNumber: runs.map((r) => r.runNumber).join(", "), status: combinedStatus(runs) };
}

/** A month's live runs, oldest first, and their payslips in employee-code order. Refused when the month has none. */
export async function monthPayroll(businessId: Types.ObjectId, year: number, month: number): Promise<{ runs: AnyDoc[]; slips: AnyDoc[]; run: { runNumber: string; status: string } }> {
  const runs = await PayrollRun.find({ businessId, year, month, status: { $ne: "CANCELLED" } }).sort({ createdAt: 1 }).lean<AnyDoc[]>();
  if (runs.length === 0) throw AppError.notFound(`There is no payroll for ${monthName({ year, month })} yet.`, "NO_PAYROLL");
  const slips = (await Payslip.find({ businessId, payrollRunId: { $in: runs.map((r) => r._id) } }).sort({ "employee.code": 1 }).lean<AnyDoc[]>()) as AnyDoc[];
  return { runs, slips, run: monthRunsSummary(runs) };
}

/** "PAY-000003 · approved" for one month; for several, each month's run(s) and status and what has no payroll. */
export function runsNote(runs: AnyDoc[], missing: YearMonth[]): string {
  const one = (r: AnyDoc) => `${r.runNumber} · ${String(r.status).toLowerCase()}`;
  const months = new Set(runs.map((r) => monthNumber({ year: r.year, month: r.month })));
  const list =
    months.size === 1 && missing.length === 0
      ? runs.map(one).join(", ")
      : runs.map((r) => `${monthName({ year: r.year, month: r.month })}: ${one(r)}`).join("; ");
  const gaps = missing.length ? ` No payroll for ${missing.map(monthName).join(", ")}.` : "";
  return `${list}.${gaps}`;
}
