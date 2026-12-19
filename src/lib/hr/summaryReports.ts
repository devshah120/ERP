import Decimal from "decimal.js";
import { Types } from "mongoose";
import { Employee, EmploymentChange, WORKING_STATUSES } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, employeesDuring, monthRange, toDay, todayIn } from "./calendar";
import { businessTimeZone, employeeLabels, monthLabel, type AnyDoc } from "./common";
import { slipsBetween } from "./complianceReports";
import { yearMonths } from "./complianceRegisters";
import { balancesFor } from "./leave";
import { computePayslip } from "./payrollMath";
import { monthPayroll } from "./payrollRange";
import { statutoryRules } from "./payrollSettings";
import { loadSalaryHeads, payslipHeads } from "./salaryHeads";
import { structureGross } from "./salaryStructureMath";
import { ageOn } from "./statutoryForms";

/*
 * Summaries and people reports from the payroll software HR moved from:
 * employee-wise, department-wise, month-wise and gender-wise salary
 * summaries, month-wise overtime, birthdays, joiners and leavers,
 * increments, CTC and the leave balance register. Read from payslips,
 * employment history, leave balances and the salary structure; nothing is
 * stored.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const fmt = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");
const lines = (ls: AnyDoc[] | undefined, codes: string[]) => (ls ?? []).filter((l) => codes.includes(String(l.code))).reduce((t, l) => t.plus(d(l.amount)), ZERO);
const isOvertime = (l: AnyDoc) => String(l.code) === "OT" || /overtime/i.test(String(l.label ?? ""));
const sumKeys = (rows: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.filter((r) => !r._bold).reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2)]));
const GENDER: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };

/** A payslip's figures as the summaries add them up. */
function slipFigures(s: AnyDoc) {
  const pf = lines(s.deductions, ["PF", "VPF"]);
  const esi = lines(s.deductions, ["ESI"]);
  const pt = lines(s.deductions, ["PT"]);
  const tds = lines(s.deductions, ["TDS"]);
  const loans = lines(s.deductions, ["LOAN"]);
  const total = d(s.totalDeductions);
  const employerPf = lines(s.employerContributions, ["PF_ER"]);
  const employerEsi = lines(s.employerContributions, ["ESI_ER"]);
  const gross = d(s.grossEarnings);
  return {
    days: new Decimal(s.payableDays ?? 0),
    gross,
    pf,
    esi,
    pt,
    tds,
    loans,
    other: Decimal.max(ZERO, total.minus(pf).minus(esi).minus(pt).minus(tds).minus(loans)),
    deductions: total,
    net: d(s.netPay),
    employerPf,
    employerEsi,
    cost: gross.plus(employerPf).plus(employerEsi),
    overtime: ((s.earnings ?? []) as AnyDoc[]).filter(isOvertime).reduce((t, l) => t.plus(d(l.amount)), ZERO),
  };
}
type Figures = ReturnType<typeof slipFigures>;
const MONEY_KEYS = ["gross", "pf", "esi", "pt", "tds", "loans", "other", "deductions", "net", "employerPf", "employerEsi", "cost"] as const;
const emptyFigures = (): Figures => ({ days: ZERO, gross: ZERO, pf: ZERO, esi: ZERO, pt: ZERO, tds: ZERO, loans: ZERO, other: ZERO, deductions: ZERO, net: ZERO, employerPf: ZERO, employerEsi: ZERO, cost: ZERO, overtime: ZERO });
const addFigures = (a: Figures, b: Figures): Figures => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as keyof Figures].plus(b[k as keyof Figures])])) as Figures;
const figureCells = (f: Figures) => Object.fromEntries(MONEY_KEYS.map((k) => [k, money(f[k])]));
const FIGURE_COLUMNS = [
  { key: "gross", label: "Gross", type: "money" },
  { key: "pf", label: "PF", type: "money" },
  { key: "esi", label: "ESI", type: "money" },
  { key: "pt", label: "PT", type: "money" },
  { key: "tds", label: "TDS", type: "money" },
  { key: "loans", label: "Loan / advance", type: "money" },
  { key: "other", label: "Other deductions", type: "money" },
  { key: "deductions", label: "Total deductions", type: "money" },
  { key: "net", label: "Net pay", type: "money" },
  { key: "employerPf", label: "Employer PF", type: "money" },
  { key: "employerEsi", label: "Employer ESI", type: "money" },
  { key: "cost", label: "Cost to company", type: "money" },
];

