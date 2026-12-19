import Decimal from "decimal.js";
import { AssetAllocation, Employee, HrAsset, OvertimeSetting } from "@/models/hr";
import { HrFine } from "@/models/fines";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, toDay } from "./calendar";
import { employeeLabels, monthLabel, type AnyDoc } from "./common";
import { monthPayroll } from "./payrollRange";
import { overtimeCalculation } from "./overtime";
import { structureGross } from "./salaryStructureMath";

/*
 * Code on Wages, 2019 registers and checks, built from the stored payslips,
 * the overtime calculation and asset returns (nothing is stored):
 *  - Employee Register (Sec. 50): who was paid, days worked, gross / net, bank.
 *  - Register of Wages (Sec. 15–17, 50): wage components, deductions, payment date and mode.
 *  - Register of Deductions (Sec. 18–21): every deduction against the 50% cap, fines against 3%.
 *  - Overtime Register (Sec. 14): overtime hours and pay at not less than twice the normal rate.
 *  - Damage or Loss Register (Sec. 18, 21): recoveries for assets lost or damaged.
 *  - Compliance check: the 50% wages definition, the deduction and fine caps and the overtime rate.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const fmt = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");
const pct = (part: Decimal, whole: Decimal) => (whole.gt(0) ? part.times(100).dividedBy(whole).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1) : "0.0");
const sumKeys = (rows: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2)]));
const GENDER: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };
const MODE: Record<string, string> = { BANK: "Bank transfer", CASH: "Cash", CHEQUE: "Cheque" };

/** Section 18(2): deductions may not exceed half the wages of the wage period. */
export const DEDUCTION_CAP_PERCENT = 50;
/** Section 19(3): fines may not exceed 3% of the wages of the wage period. */
export const FINE_CAP_PERCENT = 3;
/** Section 2(y) proviso: excluded payments above half of all remuneration are wages. */
export const WAGES_SHARE_PERCENT = 50;
/** Section 14: overtime at not less than twice the normal rate of wages. */
export const OVERTIME_MIN_MULTIPLIER = 2;

type Line = { code?: string; label?: string; amount?: unknown };

/**
 * A payslip's earnings and deductions split into the heads the Code's
 * registers name. Wages under Sec. 2(y) are basic + DA + retaining allowance;
 * everything else earned (HRA, conveyance, other allowances, overtime, bonus,
 * other variable pay) is counted as an excluded payment for the 50% test.
 */
export function wageHeads(slip: AnyDoc) {
  const earnings = (slip.earnings ?? []) as Line[];
  const deductions = (slip.deductions ?? []) as Line[];
  const is = (l: Line, re: RegExp) => re.test(String(l.code ?? "")) || re.test(String(l.label ?? ""));
  const e = { basic: ZERO, da: ZERO, retaining: ZERO, hra: ZERO, allowances: ZERO, overtime: ZERO, bonus: ZERO, otherEarnings: ZERO };
  for (const l of earnings) {
    const v = d(l.amount);
    const code = String(l.code ?? "").toUpperCase();
    if (code === "BASIC") e.basic = e.basic.plus(v);
    else if (code === "DA" || is(l, /dearness/i)) e.da = e.da.plus(v);
    else if (is(l, /retain/i)) e.retaining = e.retaining.plus(v);
    else if (code === "HRA") e.hra = e.hra.plus(v);
    else if (["CONV", "SPECIAL", "OTHER"].includes(code) || ((slip.structure?.extraHeads ?? []) as AnyDoc[]).some((h) => String(h.code).toUpperCase() === code)) e.allowances = e.allowances.plus(v);
    else if (code === "OT" || is(l, /overtime/i)) e.overtime = e.overtime.plus(v);
    else if (is(l, /bonus/i)) e.bonus = e.bonus.plus(v);
    else e.otherEarnings = e.otherEarnings.plus(v);
  }
  const x = { pf: ZERO, esi: ZERO, pt: ZERO, tds: ZERO, advances: ZERO, fines: ZERO, damage: ZERO, otherDeductions: ZERO };
  for (const l of deductions) {
    const v = d(l.amount);
    const code = String(l.code ?? "").toUpperCase();
    if (code === "PF" || code === "VPF") x.pf = x.pf.plus(v);
    else if (code === "ESI") x.esi = x.esi.plus(v);
    else if (code === "PT") x.pt = x.pt.plus(v);
    else if (code === "TDS") x.tds = x.tds.plus(v);
    else if (code === "LOAN" || is(l, /advance|loan/i)) x.advances = x.advances.plus(v);
    else if (is(l, /fine/i)) x.fines = x.fines.plus(v);
    else if (is(l, /damage|loss/i)) x.damage = x.damage.plus(v);
    else x.otherDeductions = x.otherDeductions.plus(v);
  }
  const gross = d(slip.grossEarnings);
  const core = e.basic.plus(e.da).plus(e.retaining);
  const excluded = Decimal.max(ZERO, gross.minus(core));
  // Excluded payments beyond half of all remuneration are deemed wages (Sec. 2(y) proviso).
  const deemed = Decimal.max(ZERO, excluded.minus(gross.times(WAGES_SHARE_PERCENT).dividedBy(100)));
  const totalDeductions = d(slip.totalDeductions);
  return { ...e, ...x, gross, core, excluded, deemed, codeWages: core.plus(deemed), totalDeductions, net: d(slip.netPay) };
}

