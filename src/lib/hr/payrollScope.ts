import { Types, type ClientSession } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { HrDepartment, PayrollRun, Payslip } from "@/models/hr";
import { payrollEmployees } from "./holds";
import { monthLabel, type AnyDoc } from "./common";

/*
 * Department-wise payroll: a run pays the employees of its departments (none
 * chosen = everyone), leaving out anyone already in another live run of the
 * month. So a month can be paid department by department, or the chosen
 * departments first and "all departments" for the rest.
 */

export interface RunScope {
  year: number;
  month: number;
  /** Departments the run pays; empty = all. */
  departmentIds?: unknown[];
  /** The run itself, so its own payslips don't count as "in another run". */
  runId?: unknown;
}

/** "Production, Packing", or "All departments". */
export function departmentsLabel(names: string[] | undefined): string {
  return names && names.length > 0 ? names.join(", ") : "All departments";
}

/** Whether the employee belongs to one of the departments (any employee when none are given). */
export function inDepartments(departmentIds: unknown[] | undefined, emp: AnyDoc): boolean {
  if (!departmentIds || departmentIds.length === 0) return true;
  const dept = String(emp.departmentId ?? "");
  return departmentIds.some((id) => String(id) === dept);
}

/** Employees with a live payslip (draft, approved or paid) in the month's other runs. */
export async function employeesInOtherRuns(businessId: Types.ObjectId, year: number, month: number, exceptRunId?: unknown, session?: ClientSession): Promise<Set<string>> {
  const q = Payslip.find({ businessId, year, month, status: { $ne: "CANCELLED" }, ...(exceptRunId ? { payrollRunId: { $ne: exceptRunId } } : {}) }, { employeeId: 1 });
  const rows = await (session ? q.session(session) : q).lean<AnyDoc[]>();
  return new Set(rows.map((r) => String(r.employeeId)));
}

/** The employees a run pays: on the rolls and not on hold (payrollEmployees), in its departments, and in no other live run of the month. */
export async function runEmployees(businessId: Types.ObjectId, scope: RunScope, session?: ClientSession): Promise<{ emps: AnyDoc[]; inOtherRuns: number }> {
  const [all, taken] = await Promise.all([payrollEmployees(businessId, scope.year, scope.month, session), employeesInOtherRuns(businessId, scope.year, scope.month, scope.runId, session)]);
  const mine = all.filter((e) => inDepartments(scope.departmentIds, e));
  const emps = mine.filter((e) => !taken.has(String(e._id)));
  return { emps, inOtherRuns: mine.length - emps.length };
}

/** Checks the chosen departments exist and returns their ids and names, in name order. */
export async function resolveDepartments(businessId: Types.ObjectId, ids: string[] | undefined): Promise<{ ids: Types.ObjectId[]; names: string[] }> {
  const wanted = [...new Set(ids ?? [])];
  if (wanted.length === 0) return { ids: [], names: [] };
  const rows = await HrDepartment.find({ businessId, _id: { $in: wanted.map((id) => new Types.ObjectId(id)) }, deletedAt: null }, { name: 1 }).sort({ name: 1 }).lean<AnyDoc[]>();
  if (rows.length !== wanted.length) throw AppError.badRequest("One of the chosen departments was not found; reload the page.", "DEPARTMENT_NOT_FOUND");
  return { ids: rows.map((r) => r._id as Types.ObjectId), names: rows.map((r) => r.name as string) };
}

/**
 * The live run a new one would overlap: a run for all departments covers the
 * month, so nothing else can start beside it; department runs clash when they
 * share a department. A new run for all departments starts beside department
 * runs and pays the rest.
 */
export async function clashingRun(businessId: Types.ObjectId, year: number, month: number, departmentIds: unknown[]): Promise<AnyDoc | null> {
  const live = await PayrollRun.find({ businessId, year, month, status: { $ne: "CANCELLED" } }, { runNumber: 1, status: 1, departmentIds: 1, departmentNames: 1 }).lean<AnyDoc[]>();
  const wanted = new Set(departmentIds.map(String));
  return (
    live.find((r) => {
      const theirs = (r.departmentIds ?? []).map(String);
      if (theirs.length === 0) return true;
      return wanted.size > 0 && theirs.some((id: string) => wanted.has(id));
    }) ?? null
  );
}

/** The refusal for a run that would overlap `clash`. */
export function clashError(clash: AnyDoc, year: number, month: number): AppError {
  const theirs = (clash.departmentIds ?? []).length === 0;
  return AppError.conflict(
    theirs
      ? `Payroll for ${monthLabel(month, year)} already exists for all departments (${clash.runNumber}).`
      : `Payroll for ${monthLabel(month, year)} already covers ${departmentsLabel(clash.departmentNames)} (${clash.runNumber}). Choose other departments, or delete or roll back that run first.`,
    "PAYROLL_EXISTS"
  );
}