/* ------------------------------------------------------------------ */
/* Salary summaries                                                    */
/* ------------------------------------------------------------------ */

/** Employee annual / month-wise summary: one row per employee, the year's totals and net pay month by month. */
export async function employeeSalarySummary(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = yearMonths(year, financial);
  const slips = await slipsBetween(ctx.businessId, p.start, p.end);
  const acc = new Map<string, { code: string; name: string; department: string; f: Figures; months: Map<string, Decimal> }>();
  for (const s of slips) {
    const id = String(s.employeeId);
    const a = acc.get(id) ?? acc.set(id, { code: s.employee?.code ?? "", name: s.employee?.name ?? "", department: s.employee?.department ?? "", f: emptyFigures(), months: new Map() }).get(id)!;
    const f = slipFigures(s);
    a.f = addFigures(a.f, f);
    a.department = s.employee?.department || a.department;
    const k = `m${s.year}_${s.month}`;
    a.months.set(k, (a.months.get(k) ?? ZERO).plus(f.net));
  }
  const monthCols = p.months.map((m) => ({ key: `m${m.year}_${m.month}`, label: `Net ${monthLabel(m.month, m.year).slice(0, 3)} ${String(m.year).slice(2)}`, type: "money" }));
  const rows = [...acc.values()]
    .sort((x, y) => x.code.localeCompare(y.code))
    .map((a, i) => ({
      sl: i + 1,
      employeeCode: a.code,
      name: a.name,
      department: a.department,
      months: a.months.size,
      days: a.f.days.toNumber(),
      ...figureCells(a.f),
      ...Object.fromEntries(monthCols.map((c) => [c.key, money(a.months.get(c.key) ?? ZERO)])),
    }));
  return {
    title: `Employee Salary Summary ${p.label}`,
    filterNote: `Every employee paid in ${p.label}: the year's days paid, earnings, deductions, net pay and employer contributions, and net pay month by month, from the payslips of every live payroll run.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "months", label: "Months paid", type: "number" },
      { key: "days", label: "Days paid", type: "number" },
      ...FIGURE_COLUMNS,
      ...monthCols,
    ],
    rows,
    totals: sumKeys(rows, [...MONEY_KEYS, ...monthCols.map((c) => c.key)]),
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Net pay", value: sumKeys(rows, ["net"]).net, of: "sum:net" },
    ],
    filters: [{ key: "department", label: "Department" }],
  };
}

/** Department summary for a month. */
export async function departmentSummary(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips } = await monthPayroll(ctx.businessId, year, month);
  const acc = new Map<string, { count: number; f: Figures }>();
  for (const s of slips) {
    const k = s.employee?.department || "No department";
    const a = acc.get(k) ?? acc.set(k, { count: 0, f: emptyFigures() }).get(k)!;
    a.count += 1;
    a.f = addFigures(a.f, slipFigures(s));
  }
  const rows = [...acc.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([department, a]) => ({ department, employees: a.count, days: a.f.days.toNumber(), ...figureCells(a.f) }));
  return {
    title: `Department Summary ${monthLabel(month, year)}`,
    filterNote: `The ${monthLabel(month, year)} payroll (every live run) department by department.`,
    columns: [{ key: "department", label: "Department" }, { key: "employees", label: "Employees", type: "number" }, { key: "days", label: "Days paid", type: "number" }, ...FIGURE_COLUMNS],
    rows,
    totals: { department: "Total", ...sumKeys(rows, [...MONEY_KEYS]) },
    summary: [{ label: "Employees", value: String(slips.length) }],
  };
}

/** Month-wise company summary (the monthly return): the payroll of each month of a year. */
export async function companyMonthwiseSummary(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = yearMonths(year, financial);
  const slips = await slipsBetween(ctx.businessId, p.start, p.end);
  const rows = p.months.map((m) => {
    const mine = slips.filter((s) => s.year === m.year && s.month === m.month);
    const f = mine.map(slipFigures).reduce(addFigures, emptyFigures());
    return { month: monthLabel(m.month, m.year), employees: mine.length, days: f.days.toNumber(), ...figureCells(f) };
  });
  return {
    title: `Month-wise Company Summary ${p.label}`,
    filterNote: `Each month of ${p.label}: employees paid, earnings, statutory and other deductions, net pay and the employer's PF and ESI, from every live payroll run.`,
    columns: [{ key: "month", label: "Month" }, { key: "employees", label: "Employees", type: "number" }, { key: "days", label: "Days paid", type: "number" }, ...FIGURE_COLUMNS],
    rows,
    totals: { month: "Total", ...sumKeys(rows, [...MONEY_KEYS]) },
    summary: [{ label: "Cost to company", value: sumKeys(rows, ["cost"]).cost, of: "sum:cost" }],
  };
}