/** What a payslip breaks of the Code: empty when nothing. */
function slipFindings(h: ReturnType<typeof wageHeads>): string[] {
  const out: string[] = [];
  if (h.gross.gt(0) && h.deemed.gt(0)) out.push(`Wages under ${WAGES_SHARE_PERCENT}%`);
  if (h.gross.gt(0) && h.totalDeductions.times(100).gt(h.gross.times(DEDUCTION_CAP_PERCENT))) out.push(`Deductions over ${DEDUCTION_CAP_PERCENT}%`);
  if (h.fines.gt(0) && h.fines.times(100).gt(h.gross.times(FINE_CAP_PERCENT))) out.push(`Fines over ${FINE_CAP_PERCENT}%`);
  return out;
}

/** The month's payslips with their runs (paid on, reference) and the employees' register details. */
async function monthSlips(ctx: AuthContext, year: number, month: number) {
  const { runs, slips, run } = await monthPayroll(ctx.businessId, year, month);
  const runBy = new Map(runs.map((r) => [String(r._id), r]));
  const emps = await Employee.find(
    { businessId: ctx.businessId, _id: { $in: slips.map((s) => s.employeeId) } },
    { gender: 1, fatherOrSpouseName: 1, dateOfBirth: 1, employeeCode: 1 }
  ).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const note = `${runs.map((r) => `${r.runNumber} · ${String(r.status).toLowerCase()}`).join(", ")}.`;
  return { slips, runBy, empBy, run, note, notFinal: runs.some((r) => r.status === "DRAFT") };
}

const draftWarning = (notFinal: boolean): HrReportPayload["issues"] =>
  notFinal ? [{ level: "warning", message: "Part of this month's payroll is still a draft: its figures can change until it is approved." }] : [];

/* ------------------------------------------------------------------ */
/* Employee Register (Sec. 50)                                         */
/* ------------------------------------------------------------------ */

