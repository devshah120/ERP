import Decimal from "decimal.js";
import { Employee, HrDepartment, PayrollRun, Payslip, TaxDeclaration } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, employedDuringFilter, monthRange, toDay } from "./calendar";
import { monthLabel, type AnyDoc } from "./common";
import { structureGross } from "./salaryStructureMath";
import { computeIncomeTax, DECLARATION_FIELDS, type TaxRegime, type TaxResult } from "./incomeTax";
import { fyMonths } from "./complianceReports";

/*
 * Income-tax reports for a financial year: Form 24Q (the quarterly TDS
 * return's deductee details), the tax declarations, the projection of each
 * employee's tax and TDS, and one employee's calculation under both regimes.
 * Salary is what the payslips paid so far plus, for the months still to come,
 * the employee's present salary structure.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const money = (v: Decimal) => v.toFixed(2);
const lineAmount = (lines: AnyDoc[] | undefined, code: string) => d((lines ?? []).find((l) => l.code === code)?.amount);
const sumKeys = (rows: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2)]));
const fyLabel = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
const quarterOf = (m: number) => (m >= 4 && m <= 6 ? "Q1" : m >= 7 && m <= 9 ? "Q2" : m >= 10 ? "Q3" : "Q4");
const REGIME: Record<string, string> = { NEW: "New", OLD: "Old" };

async function fySlips(ctx: AuthContext, fy: number) {
  const runs = await PayrollRun.find(
    { businessId: ctx.businessId, status: { $ne: "CANCELLED" }, $or: [{ year: fy, month: { $gte: 4 } }, { year: fy + 1, month: { $lte: 3 } }] },
    { _id: 1, paidAt: 1, status: 1 }
  ).lean<AnyDoc[]>();
  const slips = runs.length
    ? await Payslip.find({ businessId: ctx.businessId, payrollRunId: { $in: runs.map((r) => r._id) } }).sort({ "employee.code": 1, year: 1, month: 1 }).lean<AnyDoc[]>()
    : [];
  return { runs, slips };
}

/* ------------------------------------------------------------------ */
/* Form 24Q                                                             */
/* ------------------------------------------------------------------ */