/** Male / female summary for a month: headcount on the rolls and the payroll, by department. */
export async function genderSummary(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { start, end } = monthRange(year, month);
  const [emps, { slips }] = await Promise.all([employeesDuring(ctx.businessId, start, end), monthPayroll(ctx.businessId, year, month)]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const genderOf = new Map(emps.map((e) => [String(e._id), GENDER[String(e.gender)] ?? "Not given"]));
  const grossBy = new Map<string, Decimal>();
  for (const s of slips) grossBy.set(String(s.employeeId), (grossBy.get(String(s.employeeId)) ?? ZERO).plus(d(s.grossEarnings)));
  const kinds = ["Male", "Female", "Other", "Not given"];
  const acc = new Map<string, Record<string, { n: number; gross: Decimal }>>();
  for (const e of emps) {
    const dept = labels.get(String(e._id))?.department || "No department";
    const a = acc.get(dept) ?? acc.set(dept, Object.fromEntries(kinds.map((k) => [k, { n: 0, gross: ZERO }]))).get(dept)!;
    const g = genderOf.get(String(e._id)) ?? "Not given";
    a[g].n += 1;
    a[g].gross = a[g].gross.plus(grossBy.get(String(e._id)) ?? ZERO);
  }
  const key = (k: string) => k.replace(/\s/g, "").toLowerCase();
  const rows = [...acc.entries()]
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map(([department, a]) => ({
      department,
      ...Object.fromEntries(kinds.flatMap((k) => [[`${key(k)}`, a[k].n], [`${key(k)}Gross`, money(a[k].gross)]])),
      total: kinds.reduce((t, k) => t + a[k].n, 0),
    }));
  const count = (k: string) => rows.reduce((t, r) => t + Number((r as Record<string, unknown>)[key(k)] ?? 0), 0);
  return {
    title: `Male / Female Summary ${monthLabel(month, year)}`,
    filterNote: `Employees on the rolls in ${monthLabel(month, year)} by department and gender, with their gross pay that month. Needed for the equal remuneration and women employees' returns.`,
    columns: [
      { key: "department", label: "Department" },
      ...kinds.flatMap((k) => [
        { key: key(k), label: k, type: "number" },
        { key: `${key(k)}Gross`, label: `${k} gross`, type: "money" },
      ]),
      { key: "total", label: "Total", type: "number" },
    ],
    rows,
    totals: { department: "Total", ...Object.fromEntries(kinds.flatMap((k) => [[key(k), String(count(k))], [`${key(k)}Gross`, sumKeys(rows, [`${key(k)}Gross`])[`${key(k)}Gross`]]])), total: String(rows.reduce((t, r) => t + r.total, 0)) },
    summary: kinds.filter((k) => count(k) > 0).map((k) => ({ label: k, value: String(count(k)), of: `sum:${key(k)}` })),
  };
}

/** Month-wise overtime paid in a year. */
export async function overtimeMonthwise(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = yearMonths(year, financial);
  const slips = await slipsBetween(ctx.businessId, p.start, p.end);
  const rows = p.months.map((m) => {
    const paid = slips.filter((s) => s.year === m.year && s.month === m.month).map((s) => ({ s, ot: slipFigures(s).overtime })).filter((x) => x.ot.gt(0));
    const ot = paid.reduce((t, x) => t.plus(x.ot), ZERO);
    const gross = paid.reduce((t, x) => t.plus(d(x.s.grossEarnings)), ZERO);
    return { month: monthLabel(m.month, m.year), employees: paid.length, amount: money(ot), gross: money(gross), share: gross.gt(0) ? ot.times(100).dividedBy(gross).toDecimalPlaces(1).toFixed(1) : "0.0" };
  });
  return {
    title: `Month-wise Company OT Summary ${p.label}`,
    filterNote: "Overtime paid with salary each month (earnings coded OT or named overtime): employees paid overtime, the amount, and its share of their gross. Hours are in the Overtime Register.",
    columns: [
      { key: "month", label: "Month" },
      { key: "employees", label: "Employees paid OT", type: "number" },
      { key: "amount", label: "Overtime paid", type: "money" },
      { key: "gross", label: "Their gross", type: "money" },
      { key: "share", label: "OT % of gross" },
    ],
    rows,
    totals: { month: "Total", ...sumKeys(rows, ["amount", "gross"]) },
    summary: [{ label: "Overtime paid", value: sumKeys(rows, ["amount"]).amount, of: "sum:amount" }],
  };
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

/** Birthdays in a month, of everyone on the rolls. */
export async function birthdayReport(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, dateOfBirth: { $ne: null } }, { employeeCode: 1, name: 1, dateOfBirth: 1, phone: 1, workEmail: 1 }).lean<AnyDoc[]>();
  const mine = emps.filter((e) => toDay(e.dateOfBirth).getUTCMonth() + 1 === month).sort((a, b) => toDay(a.dateOfBirth).getUTCDate() - toDay(b.dateOfBirth).getUTCDate());
  const labels = await employeeLabels(ctx.businessId, mine.map((e) => e._id));
  const rows = mine.map((e, i) => {
    const dob = toDay(e.dateOfBirth);
    const on = new Date(Date.UTC(year, month - 1, dob.getUTCDate()));
    return {
      sl: i + 1,
      date: `${String(dob.getUTCDate()).padStart(2, "0")} ${monthLabel(month, year).split(" ")[0]}`,
      employeeCode: e.employeeCode,
      name: e.name,
      department: labels.get(String(e._id))?.department ?? "",
      designation: labels.get(String(e._id))?.designation ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      turns: ageOn(e.dateOfBirth, on) ?? "",
      phone: e.phone ?? "",
      email: e.workEmail ?? "",
    };
  });
  return {
    title: `Birthday Report ${monthLabel(month, year)}`,
    filterNote: "Employees on the rolls whose birthday falls in the month, by date.",
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "date", label: "Birthday" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "designation", label: "Designation" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "turns", label: "Turns", type: "number" },
      { key: "phone", label: "Mobile" },
      { key: "email", label: "Work email" },
    ],
    rows,
    summary: [{ label: "Birthdays", value: String(rows.length), of: "count" }],
  };
}