export async function employeeRegister(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips, runBy, empBy, note, notFinal } = await monthSlips(ctx, year, month);
  const rows = slips.map((s, i) => {
    const e = empBy.get(String(s.employeeId));
    const r = runBy.get(String(s.payrollRunId));
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      gender: GENDER[e?.gender] ?? "",
      father: e?.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e?.dateOfBirth),
      designation: s.employee?.designation ?? "",
      department: s.employee?.department ?? "",
      dateOfJoining: fmt(s.employee?.dateOfJoining),
      wageRate: money(structureGross(s.structure ?? {})),
      daysInMonth: s.daysInMonth,
      daysWorked: s.presentDays ?? 0,
      paidLeave: s.paidLeaveDays ?? 0,
      offDays: (s.weeklyOffs ?? 0) + (s.holidays ?? 0),
      lopDays: s.lopDays ?? 0,
      payableDays: s.payableDays,
      gross: money(d(s.grossEarnings)),
      deductions: money(d(s.totalDeductions)),
      net: money(d(s.netPay)),
      paymentMode: MODE[s.employee?.paymentMode ?? "BANK"] ?? s.employee?.paymentMode ?? "",
      bankAccount: s.employee?.bankAccountNumber ?? "",
      ifsc: s.employee?.ifscCode ?? "",
      paidOn: fmt(r?.paidAt),
      reference: r?.paymentReference ?? "",
    };
  });
  const totals = sumKeys(rows, ["gross", "deductions", "net"]);
  return {
    title: `Employee Register ${monthLabel(month, year)}`,
    filterNote: `Code on Wages, 2019 (Sec. 50) and the Central / State Rules. From the month's payroll: ${note} Wage rate = the monthly salary structure; days worked include working days paid as present.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "gender", label: "Gender" },
      { key: "father", label: "Father's / spouse's name" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "designation", label: "Designation" },
      { key: "department", label: "Department" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "wageRate", label: "Wage rate (monthly)", type: "money" },
      { key: "daysInMonth", label: "Days in month", type: "number" },
      { key: "daysWorked", label: "Days worked", type: "number" },
      { key: "paidLeave", label: "Paid leave", type: "number" },
      { key: "offDays", label: "Weekly offs & holidays", type: "number" },
      { key: "lopDays", label: "LOP days", type: "number" },
      { key: "payableDays", label: "Paid days", type: "number" },
      { key: "gross", label: "Gross wages", type: "money" },
      { key: "deductions", label: "Deductions", type: "money" },
      { key: "net", label: "Net paid", type: "money" },
      { key: "paymentMode", label: "Payment mode" },
      { key: "bankAccount", label: "Bank account" },
      { key: "ifsc", label: "IFSC" },
      { key: "paidOn", label: "Paid on", type: "date" },
      { key: "reference", label: "NEFT / payment reference" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Gross wages", value: totals.gross, of: "sum:gross" },
      { label: "Net paid", value: totals.net, of: "sum:net" },
    ],
    filters: [{ key: "paymentMode", label: "Payment mode" }],
    issues: draftWarning(notFinal),
  };
}

/* ------------------------------------------------------------------ */
/* Register of Wages (Sec. 15–17, 50)                                  */
/* ------------------------------------------------------------------ */

export async function wagesRegister(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips, runBy, note, notFinal } = await monthSlips(ctx, year, month);
  const rows = slips.map((s, i) => {
    const h = wageHeads(s);
    const r = runBy.get(String(s.payrollRunId));
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      designation: s.employee?.designation ?? "",
      wageRate: money(structureGross(s.structure ?? {})),
      payableDays: s.payableDays,
      basic: money(h.basic),
      da: money(h.da),
      retaining: money(h.retaining),
      hra: money(h.hra),
      allowances: money(h.allowances),
      overtime: money(h.overtime),
      bonus: money(h.bonus),
      otherEarnings: money(h.otherEarnings),
      gross: money(h.gross),
      pf: money(h.pf),
      esi: money(h.esi),
      pt: money(h.pt),
      tds: money(h.tds),
      advances: money(h.advances),
      fines: money(h.fines),
      damage: money(h.damage),
      otherDeductions: money(h.otherDeductions),
      deductions: money(h.totalDeductions),
      net: money(h.net),
      paidOn: fmt(r?.paidAt),
      paymentMode: MODE[s.employee?.paymentMode ?? "BANK"] ?? s.employee?.paymentMode ?? "",
      reference: r?.paymentReference ?? "",
    };
  });
  const moneyKeys = ["basic", "da", "retaining", "hra", "allowances", "overtime", "bonus", "otherEarnings", "gross", "pf", "esi", "pt", "tds", "advances", "fines", "damage", "otherDeductions", "deductions", "net"];
  const totals = sumKeys(rows, moneyKeys);
  const unpaid = rows.filter((r) => !r.paidOn).length;
  return {
    title: `Register of Wages ${monthLabel(month, year)}`,
    filterNote: `Code on Wages, 2019 (Sec. 15–17, 50). From the month's payroll: ${note} DA and retaining allowance are salary heads coded DA / named "retaining"; fines and damage or loss are deductions whose code or name says so (Variable Pay).`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "designation", label: "Designation" },
      { key: "wageRate", label: "Wage rate", type: "money" },
      { key: "payableDays", label: "Paid days", type: "number" },
      { key: "basic", label: "Basic", type: "money" },
      { key: "da", label: "DA", type: "money" },
      { key: "retaining", label: "Retaining allowance", type: "money" },
      { key: "hra", label: "HRA", type: "money" },
      { key: "allowances", label: "Other allowances", type: "money" },
      { key: "overtime", label: "Overtime wages", type: "money" },
      { key: "bonus", label: "Bonus", type: "money" },
      { key: "otherEarnings", label: "Other earnings", type: "money" },
      { key: "gross", label: "Gross wages", type: "money" },
      { key: "pf", label: "PF", type: "money" },
      { key: "esi", label: "ESI", type: "money" },
      { key: "pt", label: "PT", type: "money" },
      { key: "tds", label: "TDS", type: "money" },
      { key: "advances", label: "Advances / loans", type: "money" },
      { key: "fines", label: "Fines", type: "money" },
      { key: "damage", label: "Damage or loss", type: "money" },
      { key: "otherDeductions", label: "Other deductions", type: "money" },
      { key: "deductions", label: "Total deductions", type: "money" },
      { key: "net", label: "Net paid", type: "money" },
      { key: "paidOn", label: "Date of payment", type: "date" },
      { key: "paymentMode", label: "Mode of payment" },
      { key: "reference", label: "Reference" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Gross wages", value: totals.gross, of: "sum:gross" },
      { label: "Deductions", value: totals.deductions, of: "sum:deductions" },
      { label: "Net paid", value: totals.net, of: "sum:net" },
    ],
    issues: [
      ...(draftWarning(notFinal) ?? []),
      ...(unpaid && !notFinal ? [{ level: "warning" as const, message: `${unpaid} employee(s) have no date of payment yet: mark the payroll paid once wages are credited (Sec. 17 time limits).` }] : []),
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Register of Deductions & Fines (Sec. 18–21)                         */
/* ------------------------------------------------------------------ */

export async function deductionRegister(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips, note, notFinal } = await monthSlips(ctx, year, month);
  const rows = slips.map((s, i) => {
    const h = wageHeads(s);
    const findings = slipFindings(h).filter((f) => !f.startsWith("Wages"));
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      department: s.employee?.department ?? "",
      gross: money(h.gross),
      pf: money(h.pf),
      esi: money(h.esi),
      pt: money(h.pt),
      tds: money(h.tds),
      advances: money(h.advances),
      fines: money(h.fines),
      finePercent: pct(h.fines, h.gross),
      damage: money(h.damage),
      otherDeductions: money(h.otherDeductions),
      deductions: money(h.totalDeductions),
      deductionPercent: pct(h.totalDeductions, h.gross),
      capLeft: money(Decimal.max(ZERO, h.gross.times(DEDUCTION_CAP_PERCENT).dividedBy(100).minus(h.totalDeductions))),
      check: findings.length ? findings.join("; ") : "Within limits",
    };
  });
  const totals = sumKeys(rows, ["gross", "pf", "esi", "pt", "tds", "advances", "fines", "damage", "otherDeductions", "deductions"]);
  const over = rows.filter((r) => r.check !== "Within limits");
  return {
    title: `Register of Deductions & Fines ${monthLabel(month, year)}`,
    filterNote: `Code on Wages, 2019 (Sec. 18–21). From the month's payroll: ${note} Total deductions may not exceed ${DEDUCTION_CAP_PERCENT}% of the wages of the period, and fines ${FINE_CAP_PERCENT}%; % is of gross wages. Fines are deductions whose code or name contains "fine": they may only follow a show-cause, never from anyone under 15, never in instalments, and must be recovered within 90 days of the act.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "gross", label: "Gross wages", type: "money" },
      { key: "pf", label: "PF", type: "money" },
      { key: "esi", label: "ESI", type: "money" },
      { key: "pt", label: "PT", type: "money" },
      { key: "tds", label: "TDS", type: "money" },
      { key: "advances", label: "Advances / loans", type: "money" },
      { key: "fines", label: "Fines", type: "money" },
      { key: "finePercent", label: "Fines %", type: "number" },
      { key: "damage", label: "Damage or loss", type: "money" },
      { key: "otherDeductions", label: "Other deductions", type: "money" },
      { key: "deductions", label: "Total deductions", type: "money" },
      { key: "deductionPercent", label: "Deductions %", type: "number" },
      { key: "capLeft", label: `Left under ${DEDUCTION_CAP_PERCENT}% cap`, type: "money" },
      { key: "check", label: "Check" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Total deductions", value: totals.deductions, of: "sum:deductions" },
      { label: "Over a limit", value: String(over.length), of: "count:check" },
    ],
    filters: [{ key: "check", label: "Check" }],
    issues: [
      ...(draftWarning(notFinal) ?? []),
      ...(over.length ? [{ level: "error" as const, message: `${over.length} employee(s) are over a statutory limit (Sec. 18 / 19): ${over.slice(0, 8).map((r) => r.name).join(", ")}${over.length > 8 ? " …" : ""}. Reduce or reschedule the recoveries.` }] : []),
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Overtime Register (Sec. 14)                                         */
/* ------------------------------------------------------------------ */

export async function overtimeRegister(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const result = await overtimeCalculation(ctx, { year, month });
  const rows = result.rows
    .filter((r) => r.overtimeMinutes > 0 && r.otApplicableAs === "OVERTIME")
    .map((r, i) => {
      const multiplier = d(r.multiplier);
      return {
        sl: i + 1,
        employeeCode: r.employeeCode,
        name: r.name,
        department: r.department,
        setting: r.setting,
        overtimeHours: r.overtimeHours,
        otDays: r.otDays,
        normalRate: r.hourlyRate,
        multiplier: r.multiplier,
        otRate: money(d(r.hourlyRate).times(multiplier)),
        amount: r.amount,
        posted: r.posted !== null && r.posted !== undefined ? "Yes" : "No",
        check: !r.setting ? "No OT setting" : multiplier.lt(OVERTIME_MIN_MULTIPLIER) ? `Below ${OVERTIME_MIN_MULTIPLIER}× normal rate` : "At least 2×",
      };
    });
  const totals = sumKeys(rows, ["amount"]);
  const below = rows.filter((r) => r.check !== "At least 2×");
  const asLeave = result.rows.filter((r) => r.overtimeMinutes > 0 && r.otApplicableAs === "LEAVE").length;
  return {
    title: `Overtime Register ${result.label}`,
    filterNote: `Code on Wages, 2019 (Sec. 14) and the OSH Code. Overtime of OT-applicable employees from attendance (${result.method === "SUMMARY" ? "summary" : "daily"} method). Normal rate = monthly gross ÷ days in the month ÷ shift hours; overtime must be paid at not less than twice that. ${asLeave ? `${asLeave} employee(s) taking overtime as comp-off leave are not listed.` : ""}`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "setting", label: "OT setting" },
      { key: "overtimeHours", label: "OT hours (h:mm)" },
      { key: "otDays", label: "OT days", type: "number" },
      { key: "normalRate", label: "Normal rate / hour", type: "money" },
      { key: "multiplier", label: "Rate (×)", type: "number" },
      { key: "otRate", label: "OT rate / hour", type: "money" },
      { key: "amount", label: "Overtime wages", type: "money" },
      { key: "posted", label: "In payroll" },
      { key: "check", label: "Sec. 14 check" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees with overtime", value: String(rows.length), of: "count" },
      { label: "Overtime wages", value: totals.amount, of: "sum:amount" },
    ],
    filters: [{ key: "check", label: "Sec. 14 check" }],
    issues: below.length
      ? [{ level: "error", message: `${below.length} employee(s) have overtime below twice the normal rate or no OT setting: raise the OT setting's rate to at least ${OVERTIME_MIN_MULTIPLIER}.` }]
      : [],
  };
}