/** Form 24Q, Annexure I: salary paid and TDS per employee per month, by quarter. */
export async function form24q(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const { runs, slips } = await fySlips(ctx, fy);
  const runBy = new Map(runs.map((r) => [String(r._id), r]));
  const rows = slips.map((s) => {
    const run = runBy.get(String(s.payrollRunId));
    const tds = lineAmount(s.deductions, "TDS");
    const pan = String(s.employee?.panNumber ?? "").trim();
    const paidOn = run?.paidAt ? dayKey(toDay(run.paidAt)) : dayKey(monthRange(s.year, s.month).end);
    return {
      quarter: quarterOf(s.month),
      month: monthLabel(s.month, s.year),
      employeeCode: s.employee?.code ?? "",
      pan: pan || "PANNOTAVBL",
      name: s.employee?.name ?? "",
      section: "192",
      paidOn,
      amountPaid: money(d(s.grossEarnings)),
      tds: money(tds),
      deductedOn: tds.gt(0) ? paidOn : "",
      tdsStatus: tds.gt(0) ? "Deducted" : "Not deducted",
      payroll: String(run?.status ?? "").toLowerCase(),
      remarks: !pan ? "PAN missing: TDS at least 20% (s. 206AA), flag C" : tds.gt(0) ? "" : "No TDS (income below the taxable limit, or not deducted)",
    };
  });
  const totals = sumKeys(rows, ["amountPaid", "tds"]);
  const drafts = runs.filter((r) => r.status === "DRAFT").length;
  return {
    title: `Form 24Q ${fyLabel(fy)}`,
    filterNote:
      "Annexure I (deductee details) of the quarterly TDS return on salary, section 192: one line per employee per month with the salary paid and the tax deducted. Q1 Apr–Jun (due 31 Jul), Q2 Jul–Sep (31 Oct), Q3 Oct–Dec (31 Jan), Q4 Jan–Mar (31 May, with Annexure II: the year's salary details, see Form 16). Choose a quarter, export, and import into the RPU / return utility with each month's challan (CIN).",
    columns: [
      { key: "quarter", label: "Quarter" },
      { key: "month", label: "Month" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "pan", label: "PAN" },
      { key: "name", label: "Deductee name" },
      { key: "section", label: "Section" },
      { key: "paidOn", label: "Date of payment", type: "date" },
      { key: "amountPaid", label: "Amount paid / credited", type: "money" },
      { key: "tds", label: "TDS (incl. cess)", type: "money" },
      { key: "deductedOn", label: "Date of deduction", type: "date" },
      { key: "payroll", label: "Payroll" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals,
    summary: [
      { label: "Lines", value: String(rows.length), of: "count" },
      { label: "Employees", value: String(new Set(rows.map((r) => r.employeeCode)).size), of: "distinct:employeeCode" },
      { label: "Salary paid", value: totals.amountPaid, of: "sum:amountPaid" },
      { label: "TDS", value: totals.tds, of: "sum:tds" },
    ],
    filters: [
      { key: "quarter", label: "Quarter", values: ["Q1", "Q2", "Q3", "Q4"] },
      { key: "tdsStatus", label: "TDS", values: ["Deducted", "Not deducted"] },
    ],
    issues: drafts > 0 ? [{ level: "warning", message: `${drafts} payroll run(s) in the year are still drafts; approve them before filing.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* The year's figures per employee                                      */
/* ------------------------------------------------------------------ */

export interface TaxYearRow {
  id: string;
  code: string;
  name: string;
  pan: string;
  department: string;
  declaration: AnyDoc | null;
  regime: TaxRegime;
  monthsPaid: number;
  monthsProjected: number;
  actual: { gross: Decimal; basic: Decimal; hra: Decimal; pf: Decimal; pt: Decimal; tds: Decimal };
  projected: { gross: Decimal; basic: Decimal; hra: Decimal; pf: Decimal; pt: Decimal };
  monthlyTdsNow: Decimal;
  results: Record<TaxRegime, TaxResult>;
}

/** Every employee employed in the year: paid so far, projected for the months to come, and the tax under both regimes. */
export async function taxYear(ctx: AuthContext, fy: number): Promise<TaxYearRow[]> {
  const start = new Date(Date.UTC(fy, 3, 1));
  const end = new Date(Date.UTC(fy + 1, 2, 31));
  const [{ slips }, emps, decls] = await Promise.all([
    fySlips(ctx, fy),
    Employee.find(employedDuringFilter(ctx.businessId, start, end)).sort({ employeeCode: 1 }).lean<AnyDoc[]>(),
    TaxDeclaration.find({ businessId: ctx.businessId, financialYear: fy, deletedAt: null, status: "ACTIVE" }).sort({ updatedAt: -1 }).lean<AnyDoc[]>(),
  ]);
  const depts = await HrDepartment.find({ businessId: ctx.businessId, _id: { $in: emps.map((e) => e.departmentId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>();
  const deptBy = new Map(depts.map((x) => [String(x._id), x.name as string]));
  const declBy = new Map<string, AnyDoc>();
  for (const x of decls) if (!declBy.has(String(x.employeeId))) declBy.set(String(x.employeeId), x);
  const slipsBy = new Map<string, AnyDoc[]>();
  for (const s of slips) slipsBy.set(String(s.employeeId), [...(slipsBy.get(String(s.employeeId)) ?? []), s]);

  const now = new Date();
  const nowN = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
  return emps.map((e) => {
    const mine = slipsBy.get(String(e._id)) ?? [];
    const actual = { gross: ZERO, basic: ZERO, hra: ZERO, pf: ZERO, pt: ZERO, tds: ZERO };
    for (const s of mine) {
      actual.gross = actual.gross.plus(d(s.grossEarnings));
      actual.basic = actual.basic.plus(lineAmount(s.earnings, "BASIC"));
      actual.hra = actual.hra.plus(lineAmount(s.earnings, "HRA"));
      actual.pf = actual.pf.plus(lineAmount(s.deductions, "PF"));
      actual.pt = actual.pt.plus(lineAmount(s.deductions, "PT"));
      actual.tds = actual.tds.plus(lineAmount(s.deductions, "TDS"));
    }
    const paid = new Set(mine.map((s) => s.year * 12 + s.month));
    const joinN = e.dateOfJoining ? toDay(e.dateOfJoining).getUTCFullYear() * 12 + toDay(e.dateOfJoining).getUTCMonth() + 1 : 0;
    const exitN = e.dateOfExit ? toDay(e.dateOfExit).getUTCFullYear() * 12 + toDay(e.dateOfExit).getUTCMonth() + 1 : Infinity;
    // Still to come: months not paid yet that are after the last payslip or not past (a month skipped before the last payslip, e.g. on hold, is not).
    const lastPaidN = Math.max(0, ...paid);
    const toCome = fyMonths(fy).map((m) => m.year * 12 + m.month).filter((n) => !paid.has(n) && (n > lastPaidN || n >= nowN) && n >= joinN && n <= exitN);
    const last = mine[mine.length - 1];
    const perMonth = {
      gross: structureGross(e),
      basic: d(e.basic),
      hra: d(e.hra),
      pf: last ? lineAmount(last.deductions, "PF") : ZERO,
      pt: last ? lineAmount(last.deductions, "PT") : e.ptApplicable ? d(e.professionalTax) : ZERO,
    };
    const k = toCome.length;
    const projected = { gross: perMonth.gross.times(k), basic: perMonth.basic.times(k), hra: perMonth.hra.times(k), pf: perMonth.pf.times(k), pt: perMonth.pt.times(k) };
    const declaration = declBy.get(String(e._id)) ?? null;
    const regime: TaxRegime = declaration?.regime === "OLD" ? "OLD" : "NEW";
    const decl = declaration ? { ...Object.fromEntries(DECLARATION_FIELDS.map((f) => [f, String(declaration[f] ?? "0")])), metroCity: Boolean(declaration.metroCity) } : undefined;
    const input = (r: TaxRegime) => ({
      fy,
      regime: r,
      gross: actual.gross.plus(projected.gross),
      basic: actual.basic.plus(projected.basic),
      hra: actual.hra.plus(projected.hra),
      professionalTax: actual.pt.plus(projected.pt),
      employeePf: actual.pf.plus(projected.pf),
      declaration: decl,
    });
    return {
      id: String(e._id),
      code: e.employeeCode,
      name: e.name,
      pan: e.panNumber ?? "",
      department: e.departmentId ? deptBy.get(String(e.departmentId)) ?? "" : "",
      declaration,
      regime,
      monthsPaid: mine.length,
      monthsProjected: k,
      actual,
      projected,
      monthlyTdsNow: d(e.monthlyTds),
      results: { NEW: computeIncomeTax(input("NEW")), OLD: computeIncomeTax(input("OLD")) },
    };
  });
}

/** Tax still to deduct this year and the monthly TDS that spreads it over the months to come. */
export function balanceOf(r: TaxYearRow, regime: TaxRegime = r.regime) {
  const prevTds = d(r.declaration?.previousEmployerTds);
  const balance = Decimal.max(ZERO, r.results[regime].totalTax.minus(r.actual.tds).minus(prevTds));
  const monthly = r.monthsProjected > 0 ? balance.dividedBy(r.monthsProjected).toDecimalPlaces(0, Decimal.ROUND_UP) : ZERO;
  return { prevTds, balance, monthly };
}

/* ------------------------------------------------------------------ */
/* Declarations, projection and calculation sheet                      */
/* ------------------------------------------------------------------ */

/** Each employee's tax declaration for the year, and who hasn't made one. */
export async function taxDeclarationReport(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const list = await taxYear(ctx, fy);
  const rows = list.map((r) => {
    const x = r.declaration;
    const v = (k: string) => money(d(x?.[k]));
    const deductions = ["sec80C", "sec80CCD1B", "sec80D", "sec80E", "sec80G", "sec80TTA", "homeLoanInterest", "otherDeductions"].reduce((t, k) => t.plus(d(x?.[k])), ZERO);
    return {
      employeeCode: r.code,
      name: r.name,
      pan: r.pan,
      department: r.department,
      declarationCode: x?.code ?? "",
      submitted: x ? "Submitted" : "Not submitted",
      regime: REGIME[r.regime],
      rentPaid: v("rentPaid"),
      metroCity: x ? (x.metroCity ? "Yes" : "No") : "",
      sec80C: v("sec80C"),
      sec80CCD1B: v("sec80CCD1B"),
      sec80D: v("sec80D"),
      sec80E: v("sec80E"),
      sec80G: v("sec80G"),
      sec80TTA: v("sec80TTA"),
      homeLoanInterest: v("homeLoanInterest"),
      otherDeductions: v("otherDeductions"),
      totalDeclared: money(deductions),
      otherIncome: v("otherIncome"),
      previousEmployerSalary: v("previousEmployerSalary"),
      previousEmployerTds: v("previousEmployerTds"),
      verified: x ? (x.verified ? "Checked" : "Pending") : "",
    };
  });
  const moneyKeys = ["rentPaid", "sec80C", "sec80CCD1B", "sec80D", "sec80E", "sec80G", "sec80TTA", "homeLoanInterest", "otherDeductions", "totalDeclared", "otherIncome", "previousEmployerSalary", "previousEmployerTds"];
  return {
    title: `Tax Declarations ${fyLabel(fy)}`,
    filterNote: "Employees employed in the year with what they declared under Payroll → Tax Declarations. Without a declaration the new regime applies. Investment amounts count only under the old regime.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "pan", label: "PAN" },
      { key: "department", label: "Department" },
      { key: "declarationCode", label: "Declaration" },
      { key: "regime", label: "Regime" },
      { key: "rentPaid", label: "Rent paid", type: "money" },
      { key: "metroCity", label: "Metro" },
      { key: "sec80C", label: "80C", type: "money" },
      { key: "sec80CCD1B", label: "80CCD(1B)", type: "money" },
      { key: "sec80D", label: "80D", type: "money" },
      { key: "sec80E", label: "80E", type: "money" },
      { key: "sec80G", label: "80G", type: "money" },
      { key: "sec80TTA", label: "80TTA", type: "money" },
      { key: "homeLoanInterest", label: "Home loan interest", type: "money" },
      { key: "otherDeductions", label: "Other deductions", type: "money" },
      { key: "totalDeclared", label: "Total declared", type: "money" },
      { key: "otherIncome", label: "Other income", type: "money" },
      { key: "previousEmployerSalary", label: "Prev. employer salary", type: "money" },
      { key: "previousEmployerTds", label: "Prev. employer TDS", type: "money" },
      { key: "verified", label: "Proofs" },
    ],
    rows,
    totals: sumKeys(rows, moneyKeys),
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Submitted", value: String(rows.filter((r) => r.submitted === "Submitted").length), of: "count:submitted=Submitted" },
      { label: "Old regime", value: String(rows.filter((r) => r.regime === "Old").length), of: "count:regime=Old" },
    ],
    filters: [
      { key: "submitted", label: "Declaration", values: ["Submitted", "Not submitted"] },
      { key: "regime", label: "Regime", values: ["New", "Old"] },
      { key: "verified", label: "Proofs", values: ["Checked", "Pending"] },
    ],
  };
}

/** Each employee's tax for the year, what TDS has covered and the monthly TDS for the rest of it. */
export async function taxProjection(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const list = await taxYear(ctx, fy);
  const rows = list.map((r) => {
    const res = r.results[r.regime];
    const other: TaxRegime = r.regime === "NEW" ? "OLD" : "NEW";
    const saving = r.results[r.regime].totalTax.minus(r.results[other].totalTax);
    const b = balanceOf(r);
    return {
      employeeCode: r.code,
      name: r.name,
      pan: r.pan,
      department: r.department,
      regime: REGIME[r.regime],
      monthsPaid: r.monthsPaid,
      monthsProjected: r.monthsProjected,
      actualGross: money(r.actual.gross),
      projectedGross: money(r.projected.gross),
      annualGross: money(res.grossSalary),
      exemptions: money(res.hraExemption.plus(res.standardDeduction).plus(res.professionalTax)),
      deductions: money(res.deductions.total.plus(res.homeLoanInterest)),
      taxableIncome: money(res.taxableIncome),
      totalTax: money(res.totalTax),
      tdsDeducted: money(r.actual.tds),
      previousTds: money(b.prevTds),
      balance: money(b.balance),
      suggestedMonthlyTds: money(b.monthly),
      monthlyTdsNow: money(r.monthlyTdsNow),
      betterRegime: saving.gt(0) ? `${REGIME[other]} (saves ${saving.toFixed(0)})` : REGIME[r.regime],
      tdsCheck: r.monthsProjected === 0 ? (b.balance.gt(0) ? "Short" : "Covered") : b.monthly.minus(r.monthlyTdsNow).abs().lte(100) ? "On track" : b.monthly.gt(r.monthlyTdsNow) ? "Increase TDS" : "Reduce TDS",
    };
  });
  const moneyKeys = ["actualGross", "projectedGross", "annualGross", "exemptions", "deductions", "taxableIncome", "totalTax", "tdsDeducted", "previousTds", "balance"];
  const totals = sumKeys(rows, moneyKeys);
  return {
    title: `Tax Projection ${fyLabel(fy)}`,
    filterNote:
      "Salary for the year = payslips so far (drafts included) + the present salary structure for each month still to come while employed. Tax under the declared regime (new by default) with the standard deduction, rebate u/s 87A, surcharge and 4% cess; arrears, bonus and perquisites to come are not foreseen. Suggested monthly TDS spreads the balance over the months left; set it as the employee's monthly TDS on the employee record.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "pan", label: "PAN" },
      { key: "department", label: "Department" },
      { key: "regime", label: "Regime" },
      { key: "monthsPaid", label: "Months paid", type: "number" },
      { key: "monthsProjected", label: "Months to come", type: "number" },
      { key: "actualGross", label: "Paid so far", type: "money" },
      { key: "projectedGross", label: "Projected", type: "money" },
      { key: "annualGross", label: "Annual gross", type: "money" },
      { key: "exemptions", label: "Exemptions & std. ded.", type: "money" },
      { key: "deductions", label: "Deductions", type: "money" },
      { key: "taxableIncome", label: "Taxable income", type: "money" },
      { key: "totalTax", label: "Tax for the year", type: "money" },
      { key: "tdsDeducted", label: "TDS so far", type: "money" },
      { key: "previousTds", label: "Prev. employer TDS", type: "money" },
      { key: "balance", label: "Balance tax", type: "money" },
      { key: "suggestedMonthlyTds", label: "Monthly TDS needed", type: "money" },
      { key: "monthlyTdsNow", label: "Monthly TDS now", type: "money" },
      { key: "tdsCheck", label: "TDS check" },
      { key: "betterRegime", label: "Cheaper regime" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Tax for the year", value: totals.totalTax, of: "sum:totalTax" },
      { label: "TDS so far", value: totals.tdsDeducted, of: "sum:tdsDeducted" },
      { label: "Balance", value: totals.balance, of: "sum:balance" },
    ],
    filters: [
      { key: "regime", label: "Regime", values: ["New", "Old"] },
      { key: "tdsCheck", label: "TDS check", values: ["On track", "Increase TDS", "Reduce TDS", "Short", "Covered"] },
    ],
  };
}

/** One employee's tax worked out line by line, under both regimes side by side. */
export async function taxCalculationSheet(ctx: AuthContext, fy: number, employeeId?: string): Promise<HrReportPayload> {
  const list = await taxYear(ctx, fy);
  const people = list.map((r) => ({ id: r.id, label: `${r.code} · ${r.name}` }));
  const r = list.find((x) => x.id === employeeId) ?? list[0];
  const columns = [
    { key: "item", label: "Particulars" },
    { key: "NEW", label: "New regime", type: "money" },
    { key: "OLD", label: "Old regime", type: "money" },
  ];
  if (!r) return { title: `Tax Calculation Sheet ${fyLabel(fy)}`, filterNote: "Nobody was employed in the year.", columns, rows: [], people };

  const both = (f: (x: TaxResult) => Decimal) => ({ NEW: money(f(r.results.NEW)), OLD: money(f(r.results.OLD)) });
  const same = (v: Decimal) => ({ NEW: money(v), OLD: money(v) });
  const bal = { NEW: balanceOf(r, "NEW"), OLD: balanceOf(r, "OLD") };
  const line = (item: string, v: { NEW: string; OLD: string }, bold = false) => ({ item, ...v, ...(bold ? { _bold: true } : {}) });
  const rows = [
    line(`Salary paid so far (${r.monthsPaid} month(s))`, same(r.actual.gross)),
    line(`Salary projected (${r.monthsProjected} month(s) to come)`, same(r.projected.gross)),
    line("Salary from previous employer", same(d(r.declaration?.previousEmployerSalary))),
    line("Gross salary", both((x) => x.grossSalary), true),
    line("Less: HRA exemption, s. 10(13A)", both((x) => x.hraExemption)),
    line("Less: standard deduction, s. 16(ia)", both((x) => x.standardDeduction)),
    line("Less: professional tax, s. 16(iii)", both((x) => x.professionalTax)),
    line("Income chargeable under 'Salaries'", both((x) => x.incomeFromSalary), true),
    line("Less: interest on home loan, s. 24(b)", both((x) => x.homeLoanInterest)),
    line("Add: other income declared", both((x) => x.otherIncome)),
    line("Gross total income", both((x) => x.grossTotalIncome), true),
    line("80C (incl. employee PF)", both((x) => x.deductions.sec80C)),
    line("80CCD(1B) NPS", both((x) => x.deductions.sec80CCD1B)),
    line("80D health insurance", both((x) => x.deductions.sec80D)),
    line("80E education loan", both((x) => x.deductions.sec80E)),
    line("80G donations", both((x) => x.deductions.sec80G)),
    line("80TTA savings interest", both((x) => x.deductions.sec80TTA)),
    line("Other deductions", both((x) => x.deductions.other)),
    line("Total Chapter VI-A deductions", both((x) => x.deductions.total), true),
    line("Taxable income (rounded to ₹10)", both((x) => x.taxableIncome), true),
    line("Tax on taxable income", both((x) => x.taxOnIncome)),
    line("Less: rebate u/s 87A", both((x) => x.rebate)),
    line("Add: surcharge", both((x) => x.surcharge)),
    line("Add: health & education cess 4%", both((x) => x.cess)),
    line("Tax for the year", both((x) => x.totalTax), true),
    line("Less: TDS deducted so far", same(r.actual.tds)),
    line("Less: TDS by previous employer", same(bal.NEW.prevTds)),
    line("Balance tax to deduct", { NEW: money(bal.NEW.balance), OLD: money(bal.OLD.balance) }, true),
    line(`Monthly TDS for the ${r.monthsProjected} month(s) to come`, { NEW: money(bal.NEW.monthly), OLD: money(bal.OLD.monthly) }, true),
  ];
  const cheaper = r.results.NEW.totalTax.lte(r.results.OLD.totalTax) ? "new" : "old";
  return {
    title: `Tax Calculation Sheet ${fyLabel(fy)} · ${r.code} ${r.name}`,
    filterNote: `${r.code} ${r.name}${r.pan ? `, PAN ${r.pan}` : ", PAN missing"}. Declared regime: ${r.regime === "NEW" ? "new" : "old"}${r.declaration ? ` (${r.declaration.code})` : " (no declaration, so the new regime)"}; the ${cheaper} regime costs less. Salary = payslips so far + the present structure for the months to come. Old-regime limits: 80C ₹1,50,000, 80CCD(1B) ₹50,000, home loan interest ₹2,00,000.`,
    columns,
    rows,
    people,
  };
}
