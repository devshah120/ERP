import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { Employee, PayrollRun, Payslip, SalaryStructure } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { monthLabel } from "./payroll";
import type { AnyDoc } from "./common";

/*
 * Salary component breakdown: a month's payslips added up by department or
 * by salary structure, with one column for every earning, deduction and
 * employer contribution that was paid. Employee-wise detail lists the people
 * under each group with the group's subtotal.
 */

export type BreakdownGroup = "DEPARTMENT" | "STRUCTURE";

const NO_STRUCTURE = "No structure (typed by hand)";
const UNASSIGNED = "Unassigned";
const d = (v: unknown) => new Decimal(v ? String(v) : "0");

const EARNING_ORDER = ["BASIC", "HRA", "CONV", "SPECIAL", "OTHER"];
const DEDUCTION_ORDER = ["PF", "ESI", "PT", "TDS"];
const EMPLOYER_ORDER = ["PF_ER", "ESI_ER"];

interface Head {
  key: string;
  label: string;
}

/** The heads that were paid, the fixed ones first, then the rest by name (loan recovery last). */
function heads(slips: AnyDoc[], field: "earnings" | "deductions" | "employerContributions", prefix: string, order: string[]): Head[] {
  const label = new Map<string, string>();
  for (const s of slips) for (const l of s[field] ?? []) if (l.code !== "REIMB" && d(l.amount).gt(0)) label.set(l.code, l.label || l.code);
  const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : c === "LOAN" ? 1000 : 500);
  return [...label]
    .sort(([a, la], [b, lb]) => rank(a) - rank(b) || la.localeCompare(lb))
    .map(([code, l]) => ({ key: `${prefix}${code}`, label: l }));
}