/* ------------------------------------------------------------------ */
/* Damage or Loss Register (Sec. 18, 21)                               */
/* ------------------------------------------------------------------ */

export async function damageLossRegister(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const start = financial ? new Date(Date.UTC(year, 3, 1)) : new Date(Date.UTC(year, 0, 1));
  const end = financial ? new Date(Date.UTC(year + 1, 2, 31)) : new Date(Date.UTC(year, 11, 31));
  const label = financial ? `FY ${year}-${String((year + 1) % 100).padStart(2, "0")}` : String(year);
  const fromIndex = start.getUTCFullYear() * 12 + start.getUTCMonth();
  const toIndex = end.getUTCFullYear() * 12 + end.getUTCMonth();
  const [returns, entered] = await Promise.all([
    AssetAllocation.find({
      businessId: ctx.businessId,
      status: "RETURNED",
      returnedOn: { $gte: start, $lte: end },
      $or: [{ outcome: { $in: ["DAMAGED", "LOST"] } }, { recoveryAmount: { $gt: 0 } }],
    })
      .sort({ returnedOn: 1 })
      .lean<AnyDoc[]>(),
    HrFine.find({ businessId: ctx.businessId, deletedAt: null, status: { $ne: "INACTIVE" }, type: "DAMAGE_LOSS" }).sort({ offenceDate: 1 }).lean<AnyDoc[]>(),
  ]);
  const deductions = entered.filter((f) => {
    const i = f.wageYear * 12 + f.wageMonth - 1;
    return i >= fromIndex && i <= toIndex;
  });
  const [assets, emps] = await Promise.all([
    HrAsset.find({ businessId: ctx.businessId, _id: { $in: returns.map((r) => r.assetId) } }, { assetTag: 1, name: 1, serialNumber: 1 }).lean<AnyDoc[]>(),
    Employee.find(
      { businessId: ctx.businessId, _id: { $in: [...returns, ...deductions].map((r) => r.employeeId) } },
      { employeeCode: 1, name: 1, fatherOrSpouseName: 1, basic: 1, hra: 1, conveyance: 1, specialAllowance: 1, otherAllowance: 1, extraHeads: 1 }
    ).lean<AnyDoc[]>(),
  ]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const assetBy = new Map(assets.map((a) => [String(a._id), a]));
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const who = (id: unknown) => {
    const e = empBy.get(String(id));
    const l = labels.get(String(id));
    return { e, employeeCode: e?.employeeCode ?? "", name: e?.name ?? "", father: e?.fatherOrSpouseName ?? "", designation: [l?.designation, l?.department].filter(Boolean).join(" / ") };
  };
  const capCheck = (e: AnyDoc | undefined, recovery: Decimal, instalments: number) => {
    const wages = e ? structureGross(e) : ZERO;
    const cap = wages.times(DEDUCTION_CAP_PERCENT).dividedBy(100);
    const minInstalments = recovery.gt(0) && cap.gt(0) ? recovery.dividedBy(cap).ceil().toNumber() : recovery.gt(0) ? 1 : 0;
    return { wages, minInstalments, over: cap.gt(0) && recovery.dividedBy(Math.max(1, instalments)).gt(cap) };
  };

  const raw = [
    ...deductions.map((f) => {
      const p = who(f.employeeId);
      const recovery = d(f.amount);
      const c = capCheck(p.e, recovery, f.instalments ?? 1);
      return {
        sortKey: dayKey(toDay(f.offenceDate)),
        source: "Fines & damage master",
        reference: f.code,
        ...p,
        particulars: f.particulars ?? "",
        damageDate: fmt(f.offenceDate),
        showCause: f.showCauseGiven ? `Yes${f.showCauseDate ? `, heard ${fmt(f.showCauseDate).split("-").reverse().join("-")}` : ""}` : "No",
        heardBy: f.heardInPresenceOf ?? "",
        recovery: money(recovery),
        instalments: [`${f.instalments ?? 1} instalment(s)`, f.recoveryDetails, f.realisedOn ? `last on ${fmt(f.realisedOn).split("-").reverse().join("-")}` : ""].filter(Boolean).join("; "),
        minInstalments: c.minInstalments,
        remarks: [f.remarks, f.showCauseGiven ? "" : "No show cause recorded: not deductible", c.over ? `An instalment is over ${DEDUCTION_CAP_PERCENT}% of a month's wages` : "", f.realisedOn ? "Recovered" : "Pending"].filter(Boolean).join("; "),
      };
    }),
    ...returns.map((r) => {
      const a = assetBy.get(String(r.assetId));
      const p = who(r.employeeId);
      const recovery = d(r.recoveryAmount);
      const c = capCheck(p.e, recovery, 1);
      const outcome = r.outcome === "LOST" ? "Lost" : r.outcome === "DAMAGED" ? "Damaged" : "Returned";
      return {
        sortKey: dayKey(toDay(r.returnedOn)),
        source: "Asset return",
        reference: r.allocationNumber,
        ...p,
        particulars: [`${outcome}: ${a ? `${a.assetTag} ${a.name}` : "asset"}${a?.serialNumber ? ` (S/N ${a.serialNumber})` : ""}`, r.conditionAtReturn, r.returnNotes].filter(Boolean).join("; "),
        damageDate: fmt(r.returnedOn),
        showCause: "",
        heardBy: "",
        recovery: money(recovery),
        instalments: recovery.gt(0) ? `At least ${c.minInstalments} instalment(s)` : "",
        minInstalments: c.minInstalments,
        remarks: recovery.gt(0) ? `Record the show-cause hearing in Fines & Damage Deductions before deducting${c.minInstalments > 1 ? `; over ${DEDUCTION_CAP_PERCENT}% of a month's wages` : ""}` : "NIL recovery",
      };
    }),
  ].sort((x, y) => x.sortKey.localeCompare(y.sortKey));
  const rows = raw.map((r, i) => {
    const { sortKey, e, ...shown } = r;
    void sortKey;
    void e;
    return { sl: i + 1, ...shown };
  });
  const totals = sumKeys(rows, ["recovery"]);
  const unheard = deductions.filter((f) => !f.showCauseGiven).length;
  return {
    title: `Register of Deductions for Damage or Loss ${label}`,
    filterNote: `Code on Wages, 2019 (Sec. 18, 21). Deductions entered in Fines & Damage Deductions (type “Damage or loss”) for wage periods in ${label}, and assets returned damaged or lost or charged a recovery. A deduction only for goods expressly entrusted to the employee and lost or damaged by their neglect or default, after they were heard; with all other deductions it may not exceed ${DEDUCTION_CAP_PERCENT}% of a month's wages, so larger amounts are recovered in instalments.`,
    columns: [
      { key: "sl", label: "Sl. no.", type: "number" },
      { key: "employeeCode", label: "Employee ID" },
      { key: "name", label: "Name of employee" },
      { key: "father", label: "Father's / husband's name" },
      { key: "designation", label: "Designation / department" },
      { key: "particulars", label: "Particulars of damage or loss" },
      { key: "damageDate", label: "Date of damage or loss", type: "date" },
      { key: "showCause", label: "Whether show cause given and explanation heard" },
      { key: "heardBy", label: "Name of person in whose presence explanation heard" },
      { key: "recovery", label: "Amount of deduction imposed (Rs.)", type: "money" },
      { key: "instalments", label: "No. of instalments / dates of recovery" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals,
    summary: [
      { label: "Cases", value: String(rows.length), of: "count" },
      { label: "Deductions imposed", value: totals.recovery, of: "sum:recovery" },
    ],
    filters: [{ key: "source", label: "Source", values: ["Fines & damage master", "Asset return"] }],
    issues: unheard ? [{ level: "warning", message: `${unheard} deduction(s) have no show-cause hearing recorded. Sec. 21 allows a deduction only after the employee was given an opportunity of showing cause.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* Register of fines                                                   */
/* ------------------------------------------------------------------ */

/** Register of fines (Sec. 19) for a wage period, from Fines & Damage Deductions (type Fine). */
export async function finesRegister(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const fines = await HrFine.find({ businessId: ctx.businessId, deletedAt: null, status: { $ne: "INACTIVE" }, type: "FINE", wageYear: year, wageMonth: month }).sort({ offenceDate: 1, code: 1 }).lean<AnyDoc[]>();
  const ids = fines.map((f) => f.employeeId);
  const [emps, labels, payroll] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, _id: { $in: ids } }, { employeeCode: 1, name: 1, fatherOrSpouseName: 1, dateOfBirth: 1 }).lean<AnyDoc[]>(),
    employeeLabels(ctx.businessId, ids),
    monthPayroll(ctx.businessId, year, month),
  ]);
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const grossBy = new Map<string, Decimal>();
  for (const s of payroll.slips) grossBy.set(String(s.employeeId), (grossBy.get(String(s.employeeId)) ?? ZERO).plus(d(s.grossEarnings)));
  const period = monthLabel(month, year);
  const totalBy = new Map<string, Decimal>();
  for (const f of fines) totalBy.set(String(f.employeeId), (totalBy.get(String(f.employeeId)) ?? ZERO).plus(d(f.amount)));
  const rows = fines.map((f, i) => {
    const id = String(f.employeeId);
    const e = empBy.get(id);
    const l = labels.get(id);
    const wages = d(f.wagesPayable).gt(0) ? d(f.wagesPayable) : grossBy.get(id) ?? ZERO;
    const share = wages.gt(0) ? (totalBy.get(id) ?? ZERO).times(100).dividedBy(wages) : null;
    const age = e?.dateOfBirth ? Math.floor((toDay(f.offenceDate).getTime() - toDay(e.dateOfBirth).getTime()) / (365.25 * 86_400_000)) : null;
    const days = Math.round((Date.UTC(year, month - 1, 28) - toDay(f.offenceDate).getTime()) / 86_400_000);
    return {
      sl: i + 1,
      employeeCode: e?.employeeCode ?? "",
      name: e?.name ?? "",
      father: e?.fatherOrSpouseName ?? "",
      designation: [l?.designation, l?.department].filter(Boolean).join(" / "),
      act: f.particulars ?? "",
      offenceDate: fmt(f.offenceDate),
      showCause: f.showCauseGiven ? "Y" : "N",
      heardBy: f.heardInPresenceOf ?? "",
      wagePeriod: `${period}${wages.gt(0) ? `: Rs. ${money(wages)}` : ""}`,
      wages: money(wages),
      amount: money(d(f.amount)),
      realisedOn: fmt(f.realisedOn),
      remarks: [
        f.remarks,
        f.showCauseGiven ? "" : "No show cause: a fine can't be imposed",
        share && share.gt(FINE_CAP_PERCENT) ? `Fines are ${share.toDecimalPlaces(1).toFixed(1)}% of wages, over ${FINE_CAP_PERCENT}%` : "",
        wages.eq(0) ? "No wages found for the period" : "",
        age !== null && age < 15 ? "Under 15: can't be fined" : "",
        days > 90 ? "Imposed over 90 days after the act or omission" : "",
      ]
        .filter(Boolean)
        .join("; "),
    };
  });
  const totals = sumKeys(rows, ["amount"]);
  const problems = rows.filter((r) => r.remarks.includes("can't") || r.remarks.includes("over"));
  return {
    title: `Register of Fines ${period}`,
    filterNote: `Code on Wages, 2019 (Sec. 19). Fines entered in Fines & Damage Deductions (type “Fine”) for the wage period ${period}. Wages payable are the amount typed on the fine, else the payslip's gross. A fine is allowed only for an act or omission on the approved list, after a show-cause hearing, up to ${FINE_CAP_PERCENT}% of the wage period's wages, never on a child under 15, never in instalments and within 90 days of the act.`,
    columns: [
      { key: "sl", label: "Sl. no.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name of employee" },
      { key: "father", label: "Father's / husband's name" },
      { key: "designation", label: "Designation / department" },
      { key: "act", label: "Act or omission for which fine imposed" },
      { key: "offenceDate", label: "Date of offence", type: "date" },
      { key: "showCause", label: "Whether show cause given (Y / N)" },
      { key: "heardBy", label: "Name of person in whose presence explanation heard" },
      { key: "wagePeriod", label: "Wage period and wages payable" },
      { key: "amount", label: "Amount of fine imposed (Rs.)", type: "money" },
      { key: "realisedOn", label: "Date on which fine realised", type: "date" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals,
    summary: [
      { label: "Fines", value: String(rows.length), of: "count" },
      { label: "Amount", value: totals.amount, of: "sum:amount" },
    ],
    issues: problems.length ? [{ level: "warning", message: `${problems.length} fine(s) break a rule of Sec. 19; see the remarks.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* Compliance check                                                    */
/* ------------------------------------------------------------------ */

export async function wageCodeCheck(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const [{ slips, note, notFinal }, settings, overtime] = await Promise.all([
    monthSlips(ctx, year, month),
    OvertimeSetting.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }, { name: 1, rateMultiplier: 1 }).lean<AnyDoc[]>(),
    overtimeCalculation(ctx, { year, month }).catch(() => null),
  ]);
  const otBy = new Map((overtime?.rows ?? []).map((r) => [r.employeeId, r]));
  const rows = slips.map((s, i) => {
    const h = wageHeads(s);
    const ot = otBy.get(String(s.employeeId));
    const findings = slipFindings(h);
    if (ot && ot.overtimeMinutes > 0 && ot.otApplicableAs === "OVERTIME" && d(ot.multiplier).lt(OVERTIME_MIN_MULTIPLIER)) findings.push(`Overtime below ${OVERTIME_MIN_MULTIPLIER}×`);
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      department: s.employee?.department ?? "",
      gross: money(h.gross),
      core: money(h.core),
      corePercent: pct(h.core, h.gross),
      excluded: money(h.excluded),
      deemed: money(h.deemed),
      codeWages: money(h.codeWages),
      deductions: money(h.totalDeductions),
      deductionPercent: pct(h.totalDeductions, h.gross),
      fines: money(h.fines),
      otMultiplier: ot?.multiplier ?? "",
      result: findings.length ? findings.join("; ") : "Compliant",
    };
  });
  const lowSettings = settings.filter((s) => d(s.rateMultiplier).lt(OVERTIME_MIN_MULTIPLIER));
  const count = (re: RegExp) => rows.filter((r) => re.test(r.result)).length;
  const wagesShort = count(/Wages under/);
  const dedOver = count(/Deductions over/);
  const finesOver = count(/Fines over/);
  const otLow = count(/Overtime below/);
  const issues: NonNullable<HrReportPayload["issues"]> = [...(draftWarning(notFinal) ?? [])];
  if (wagesShort) issues.push({ level: "warning", message: `${wagesShort} employee(s) have basic + DA + retaining allowance under ${WAGES_SHARE_PERCENT}% of their pay: the excess allowances are deemed wages (column "Deemed wages") for wage-linked dues such as gratuity, bonus and PF. Consider restructuring their salary.` });
  if (dedOver) issues.push({ level: "error", message: `${dedOver} employee(s) have deductions above ${DEDUCTION_CAP_PERCENT}% of wages (Sec. 18).` });
  if (finesOver) issues.push({ level: "error", message: `${finesOver} employee(s) have fines above ${FINE_CAP_PERCENT}% of wages (Sec. 19).` });
  if (otLow) issues.push({ level: "error", message: `${otLow} employee(s) were paid overtime below ${OVERTIME_MIN_MULTIPLIER}× the normal rate (Sec. 14).` });
  if (lowSettings.length) issues.push({ level: "error", message: `OT settings below ${OVERTIME_MIN_MULTIPLIER}× the normal rate: ${lowSettings.map((s) => `${s.name} (${d(s.rateMultiplier).toFixed(2)}×)`).join(", ")}.` });
  return {
    title: `Code on Wages Compliance Check ${monthLabel(month, year)}`,
    filterNote: `From the month's payroll: ${note} Wages (Sec. 2(y)) = basic + DA + retaining allowance; all other earnings are treated as excluded payments, and what they pass beyond ${WAGES_SHARE_PERCENT}% of the gross is deemed wages. Deductions are capped at ${DEDUCTION_CAP_PERCENT}% (Sec. 18), fines at ${FINE_CAP_PERCENT}% (Sec. 19), and overtime is paid at least ${OVERTIME_MIN_MULTIPLIER}× (Sec. 14). Check the result against your State's rules.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "gross", label: "Total remuneration", type: "money" },
      { key: "core", label: "Basic + DA + RA", type: "money" },
      { key: "corePercent", label: "Wages %", type: "number" },
      { key: "excluded", label: "Excluded payments", type: "money" },
      { key: "deemed", label: "Deemed wages (excess)", type: "money" },
      { key: "codeWages", label: "Wages under the Code", type: "money" },
      { key: "deductions", label: "Deductions", type: "money" },
      { key: "deductionPercent", label: "Deductions %", type: "number" },
      { key: "fines", label: "Fines", type: "money" },
      { key: "otMultiplier", label: "OT rate (×)", type: "number" },
      { key: "result", label: "Result" },
    ],
    rows,
    totals: sumKeys(rows, ["gross", "core", "excluded", "deemed", "codeWages", "deductions", "fines"]),
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Compliant", value: String(rows.filter((r) => r.result === "Compliant").length), of: "count:result=Compliant" },
      { label: "Deemed wages", value: money(rows.reduce((t, r) => t.plus(d(r.deemed)), ZERO)), of: "sum:deemed" },
    ],
    filters: [{ key: "result", label: "Result" }],
    issues,
  };
}
