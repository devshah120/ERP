import Decimal from "decimal.js";
import { Employee, SalaryStructure } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { payrollInRange, runsNote } from "./payrollRange";
import { isSingleMonth, rangeLabel, type MonthRange } from "./periodRange";
import type { AnyDoc } from "./common";

/*
 * Salary component breakdown: the payslips of a month, or of a range of
 * months, added up by department or by salary structure, with one column for every earning, deduction and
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

export async function salaryBreakdown(ctx: AuthContext, opts: { range: MonthRange; groupBy: BreakdownGroup; detail: boolean }): Promise<HrReportPayload> {
  const period = rangeLabel(opts.range);
  const { runs, slips, missing } = await payrollInRange(ctx.businessId, opts.range);
  const single = isSingleMonth(opts.range);
  /** People, not payslips: over several months one person has several payslips. */
  const people = (of: AnyDoc[]) => new Set(of.map((s) => String(s.employeeId))).size;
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
      // One line per person: their months in the range added together.
      const byPerson = new Map<string, AnyDoc[]>();
      for (const s of of) byPerson.set(String(s.employeeId), [...(byPerson.get(String(s.employeeId)) ?? []), s]);
      const persons = [...byPerson.values()].sort((a, b) => String(a[0].employee?.code ?? "").localeCompare(String(b[0].employee?.code ?? "")));
      for (const mine of persons) {
        const s = mine[mine.length - 1];
        const payableDays = mine.reduce((t, x) => t.plus(d(x.payableDays)), new Decimal(0)).toNumber();
        rows.push({ group: name, employeeCode: s.employee?.code ?? "", name: s.employee?.name ?? "", other: byStructure ? departmentOf(s) : structureOf(s), payableDays, ...amounts(mine) });
      }
      rows.push({ group: `${name}: total`, name: `${persons.length} employee${persons.length === 1 ? "" : "s"}`, ...amounts(of), _bold: true, _subtotal: true });
    } else {
      rows.push({ group: name, employees: people(of), ...amounts(of) });
    }
  }
  // Without the structure on old payslips, the other column of a department-wise list would guess; leave it out.
  const showOther = byStructure || slips.every((s) => typeof s.employee?.salaryStructure === "string");
  const all = amounts(slips);
  const money = (h: Head) => ({ ...h, type: "money" });

  return {
    title: `${byStructure ? "Structure-wise" : "Department-wise"} Salary Breakdown ${period}`,
    filterNote: `${runsNote(runs, missing)}${single ? "" : " Amounts are the months added together."} Cost = gross + employer contributions${hasReimb ? "; net pay includes reimbursements" : ""}.${old.length > 0 ? " Payslips made before the salary structure was stored are grouped by the employee's current structure." : ""}`,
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
    totals: opts.detail ? all : { employees: String(people(slips)), ...all },
    summary: [
      { label: "Employees", value: String(people(slips)), of: opts.detail ? "count" : "sum:employees" },
      ...(single ? [] : [{ label: "Months with payroll", value: String(runs.length) }]),
      { label: byStructure ? "Salary structures" : "Departments", value: String(names.filter((n) => n !== last).length), of: "distinct:group" },
      { label: "Gross", value: all.gross, of: "sum:gross" },
      { label: "Net pay", value: all.net, of: "sum:net" },
      { label: "Cost to company", value: all.cost, of: "sum:cost" },
    ],
  };
}
