import type { ClientSession, Types } from "mongoose";
import { PayrollRun, Payslip } from "@/models/hr";
import type { AnyDoc } from "./common";

/*
 * Which employees a month's approved payroll has frozen. A month can be paid
 * in several runs (one per department), so the lock is per employee:
 *  - whoever has an approved or paid payslip for the month (payslips follow
 *    their run's status), and
 *  - once a run for all departments is approved or paid, everyone else too
 *    (held, joined late…), as when a month had a single run, except people
 *    still in a draft department run, which can be corrected and recalculated.
 */

export const LOCKED_PAYROLL = ["APPROVED", "PAID"] as const;

export type YearMonth = { year: number; month: number };

/** The months the dates fall in, once each. */
export function monthsOf(dates: Date[]): YearMonth[] {
  return [...new Set(dates.map((d) => `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`))].map((k) => {
    const [year, month] = k.split("-").map(Number);
    return { year, month };
  });
}

export interface MonthLocks {
  year: number;
  month: number;
  /** Whether this employee's attendance, leave and pay inputs for the month are frozen. */
  isLocked(employeeId: unknown): boolean;
  /** Employees with an approved or paid payslip this month, and its status. */
  paidIds: Map<string, string>;
  /** An approved or paid run for all departments, which locks everyone not in a draft. */
  wholeRun: AnyDoc | null;
  /** The month's live runs, oldest first. */
  runs: AnyDoc[];
}

/** The payroll locks of a month. */
export async function monthLocks(businessId: Types.ObjectId, year: number, month: number, session?: ClientSession): Promise<MonthLocks> {
  const runsQ = PayrollRun.find({ businessId, year, month, status: { $ne: "CANCELLED" } }, { runNumber: 1, status: 1, departmentIds: 1, departmentNames: 1 }).sort({ createdAt: 1 });
  const slipsQ = Payslip.find({ businessId, year, month, status: { $in: ["DRAFT", ...LOCKED_PAYROLL] } }, { employeeId: 1, status: 1 });
  const [runs, slips] = await Promise.all([(session ? runsQ.session(session) : runsQ).lean<AnyDoc[]>(), (session ? slipsQ.session(session) : slipsQ).lean<AnyDoc[]>()]);
  const paidIds = new Map<string, string>(slips.filter((s) => s.status !== "DRAFT").map((s) => [String(s.employeeId), String(s.status)]));
  const draftIds = new Set(slips.filter((s) => s.status === "DRAFT").map((s) => String(s.employeeId)));
  const wholeRun = runs.find((r) => (r.departmentIds ?? []).length === 0 && r.status !== "DRAFT") ?? null;
  return {
    year,
    month,
    runs,
    paidIds,
    wholeRun,
    isLocked: (id) => paidIds.has(String(id)) || (Boolean(wholeRun) && !draftIds.has(String(id))),
  };
}

/** The first of these employees whose payroll is locked in one of these months, if any. */
export async function payrollLockFor(businessId: Types.ObjectId, months: YearMonth[], employeeIds: unknown[]): Promise<{ year: number; month: number; status: string; employeeId: string } | null> {
  if (months.length === 0 || employeeIds.length === 0) return null;
  for (const m of months) {
    const locks = await monthLocks(businessId, m.year, m.month);
    if (locks.runs.length === 0) continue;
    const hit = employeeIds.find((id) => locks.isLocked(id));
    if (hit !== undefined) {
      const status = locks.paidIds.get(String(hit)) ?? String(locks.wholeRun?.status ?? "APPROVED");
      return { year: m.year, month: m.month, status, employeeId: String(hit) };
    }
  }
  return null;
}

export interface MonthPayrollState {
  /** Every run of the month is approved or paid and one of them is for all departments: nothing in the month can change. */
  locked: boolean;
  /** Whether one employee is locked (department-wise payroll may lock some only). */
  isLocked(employeeId: unknown): boolean;
  /** The first draft run, which has to be recalculated to pick up a change. */
  draftRun: { id: string; runNumber: string } | null;
  /** The month's payroll for screens that show one status: the locking run when locked, else the draft, else none. */
  payroll: { runNumber: string; status: string } | null;
}

/** Where a month's payroll stands, for screens that edit pay inputs (variable pay, holds, overtime, incentive). */
export async function monthPayrollState(businessId: Types.ObjectId, year: number, month: number): Promise<MonthPayrollState> {
  const locks = await monthLocks(businessId, year, month);
  const draft = locks.runs.find((r) => r.status === "DRAFT");
  const whole = locks.wholeRun;
  const locked = Boolean(whole) && !draft;
  return {
    locked,
    isLocked: locks.isLocked,
    draftRun: draft ? { id: String(draft._id), runNumber: draft.runNumber as string } : null,
    payroll: locked ? { runNumber: whole!.runNumber as string, status: whole!.status as string } : draft ? { runNumber: draft.runNumber as string, status: "DRAFT" } : null,
  };
}