const service = (from: Date, to: Date) => {
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  if (to.getUTCDate() < from.getUTCDate()) months -= 1;
  months = Math.max(0, months);
  return `${Math.floor(months / 12)} y ${months % 12} m`;
};

/** Joining and leaving service report for a calendar or financial year. */
export async function joinLeftReport(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = yearMonths(year, financial);
  const emps = await Employee.find({
    businessId: ctx.businessId,
    deletedAt: null,
    $or: [{ dateOfJoining: { $gte: p.start, $lte: p.end } }, { dateOfExit: { $gte: p.start, $lte: p.end } }],
  }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const events: { kind: string; on: Date; e: AnyDoc }[] = [];
  for (const e of emps) {
    const j = toDay(e.dateOfJoining);
    if (j >= p.start && j <= p.end) events.push({ kind: "Joined", on: j, e });
    if (e.dateOfExit) {
      const x = toDay(e.dateOfExit);
      if (x >= p.start && x <= p.end) events.push({ kind: "Left", on: x, e });
    }
  }
  events.sort((a, b) => a.on.getTime() - b.on.getTime() || a.kind.localeCompare(b.kind));
  const rows = events.map((ev, i) => ({
    sl: i + 1,
    kind: ev.kind,
    date: dayKey(ev.on),
    employeeCode: ev.e.employeeCode,
    name: ev.e.name,
    department: labels.get(String(ev.e._id))?.department ?? "",
    designation: labels.get(String(ev.e._id))?.designation ?? "",
    dateOfJoining: fmt(ev.e.dateOfJoining),
    dateOfExit: fmt(ev.e.dateOfExit),
    service: ev.kind === "Left" ? service(toDay(ev.e.dateOfJoining), ev.on) : "",
    reason: ev.kind === "Left" ? ev.e.exitReason ?? "" : "",
    monthlyGross: money(structureGross(ev.e)),
  }));
  const joined = rows.filter((r) => r.kind === "Joined").length;
  return {
    title: `Joining & Leaving Service Report ${p.label}`,
    filterNote: `Everyone who joined or left in ${p.label}, by date, with length of service and reason for those who left.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "kind", label: "Joined / left" },
      { key: "date", label: "Date", type: "date" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "designation", label: "Designation" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "dateOfExit", label: "Date of leaving", type: "date" },
      { key: "service", label: "Service" },
      { key: "reason", label: "Reason for leaving" },
      { key: "monthlyGross", label: "Monthly gross", type: "money" },
    ],
    rows,
    summary: [
      { label: "Joined", value: String(joined), of: "count:kind=Joined" },
      { label: "Left", value: String(rows.length - joined), of: "count:kind=Left" },
    ],
    filters: [{ key: "kind", label: "Joined / left", values: ["Joined", "Left"] }],
  };
}

/** Increments: salary revisions and promotions effective in a year, the gross before and after. */
export async function incrementReport(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = yearMonths(year, financial);
  const changes = await EmploymentChange.find({ businessId: ctx.businessId, effectiveDate: { $gte: p.start, $lte: p.end }, changeType: { $in: ["SALARY_REVISION", "PROMOTION", "CORRECTION"] } })
    .sort({ effectiveDate: 1 })
    .lean<AnyDoc[]>();
  const ids = [...new Set(changes.map((c) => String(c.employeeId)))].map((id) => new Types.ObjectId(id));
  const [history, emps, labels] = await Promise.all([
    EmploymentChange.find({ businessId: ctx.businessId, employeeId: { $in: ids } }).sort({ effectiveDate: 1, createdAt: 1 }).lean<AnyDoc[]>(),
    Employee.find({ businessId: ctx.businessId, _id: { $in: ids } }, { employeeCode: 1, name: 1, dateOfJoining: 1 }).lean<AnyDoc[]>(),
    employeeLabels(ctx.businessId, ids),
  ]);
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const TYPE: Record<string, string> = { SALARY_REVISION: "Salary revision", PROMOTION: "Promotion", CORRECTION: "Correction" };
  const rows = changes
    .map((c) => {
      const before = history.filter((h) => String(h.employeeId) === String(c.employeeId) && h.effectiveDate < c.effectiveDate).pop();
      const oldGross = before ? structureGross(before.values ?? {}) : ZERO;
      const newGross = structureGross(c.values ?? {});
      return { c, oldGross, newGross };
    })
    .filter((x) => !x.newGross.eq(x.oldGross))
    .map(({ c, oldGross, newGross }, i) => {
      const e = empBy.get(String(c.employeeId));
      const inc = newGross.minus(oldGross);
      return {
        sl: i + 1,
        effectiveDate: fmt(c.effectiveDate),
        employeeCode: e?.employeeCode ?? "",
        name: e?.name ?? "",
        department: labels.get(String(c.employeeId))?.department ?? "",
        designation: labels.get(String(c.employeeId))?.designation ?? "",
        type: TYPE[c.changeType] ?? c.changeType,
        oldGross: money(oldGross),
        newGross: money(newGross),
        increase: money(inc),
        percent: oldGross.gt(0) ? inc.times(100).dividedBy(oldGross).toDecimalPlaces(2).toFixed(2) : "",
        annualImpact: money(inc.times(12)),
        reason: c.reason ?? "",
      };
    });
  return {
    title: `Increment Report ${p.label}`,
    filterNote: `Salary revisions and promotions effective in ${p.label} that changed the monthly gross, from the employment history: gross before and after, the increase and its yearly effect.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "effectiveDate", label: "Effective from", type: "date" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "designation", label: "Designation" },
      { key: "type", label: "Change" },
      { key: "oldGross", label: "Old monthly gross", type: "money" },
      { key: "newGross", label: "New monthly gross", type: "money" },
      { key: "increase", label: "Increase", type: "money" },
      { key: "percent", label: "Increase %" },
      { key: "annualImpact", label: "Yearly impact", type: "money" },
      { key: "reason", label: "Reason" },
    ],
    rows,
    totals: sumKeys(rows, ["oldGross", "newGross", "increase", "annualImpact"]),
    summary: [
      { label: "Increments", value: String(rows.length), of: "count" },
      { label: "Yearly impact", value: sumKeys(rows, ["annualImpact"]).annualImpact, of: "sum:annualImpact" },
    ],
    filters: [{ key: "type", label: "Change" }, { key: "department", label: "Department" }],
  };
}