export async function salaryBreakdown(ctx: AuthContext, opts: { year: number; month: number; groupBy: BreakdownGroup; detail: boolean }): Promise<HrReportPayload> {
  const period = monthLabel(opts.month, opts.year);
  const run = await PayrollRun.findOne({ businessId: ctx.businessId, year: opts.year, month: opts.month, status: { $ne: "CANCELLED" } }).lean<AnyDoc>();
  if (!run) throw AppError.notFound(`There is no payroll for ${period} yet.`, "NO_PAYROLL");
  const slips = await Payslip.find({ businessId: ctx.businessId, payrollRunId: run._id }).sort({ "employee.code": 1 }).lean<AnyDoc[]>();
  const byStructure = opts.groupBy === "STRUCTURE";

  // Payslips made before the structure was kept on them use the employee's current one.
  const currentStructure = new Map<string, string>();
  const old = byStructure ? slips.filter((s) => typeof s.employee?.salaryStructure !== "string") : [];
  if (old.length > 0) {
    const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: old.map((s) => s.employeeId) } }, { salaryStructureId: 1 }).lean<AnyDoc[]>();
    const structures = await SalaryStructure.find({ businessId: ctx.businessId, _id: { $in: emps.map((e) => e.salaryStructureId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>();
    const name = new Map(structures.map((s) => [String(s._id), s.name as string]));
    for (const e of emps) currentStructure.set(String(e._id), e.salaryStructureId ? name.get(String(e.salaryStructureId)) ?? "" : "");
  }
  const structureOf = (s: AnyDoc): string => (typeof s.employee?.salaryStructure === "string" ? s.employee.salaryStructure : currentStructure.get(String(s.employeeId)) ?? "") || NO_STRUCTURE;
  const departmentOf = (s: AnyDoc): string => s.employee?.department || UNASSIGNED;
  const groupOf = byStructure ? structureOf : departmentOf;

  const earnings = heads(slips, "earnings", "e_", EARNING_ORDER);
  const deductions = heads(slips, "deductions", "d_", DEDUCTION_ORDER);
  const employer = heads(slips, "employerContributions", "c_", EMPLOYER_ORDER);
  const hasReimb = slips.some((s) => d(s.reimbursements).gt(0));
  const moneyKeys = [...earnings.map((h) => h.key), "gross", ...(hasReimb ? ["reimbursements"] : []), ...deductions.map((h) => h.key), "totalDeductions", "net", ...employer.map((h) => h.key), "cost"];

  const amounts = (of: AnyDoc[]): Record<string, string> => {
    const t = new Map<string, Decimal>(moneyKeys.map((k) => [k, new Decimal(0)]));
    const add = (k: string, v: Decimal) => t.has(k) && t.set(k, t.get(k)!.plus(v));
    for (const s of of) {
      for (const l of s.earnings ?? []) add(`e_${l.code}`, d(l.amount));
      for (const l of s.deductions ?? []) add(`d_${l.code}`, d(l.amount));
      for (const l of s.employerContributions ?? []) {
        add(`c_${l.code}`, d(l.amount));
        add("cost", d(l.amount));
      }
      add("gross", d(s.grossEarnings));
      add("cost", d(s.grossEarnings));
      add("reimbursements", d(s.reimbursements));
      add("totalDeductions", d(s.totalDeductions));
      add("net", d(s.netPay));
    }
    return Object.fromEntries([...t].map(([k, v]) => [k, v.toFixed(2)]));
  };

  const groups = new Map<string, AnyDoc[]>();
  for (const s of slips) groups.set(groupOf(s), [...(groups.get(groupOf(s)) ?? []), s]);
  const last = byStructure ? NO_STRUCTURE : UNASSIGNED;
  const names = [...groups.keys()].sort((a, b) => Number(a === last) - Number(b === last) || a.localeCompare(b));

  const rows: Record<string, unknown>[] = [];
  for (const name of names) {
    const of = groups.get(name)!;
    if (opts.detail) {
      for (const s of of) {
        rows.push({ group: name, employeeCode: s.employee?.code ?? "", name: s.employee?.name ?? "", other: byStructure ? departmentOf(s) : structureOf(s), payableDays: s.payableDays, ...amounts([s]) });
      }
      rows.push({ group: `${name}: total`, name: `${of.length} employee${of.length === 1 ? "" : "s"}`, ...amounts(of), _bold: true, _subtotal: true });
    } else {
      rows.push({ group: name, employees: of.length, ...amounts(of) });
    }
  }
  // Without the structure on old payslips, the other column of a department-wise list would guess; leave it out.
  const showOther = byStructure || slips.every((s) => typeof s.employee?.salaryStructure === "string");
  const all = amounts(slips);
  const money = (h: Head) => ({ ...h, type: "money" });

  return {
    title: `${byStructure ? "Structure-wise" : "Department-wise"} Salary Breakdown ${period}`,
    filterNote: `${run.runNumber} · ${String(run.status).toLowerCase()}. Cost = gross + employer contributions${hasReimb ? "; net pay includes reimbursements" : ""}.${old.length > 0 ? " Payslips made before the salary structure was stored are grouped by the employee's current structure." : ""}`,
    columns: [
      { key: "group", label: byStructure ? "Salary structure" : "Department" },
      ...(opts.detail
        ? [
            { key: "employeeCode", label: "Emp. code" },
            { key: "name", label: "Name" },
            ...(showOther ? [{ key: "other", label: byStructure ? "Department" : "Salary structure" }] : []),
            { key: "payableDays", label: "Paid days", type: "number" },
          ]
        : [{ key: "employees", label: "Employees", type: "number" }]),
      ...earnings.map(money),
      { key: "gross", label: "Gross", type: "money" },
      ...(hasReimb ? [{ key: "reimbursements", label: "Reimbursements", type: "money" }] : []),
      ...deductions.map(money),
      { key: "totalDeductions", label: "Total deductions", type: "money" },
      { key: "net", label: "Net pay", type: "money" },
      ...employer.map(money),
      { key: "cost", label: "Cost to company", type: "money" },
    ],
    rows,
    totals: opts.detail ? all : { employees: String(slips.length), ...all },
    summary: [
      { label: "Employees", value: String(slips.length), of: opts.detail ? "count" : "sum:employees" },
      { label: byStructure ? "Salary structures" : "Departments", value: String(names.filter((n) => n !== last).length), of: "distinct:group" },
      { label: "Gross", value: all.gross, of: "sum:gross" },
      { label: "Net pay", value: all.net, of: "sum:net" },
      { label: "Cost to company", value: all.cost, of: "sum:cost" },
    ],
  };
}