/** Cost to company of everyone on the rolls, from their present salary structure. */
export async function ctcReport(ctx: AuthContext): Promise<HrReportPayload> {
  const today = todayIn(await businessTimeZone(ctx.businessId));
  const [emps, rules, heads] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, dateOfJoining: { $lte: today } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>(),
    statutoryRules(ctx.businessId),
    loadSalaryHeads(ctx.businessId),
  ]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const month = today.getUTCMonth() + 1;
  const rows = emps.map((e, i) => {
    // A full month's payslip on the present structure: the same PF, ESI and PT maths as payroll.
    const slip = computePayslip({
      structure: {
        basic: d(e.basic),
        hra: d(e.hra),
        conveyance: d(e.conveyance),
        specialAllowance: d(e.specialAllowance),
        otherAllowance: d(e.otherAllowance),
        extraHeads: payslipHeads(e.extraHeads, heads),
        pfApplicable: e.pfApplicable !== false,
        esiApplicable: Boolean(e.esiApplicable),
        ptApplicable: e.ptApplicable !== false,
        professionalTax: d(e.professionalTax),
        monthlyTds: d(e.monthlyTds),
      },
      daysInMonth: 30,
      lopDays: 0,
      loans: [],
      reimbursements: 0,
      rules,
      month,
    });
    const gross = slip.earnings.reduce((t, l) => t.plus(l.amount), ZERO);
    const employerPf = slip.employerContributions.filter((l) => l.code === "PF_ER").reduce((t, l) => t.plus(l.amount), ZERO);
    const employerEsi = slip.employerContributions.filter((l) => l.code === "ESI_ER").reduce((t, l) => t.plus(l.amount), ZERO);
    const deductions = slip.deductions.reduce((t, l) => t.plus(l.amount), ZERO);
    const ctc = gross.plus(employerPf).plus(employerEsi);
    return {
      sl: i + 1,
      employeeCode: e.employeeCode,
      name: e.name,
      department: labels.get(String(e._id))?.department ?? "",
      designation: labels.get(String(e._id))?.designation ?? "",
      basic: money(d(e.basic)),
      hra: money(d(e.hra)),
      allowances: money(gross.minus(d(e.basic)).minus(d(e.hra))),
      gross: money(gross),
      employerPf: money(employerPf),
      employerEsi: money(employerEsi),
      monthlyCtc: money(ctc),
      annualCtc: money(ctc.times(12)),
      deductions: money(deductions),
      takeHome: money(gross.minus(deductions)),
    };
  });
  return {
    title: "CTC Report",
    filterNote: "Everyone on the rolls today: the monthly salary structure, the employer's PF and ESI on it (as payroll would work them out for a full month with today's settings), and the monthly and yearly cost to company. Variable pay, bonus and gratuity are not included.",
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "designation", label: "Designation" },
      { key: "basic", label: "Basic", type: "money" },
      { key: "hra", label: "HRA", type: "money" },
      { key: "allowances", label: "Other allowances", type: "money" },
      { key: "gross", label: "Monthly gross", type: "money" },
      { key: "employerPf", label: "Employer PF", type: "money" },
      { key: "employerEsi", label: "Employer ESI", type: "money" },
      { key: "monthlyCtc", label: "Monthly CTC", type: "money" },
      { key: "annualCtc", label: "Annual CTC", type: "money" },
      { key: "deductions", label: "Employee deductions", type: "money" },
      { key: "takeHome", label: "Take-home", type: "money" },
    ],
    rows,
    totals: sumKeys(rows, ["basic", "hra", "allowances", "gross", "employerPf", "employerEsi", "monthlyCtc", "annualCtc", "deductions", "takeHome"]),
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Annual CTC", value: sumKeys(rows, ["annualCtc"]).annualCtc, of: "sum:annualCtc" },
    ],
    filters: [{ key: "department", label: "Department" }],
  };
}

/** Leave balance register: each employee's balance of each leave type for a year. */
export async function leaveBalanceRegister(ctx: AuthContext, year: number): Promise<HrReportPayload> {
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year, 11, 31));
  const emps = await employeesDuring(ctx.businessId, start, end);
  const [balances, labels] = await Promise.all([balancesFor(ctx.businessId, emps.map((e) => e._id), year), employeeLabels(ctx.businessId, emps.map((e) => e._id))]);
  const rows: Record<string, unknown>[] = [];
  for (const e of emps) {
    for (const b of balances.get(String(e._id)) ?? []) {
      const credited = new Decimal(b.allocated).plus(b.otCredit);
      rows.push({
        employeeCode: e.employeeCode,
        name: e.name,
        department: labels.get(String(e._id))?.department ?? "",
        leaveType: `${b.code} · ${b.name}`,
        paid: b.isPaid ? "Paid" : "Unpaid",
        opening: b.carriedForward,
        credited: credited.toNumber(),
        availed: b.used,
        pending: b.pending,
        balance: b.available,
      });
    }
  }
  return {
    title: `Leave Balance Register ${year}`,
    filterNote: `Each employee's leave in ${year}, type by type: carried forward from last year, credited this year (grant or quota, plus OT days credited), availed (approved), pending approval and the balance available now.`,
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "leaveType", label: "Leave type" },
      { key: "paid", label: "Paid / unpaid" },
      { key: "opening", label: "Opening (carried forward)", type: "number" },
      { key: "credited", label: "Credited", type: "number" },
      { key: "availed", label: "Availed", type: "number" },
      { key: "pending", label: "Pending", type: "number" },
      { key: "balance", label: "Balance", type: "number" },
    ],
    rows,
    summary: [{ label: "Employees", value: String(emps.length), of: "distinct:employeeCode" }],
    filters: [{ key: "leaveType", label: "Leave type" }, { key: "department", label: "Department" }],
  };
}
