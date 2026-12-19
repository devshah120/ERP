import Decimal from "decimal.js";
import type { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { Employee, EmployeeLoan, FnfSettlement, PayrollRun, Payslip, WORKING_STATUSES } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, monthRange, toDay } from "./calendar";
import { ecrAmounts, epsAge, pfEcr, EPS_END_AGE } from "./ecr";
import { employeeLabels, monthLabel, type AnyDoc } from "./common";
import { statutoryRules } from "./payrollSettings";
import { ptFromSlabs } from "./payrollMath";
import { structureGross } from "./salaryStructureMath";
import { ageOn } from "./statutoryForms";

/*
 * Statutory returns, forms and registers built from employees, payslips and
 * loans: PF (left employees, Forms 2, 5, 10C and 19, the trust's ledger,
 * summary and PF loans), ESIC (employee register), professional tax (the
 * monthly return), the register of advances (Form XXII) and the bonus
 * register (Form C). Each returns the HR report table; nothing is stored.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const money = (v: Decimal) => v.toFixed(2);
const fmt = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");
const lineAmount = (lines: AnyDoc[] | undefined, code: string) => d((lines ?? []).find((l) => l.code === code)?.amount);
const sumKeys = (rows: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2)]));
const GENDER: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };
const PAY_MODE: Record<string, string> = { BANK: "by bank", CASH: "in cash", CHEQUE: "by cheque" };
const MARITAL: Record<string, string> = { SINGLE: "Unmarried", MARRIED: "Married", DIVORCED: "Divorced", WIDOWED: "Widowed" };
const listed = (names: string[]) => `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}`;

/** Calendar or financial year as dates and a label. */
function period(year: number, financial: boolean) {
  return financial
    ? { start: new Date(Date.UTC(year, 3, 1)), end: new Date(Date.UTC(year + 1, 2, 31)), label: `FY ${year}-${String((year + 1) % 100).padStart(2, "0")}` }
    : { start: new Date(Date.UTC(year, 0, 1)), end: new Date(Date.UTC(year, 11, 31)), label: String(year) };
}

/** The twelve wage months of a financial year, April first. */
export function fyMonths(fy: number): { year: number; month: number }[] {
  return Array.from({ length: 12 }, (_, i) => (i < 9 ? { year: fy, month: i + 4 } : { year: fy + 1, month: i - 8 }));
}

/** Payslips of the live (not cancelled) runs of the months between two dates, oldest month first. */
export async function slipsBetween(businessId: Types.ObjectId, start: Date, end: Date, extra: Record<string, unknown> = {}): Promise<AnyDoc[]> {
  const from = start.getUTCFullYear() * 12 + start.getUTCMonth();
  const to = end.getUTCFullYear() * 12 + end.getUTCMonth();
  const months = Array.from({ length: to - from + 1 }, (_, i) => ({ year: Math.floor((from + i) / 12), month: ((from + i) % 12) + 1 }));
  const runs = await PayrollRun.find({ businessId, status: { $ne: "CANCELLED" }, $or: months.map((m) => ({ year: m.year, month: m.month })) }, { _id: 1 }).lean<AnyDoc[]>();
  if (runs.length === 0) return [];
  return Payslip.find({ businessId, payrollRunId: { $in: runs.map((r) => r._id) }, ...extra }).sort({ year: 1, month: 1, "employee.code": 1 }).lean<AnyDoc[]>();
}

/** EPFO exit reason code: C cessation (short service), S superannuation, R retirement, D death in service, P permanent disablement. */
export function pfExitCode(e: { employmentStatus?: string; exitReason?: string; dateOfBirth?: Date | null; dateOfExit?: Date | null }, separationType?: string): { code: string; label: string } {
  const reason = String(e.exitReason ?? "").toLowerCase();
  if (/death|died|expired|deceased/.test(reason)) return { code: "D", label: "Death in service" };
  if (/disab/.test(reason)) return { code: "P", label: "Permanent disablement" };
  const retired = separationType === "RETIRED" || e.employmentStatus === "RETIRED";
  if (retired) {
    const age = e.dateOfExit ? ageOn(e.dateOfBirth, toDay(e.dateOfExit)) : null;
    return age !== null && age >= EPS_END_AGE ? { code: "S", label: "Superannuation" } : { code: "R", label: "Retirement" };
  }
  return { code: "C", label: "Cessation (short service)" };
}

/** Service between two dates as "4 y 7 m" and whole months. */
function serviceBetween(from: Date, to: Date): { text: string; months: number } {
  const a = toDay(from);
  const b = toDay(to);
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;
  months = Math.max(0, months);
  return { text: `${Math.floor(months / 12)} y ${months % 12} m`, months };
}

/** Employees who left between two dates, with the separation type of their full & final when there is one. */
async function leavers(ctx: AuthContext, start: Date, end: Date) {
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, dateOfExit: { $gte: start, $lte: end } }).sort({ dateOfExit: 1, employeeCode: 1 }).lean<AnyDoc[]>();
  const fnf = await FnfSettlement.find({ businessId: ctx.businessId, employeeId: { $in: emps.map((e) => e._id) }, status: { $ne: "CANCELLED" } }, { employeeId: 1, separationType: 1 }).lean<AnyDoc[]>();
  const sep = new Map(fnf.map((f) => [String(f.employeeId), f.separationType as string]));
  return emps.map((e) => ({ emp: e, separationType: sep.get(String(e._id)) }));
}

/* ------------------------------------------------------------------ */
/* PF: left employees, Forms 2, 5, 10C and 19                          */
/* ------------------------------------------------------------------ */

/** PF members who left in a month, with the exit code the EPFO portal asks for when marking the exit. */
export async function pfLeftEmployees(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { start, end } = monthRange(year, month);
  const list = (await leavers(ctx, start, end)).filter((l) => l.emp.pfApplicable !== false);
  const last = await Payslip.find({ businessId: ctx.businessId, employeeId: { $in: list.map((l) => l.emp._id) }, status: { $ne: "CANCELLED" } }, { employeeId: 1, year: 1, month: 1, pfWages: 1, grossEarnings: 1 })
    .sort({ year: -1, month: -1 })
    .lean<AnyDoc[]>();
  const lastBy = new Map<string, AnyDoc>();
  for (const s of last) if (!lastBy.has(String(s.employeeId))) lastBy.set(String(s.employeeId), s);
  const rows = list.map(({ emp: e, separationType }) => {
    const exit = pfExitCode(e, separationType);
    const s = lastBy.get(String(e._id));
    const uan = String(e.uanNumber ?? "").replace(/\s+/g, "");
    return {
      employeeCode: e.employeeCode,
      uan,
      pfNumber: e.pfNumber ?? "",
      name: e.name,
      father: e.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      dateOfJoining: fmt(e.dateOfJoining),
      dateOfExit: fmt(e.dateOfExit),
      exitCode: exit.code,
      exitReason: exit.label,
      remarks: e.exitReason ?? "",
      lastWageMonth: s ? monthLabel(s.month, s.year) : "",
      lastEpfWages: s ? money(d(s.pfWages)) : "",
      problem: !uan ? "UAN missing" : !/^\d{12}$/.test(uan) ? "UAN is not 12 digits" : "",
    };
  });
  const missing = rows.filter((r) => r.problem).map((r) => `${r.name} (${r.employeeCode})`);
  return {
    title: `PF Left Employees ${monthLabel(month, year)}`,
    filterNote:
      "PF members whose last working day falls in the month. Mark each exit on the EPFO employer portal (Member → Mark Exit) with the date of exit and the reason code: C cessation, S superannuation, R retirement, D death in service, P permanent disablement. The exit must be marked before the member can claim on Form 19 / 10C.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "uan", label: "UAN" },
      { key: "pfNumber", label: "PF account no." },
      { key: "name", label: "Member name" },
      { key: "father", label: "Father / husband" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "dateOfExit", label: "Date of exit", type: "date" },
      { key: "exitCode", label: "Reason code" },
      { key: "exitReason", label: "Reason" },
      { key: "remarks", label: "Exit remarks" },
      { key: "lastWageMonth", label: "Last wage month" },
      { key: "lastEpfWages", label: "Last EPF wages", type: "money" },
      { key: "problem", label: "To correct" },
    ],
    rows,
    summary: [{ label: "Members left", value: String(rows.length), of: "count" }],
    filters: [{ key: "exitCode", label: "Reason code", values: ["C", "S", "R", "D", "P"] }],
    issues: missing.length ? [{ level: "error", message: `UAN missing or wrong for ${listed(missing)}. Correct it on the employee record before marking the exit.` }] : [],
  };
}

/** PF Form 2 (revised): nomination and declaration, one row per PF member on the rolls. */
export async function pfForm2(ctx: AuthContext): Promise<HrReportPayload> {
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, pfApplicable: { $ne: false } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>();
  const rows = emps.map((e) => {
    const problems = [!e.uanNumber && "UAN missing", !e.fatherOrSpouseName && "Father's / husband's name missing", !e.dateOfBirth && "Date of birth missing", !e.nomineeName && "No nominee"].filter(Boolean);
    return {
      employeeCode: e.employeeCode,
      uan: e.uanNumber ?? "",
      pfNumber: e.pfNumber ?? "",
      name: e.name,
      father: e.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      gender: GENDER[e.gender] ?? "",
      maritalStatus: MARITAL[e.maritalStatus] ?? "",
      permanentAddress: e.permanentAddress ?? "",
      currentAddress: e.currentAddress ?? "",
      dateOfJoining: fmt(e.dateOfJoining),
      nomineeName: e.nomineeName ?? "",
      nomineeRelation: e.nomineeRelation ?? "",
      nomineeDateOfBirth: fmt(e.nomineeDateOfBirth),
      nomineeShare: e.nomineeName ? (e.nomineeShare ?? 100) : "",
      nomineeAddress: e.nomineeAddress ?? "",
      nomineeStatus: e.nomineeName ? "Given" : "Missing",
      problem: problems.join("; "),
    };
  });
  return {
    title: "PF Form 2 (Nomination & Declaration)",
    filterNote:
      "Part A (EPF) and Part B (EPS) of Form 2: the member's particulars and the nominee for the PF amount and the widow / children pension. Members now file e-nomination on the EPFO member portal; this sheet is the employer's copy and the paper form for those who can't. Enter the nominee on the employee record (Nominee section).",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "uan", label: "UAN" },
      { key: "pfNumber", label: "PF account no." },
      { key: "name", label: "Name" },
      { key: "father", label: "Father's / husband's name" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "gender", label: "Sex" },
      { key: "maritalStatus", label: "Marital status" },
      { key: "permanentAddress", label: "Permanent address" },
      { key: "currentAddress", label: "Temporary address" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "nomineeName", label: "Nominee" },
      { key: "nomineeRelation", label: "Relationship" },
      { key: "nomineeDateOfBirth", label: "Nominee's date of birth", type: "date" },
      { key: "nomineeShare", label: "Share %", type: "number" },
      { key: "nomineeAddress", label: "Nominee's address" },
      { key: "problem", label: "To complete" },
    ],
    rows,
    summary: [
      { label: "PF members", value: String(rows.length), of: "count" },
      { label: "Without a nominee", value: String(rows.filter((r) => r.nomineeStatus === "Missing").length), of: "count:nomineeStatus=Missing" },
    ],
    filters: [{ key: "nomineeStatus", label: "Nominee", values: ["Given", "Missing"] }],
  };
}

/** PF Form 5: members joining the fund in a month (the return of new entrants). */
export async function pfForm5(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { start, end } = monthRange(year, month);
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, pfApplicable: { $ne: false }, dateOfJoining: { $gte: start, $lte: end } }).sort({ dateOfJoining: 1, employeeCode: 1 }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const rows = emps.map((e, i) => {
    const prior = (e.previousExperience ?? []) as AnyDoc[];
    return {
      sl: i + 1,
      employeeCode: e.employeeCode,
      uan: e.uanNumber ?? "",
      pfNumber: e.pfNumber ?? "",
      name: e.name,
      father: e.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      gender: GENDER[e.gender] ?? "",
      dateOfJoining: fmt(e.dateOfJoining),
      designation: labels.get(String(e._id))?.designation ?? "",
      previousEmployer: prior.map((p) => p.company).filter(Boolean).join(", "),
      aadhaar: e.aadhaarNumber ?? "",
      remarks: [!e.uanNumber && "UAN to be generated", !e.fatherOrSpouseName && "Father's / husband's name missing", !e.dateOfBirth && "Date of birth missing"].filter(Boolean).join("; "),
    };
  });
  return {
    title: `PF Form 5 ${monthLabel(month, year)}`,
    filterNote:
      "Employees qualifying for membership of the EPF and EPS for the first time in the month. Since the ECR, new members are registered on the portal (UAN allotment) and Form 5 is kept as the employer's register; Form 11 (declaration) is taken from each one.",
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "uan", label: "UAN" },
      { key: "pfNumber", label: "Account no." },
      { key: "name", label: "Name of the member" },
      { key: "father", label: "Father's / husband's name" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "gender", label: "Sex" },
      { key: "dateOfJoining", label: "Date of joining the fund", type: "date" },
      { key: "designation", label: "Designation" },
      { key: "previousEmployer", label: "Previous employment" },
      { key: "aadhaar", label: "Aadhaar" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    summary: [{ label: "New members", value: String(rows.length), of: "count" }],
  };
}

/** A leaver's EPF / EPS contributions over every payslip with us. */
async function contributionsOf(ctx: AuthContext, emps: AnyDoc[]) {
  const slips = await Payslip.find({ businessId: ctx.businessId, employeeId: { $in: emps.map((e) => e._id) }, status: { $in: ["APPROVED", "PAID"] } }).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const out = new Map<string, { employee: Decimal; employerEpf: Decimal; eps: Decimal; epsWages: Decimal; months: number; lastEpsWages: Decimal; last: number }>();
  for (const s of slips) {
    const e = empBy.get(String(s.employeeId));
    const ee = lineAmount(s.deductions, "PF");
    if (ee.lte(0)) continue;
    const a = ecrAmounts({ pfWages: d(s.pfWages), employee: ee, employer: lineAmount(s.employerContributions, "PF_ER"), epsMember: e?.epsApplicable !== false && epsAge(e?.dateOfBirth, s.year, s.month) !== "NO", year: s.year, month: s.month });
    const k = String(s.employeeId);
    const acc = out.get(k) ?? { employee: ZERO, employerEpf: ZERO, eps: ZERO, epsWages: ZERO, months: 0, lastEpsWages: ZERO, last: -1 };
    acc.employee = acc.employee.plus(a.employee);
    acc.employerEpf = acc.employerEpf.plus(a.employer);
    acc.eps = acc.eps.plus(a.eps);
    acc.epsWages = acc.epsWages.plus(a.epsWages);
    if (a.eps.gt(0)) acc.months += 1;
    const n = s.year * 12 + s.month;
    if (n > acc.last) {
      acc.last = n;
      acc.lastEpsWages = a.epsWages;
    }
    out.set(k, acc);
  }
  return out;
}

/** PF Form 19: final settlement of the EPF account of members who left in the period. */
export async function pfForm19(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = period(year, financial);
  const list = (await leavers(ctx, p.start, p.end)).filter((l) => l.emp.pfApplicable !== false);
  const totals = await contributionsOf(ctx, list.map((l) => l.emp));
  const today = toDay(new Date());
  const rows = list.map(({ emp: e, separationType }) => {
    const t = totals.get(String(e._id));
    const exit = pfExitCode(e, separationType);
    const sinceExit = Math.floor((today.getTime() - toDay(e.dateOfExit).getTime()) / 86_400_000);
    return {
      employeeCode: e.employeeCode,
      uan: e.uanNumber ?? "",
      pfNumber: e.pfNumber ?? "",
      name: e.name,
      father: e.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      dateOfJoining: fmt(e.dateOfJoining),
      dateOfExit: fmt(e.dateOfExit),
      exitCode: exit.code,
      exitReason: exit.label,
      employeeShare: money(t?.employee ?? ZERO),
      employerShare: money(t?.employerEpf ?? ZERO),
      total: money((t?.employee ?? ZERO).plus(t?.employerEpf ?? ZERO)),
      pan: e.panNumber ?? "",
      aadhaar: e.aadhaarNumber ?? "",
      bankName: e.bankName ?? "",
      bankAccountNumber: e.bankAccountNumber ?? "",
      ifsc: e.ifscCode ?? "",
      claimable: exit.code === "C" && sinceExit < 60 ? `After ${60 - sinceExit} more day(s)` : "Now",
      remarks: [!e.uanNumber && "UAN missing", !e.bankAccountNumber && "Bank account missing", !e.panNumber && "PAN missing (TDS at the higher rate on a taxable withdrawal)"].filter(Boolean).join("; "),
    };
  });
  return {
    title: `PF Form 19 ${p.label}`,
    filterNote:
      "Members who left in the period, with the EPF they and the employer paid in while with you (from approved payrolls, without interest or earlier service). A member who left by resignation can claim on Form 19 after two months without employment; a withdrawal before five years of continuous service is taxable. The claim is filed online by the member on the UAN portal (or on paper, attested by the employer).",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "uan", label: "UAN" },
      { key: "pfNumber", label: "PF account no." },
      { key: "name", label: "Member name" },
      { key: "father", label: "Father / husband" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "dateOfJoining", label: "Joined", type: "date" },
      { key: "dateOfExit", label: "Left", type: "date" },
      { key: "exitCode", label: "Reason code" },
      { key: "exitReason", label: "Reason" },
      { key: "employeeShare", label: "Employee share", type: "money" },
      { key: "employerShare", label: "Employer share (EPF)", type: "money" },
      { key: "total", label: "Total EPF", type: "money" },
      { key: "pan", label: "PAN" },
      { key: "aadhaar", label: "Aadhaar" },
      { key: "bankName", label: "Bank" },
      { key: "bankAccountNumber", label: "Account no." },
      { key: "ifsc", label: "IFSC" },
      { key: "claimable", label: "Can claim" },
      { key: "remarks", label: "To complete" },
    ],
    rows,
    totals: sumKeys(rows, ["employeeShare", "employerShare", "total"]),
    summary: [
      { label: "Members", value: String(rows.length), of: "count" },
      { label: "Total EPF", value: sumKeys(rows, ["total"]).total, of: "sum:total" },
    ],
  };
}

/** PF Form 10C: withdrawal benefit or scheme certificate (EPS) for members who left in the period. */
export async function pfForm10c(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = period(year, financial);
  const list = (await leavers(ctx, p.start, p.end)).filter((l) => l.emp.pfApplicable !== false);
  const totals = await contributionsOf(ctx, list.map((l) => l.emp));
  const rows = list.map(({ emp: e, separationType }) => {
    const t = totals.get(String(e._id));
    const exit = pfExitCode(e, separationType);
    const service = serviceBetween(e.dateOfJoining, e.dateOfExit);
    const age = ageOn(e.dateOfBirth, toDay(e.dateOfExit));
    // Pension needs 10 years of eligible service (9 years 6 months rounds up); before that the member takes the withdrawal benefit.
    const benefit = age !== null && age >= EPS_END_AGE && service.months >= 114 ? "Monthly pension (Form 10D)" : service.months >= 114 ? "Scheme certificate" : "Withdrawal benefit";
    return {
      employeeCode: e.employeeCode,
      uan: e.uanNumber ?? "",
      name: e.name,
      father: e.fatherOrSpouseName ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      ageAtExit: age ?? "",
      dateOfJoining: fmt(e.dateOfJoining),
      dateOfExit: fmt(e.dateOfExit),
      exitCode: exit.code,
      service: service.text,
      epsMonths: t?.months ?? 0,
      epsWages: money(t?.epsWages ?? ZERO),
      lastEpsWages: money(t?.lastEpsWages ?? ZERO),
      epsContribution: money(t?.eps ?? ZERO),
      benefit,
      remarks: [e.epsApplicable === false && "Not an EPS member", !e.uanNumber && "UAN missing", !e.dateOfBirth && "Date of birth missing"].filter(Boolean).join("; "),
    };
  });
  return {
    title: `PF Form 10C ${p.label}`,
    filterNote:
      "The pension (EPS) side of a leaver's account. Under 10 years of eligible service (9 years 6 months counts as 10) the member takes the withdrawal benefit, worked out by EPFO from Table D on the service and the last wages; with 10 years or more they take a scheme certificate, or a pension on Form 10D from age 58. Service and contributions here are with you only, from approved payrolls.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "uan", label: "UAN" },
      { key: "name", label: "Member name" },
      { key: "father", label: "Father / husband" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "ageAtExit", label: "Age at exit", type: "number" },
      { key: "dateOfJoining", label: "Joined", type: "date" },
      { key: "dateOfExit", label: "Left", type: "date" },
      { key: "exitCode", label: "Reason code" },
      { key: "service", label: "Service" },
      { key: "epsMonths", label: "EPS months", type: "number" },
      { key: "epsWages", label: "EPS wages (total)", type: "money" },
      { key: "lastEpsWages", label: "Last EPS wages", type: "money" },
      { key: "epsContribution", label: "EPS contribution", type: "money" },
      { key: "benefit", label: "Benefit" },
      { key: "remarks", label: "To complete" },
    ],
    rows,
    totals: sumKeys(rows, ["epsWages", "epsContribution"]),
    summary: [{ label: "Members", value: String(rows.length), of: "count" }],
    filters: [{ key: "benefit", label: "Benefit", values: ["Withdrawal benefit", "Scheme certificate", "Monthly pension (Form 10D)"] }],
  };
}

/* ------------------------------------------------------------------ */
/* PF trust: ledger and summary                                        */
/* ------------------------------------------------------------------ */

/** Each wage month of a financial year that has a payroll, with its ECR figures. */
export async function fyEcr(ctx: AuthContext, fy: number) {
  const out: { year: number; month: number; ecr: Awaited<ReturnType<typeof pfEcr>> }[] = [];
  for (const m of fyMonths(fy)) {
    try {
      out.push({ ...m, ecr: await pfEcr(ctx, m.year, m.month) });
    } catch (err) {
      if (!(err instanceof AppError && err.code === "NO_PAYROLL")) throw err;
    }
  }
  return out;
}

/** PF ledger (member's annual account, Form 3A): month by month EPF and EPS, with PF loans taken and repaid. */
export async function pfLedger(ctx: AuthContext, fy: number, employeeId?: string): Promise<HrReportPayload> {
  const months = await fyEcr(ctx, fy);
  const fyLabel = `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
  const byEmp = new Map<string, { code: string; name: string; uan: string; months: { label: string; r: AnyDoc }[] }>();
  for (const m of months) {
    for (const r of m.ecr.rows) {
      const g = byEmp.get(r.employeeId) ?? byEmp.set(r.employeeId, { code: r.employeeCode, name: r.name, uan: r.uan, months: [] }).get(r.employeeId)!;
      g.months.push({ label: monthLabel(m.month, m.year), r });
    }
  }
  const people = [...byEmp.entries()].sort((a, b) => a[1].code.localeCompare(b[1].code)).map(([id, g]) => ({ id, label: `${g.code} · ${g.name}` }));
  const chosen = employeeId && byEmp.has(employeeId) ? [employeeId] : [...byEmp.keys()].sort((a, b) => byEmp.get(a)!.code.localeCompare(byEmp.get(b)!.code));

  const { start, end } = { start: new Date(Date.UTC(fy, 3, 1)), end: new Date(Date.UTC(fy + 1, 2, 31)) };
  const loans = await EmployeeLoan.find({ businessId: ctx.businessId, loanType: "PF_LOAN", employeeId: { $in: chosen }, status: { $in: ["ACTIVE", "CLOSED"] } }).lean<AnyDoc[]>();
  const loanBy = new Map<string, { withdrawn: Map<string, Decimal>; repaid: Map<string, Decimal> }>();
  for (const l of loans) {
    const g = loanBy.get(String(l.employeeId)) ?? loanBy.set(String(l.employeeId), { withdrawn: new Map(), repaid: new Map() }).get(String(l.employeeId))!;
    const issued = toDay(l.issueDate);
    if (issued >= start && issued <= end) {
      const k = monthLabel(issued.getUTCMonth() + 1, issued.getUTCFullYear());
      g.withdrawn.set(k, (g.withdrawn.get(k) ?? ZERO).plus(d(l.amount)));
    }
    for (const rp of (l.repayments ?? []) as AnyDoc[]) {
      if (!rp.month || !rp.year) continue;
      const k = monthLabel(rp.month, rp.year);
      g.repaid.set(k, (g.repaid.get(k) ?? ZERO).plus(d(rp.amount)));
    }
  }

  const rows: Record<string, unknown>[] = [];
  for (const id of chosen) {
    const g = byEmp.get(id)!;
    const loan = loanBy.get(id);
    let ee = ZERO;
    let er = ZERO;
    let eps = ZERO;
    let wages = ZERO;
    let wdr = ZERO;
    let rep = ZERO;
    for (const { label, r } of g.months) {
      const withdrawn = loan?.withdrawn.get(label) ?? ZERO;
      const repaid = loan?.repaid.get(label) ?? ZERO;
      ee = ee.plus(r.eeShare);
      er = er.plus(r.erShare);
      eps = eps.plus(r.epsShare);
      wages = wages.plus(r.epfWages);
      wdr = wdr.plus(withdrawn);
      rep = rep.plus(repaid);
      rows.push({
        employeeCode: g.code,
        name: g.name,
        uan: g.uan,
        month: label,
        epfWages: money(d(r.epfWages)),
        employeeShare: money(d(r.eeShare)),
        employerShare: money(d(r.erShare)),
        epsShare: money(d(r.epsShare)),
        ncpDays: r.ncpDays,
        loanWithdrawn: money(withdrawn),
        loanRepaid: money(repaid),
        balance: money(ee.plus(er).minus(wdr).plus(rep)),
      });
    }
    rows.push({
      _bold: true,
      _subtotal: true,
      employeeCode: g.code,
      name: g.name,
      uan: g.uan,
      month: "Total",
      epfWages: money(wages),
      employeeShare: money(ee),
      employerShare: money(er),
      epsShare: money(eps),
      ncpDays: "",
      loanWithdrawn: money(wdr),
      loanRepaid: money(rep),
      balance: money(ee.plus(er).minus(wdr).plus(rep)),
    });
  }
  return {
    title: `PF Ledger ${fyLabel}`,
    filterNote:
      "The member's annual contribution card (Form 3A): EPF wages, the employee's and employer's EPF share and EPS, month by month from the ECR. Balance = contributions in the year less PF loans paid out plus loans repaid; the opening balance and the interest your PF trust declares are added in the trust's books. Choose an employee to print one ledger.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Member" },
      { key: "uan", label: "UAN" },
      { key: "month", label: "Wage month" },
      { key: "epfWages", label: "EPF wages", type: "money" },
      { key: "employeeShare", label: "Employee share", type: "money" },
      { key: "employerShare", label: "Employer share (EPF)", type: "money" },
      { key: "epsShare", label: "EPS", type: "money" },
      { key: "ncpDays", label: "NCP days", type: "number" },
      { key: "loanWithdrawn", label: "PF loan taken", type: "money" },
      { key: "loanRepaid", label: "PF loan repaid", type: "money" },
      { key: "balance", label: "Year's balance", type: "money" },
    ],
    rows,
    summary: [{ label: "Members", value: String(chosen.length), of: "distinct:employeeCode" }],
    people,
  };
}

/** PF summary: month by month totals of the financial year, as on the challans. */
export async function pfSummary(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const months = await fyEcr(ctx, fy);
  const rows = months.map(({ year, month, ecr }) => {
    const sum = (k: "grossWages" | "epfWages" | "epsWages" | "edliWages" | "eeShare" | "erShare" | "epsShare") => ecr.rows.reduce((t, r) => t.plus(r[k]), ZERO);
    return {
      month: monthLabel(month, year),
      status: ecr.run.status,
      members: ecr.rows.length,
      grossWages: money(sum("grossWages")),
      epfWages: money(sum("epfWages")),
      epsWages: money(sum("epsWages")),
      edliWages: money(sum("edliWages")),
      employeeShare: money(sum("eeShare")),
      employerShare: money(sum("erShare")),
      account1: money(ecr.challan.account1),
      account10: money(ecr.challan.account10),
      account2: money(ecr.challan.account2),
      account21: money(ecr.challan.account21),
      total: money(ecr.challan.total),
    };
  });
  const keys = ["grossWages", "epfWages", "epsWages", "edliWages", "employeeShare", "employerShare", "account1", "account10", "account2", "account21", "total"];
  const totals = sumKeys(rows, keys);
  return {
    title: `PF Summary FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`,
    filterNote: "Each wage month's ECR added up: A/c 1 EPF (employee + employer), A/c 10 EPS, A/c 2 administration, A/c 21 EDLI. Challan figures are estimates with the usual charges; the portal's challan is final. Months without a payroll are left out.",
    columns: [
      { key: "month", label: "Wage month" },
      { key: "status", label: "Payroll" },
      { key: "members", label: "Members", type: "number" },
      { key: "grossWages", label: "Gross wages", type: "money" },
      { key: "epfWages", label: "EPF wages", type: "money" },
      { key: "epsWages", label: "EPS wages", type: "money" },
      { key: "edliWages", label: "EDLI wages", type: "money" },
      { key: "employeeShare", label: "Employee share", type: "money" },
      { key: "employerShare", label: "Employer EPF", type: "money" },
      { key: "account1", label: "A/c 1", type: "money" },
      { key: "account10", label: "A/c 10", type: "money" },
      { key: "account2", label: "A/c 2", type: "money" },
      { key: "account21", label: "A/c 21", type: "money" },
      { key: "total", label: "Challan total", type: "money" },
    ],
    rows,
    totals,
    summary: [
      { label: "Months", value: String(rows.length), of: "count" },
      { label: "EPF (A/c 1)", value: totals.account1, of: "sum:account1" },
      { label: "EPS (A/c 10)", value: totals.account10, of: "sum:account10" },
      { label: "Challans", value: totals.total, of: "sum:total" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* PF loans                                                            */
/* ------------------------------------------------------------------ */

const LOAN_STATUS: Record<string, string> = { ACTIVE: "Active", CLOSED: "Closed", REQUESTED: "Requested", REJECTED: "Rejected", CANCELLED: "Cancelled" };

async function pfLoans(ctx: AuthContext, filter: Record<string, unknown>) {
  const loans = await EmployeeLoan.find({ businessId: ctx.businessId, loanType: "PF_LOAN", ...filter }).sort({ issueDate: 1, loanNumber: 1 }).lean<AnyDoc[]>();
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: loans.map((l) => l.employeeId) } }, { employeeCode: 1, name: 1, uanNumber: 1, bankName: 1, bankAccountNumber: 1, ifscCode: 1 }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  return loans.map((l) => ({ loan: l, emp: empBy.get(String(l.employeeId)) ?? {}, department: labels.get(String(l.employeeId))?.department ?? "" }));
}

const instalments = (amount: Decimal, emi: Decimal) => (emi.gt(0) ? amount.dividedBy(emi).toDecimalPlaces(0, Decimal.ROUND_UP).toNumber() : 0);
const NOT_LIVE = ["REQUESTED", "REJECTED", "CANCELLED"];

/** Every PF loan issued in the period. */
export async function pfLoanRegister(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = period(year, financial);
  const list = await pfLoans(ctx, { status: { $nin: NOT_LIVE }, issueDate: { $gte: p.start, $lte: p.end } });
  const rows = list.map(({ loan: l, emp: e, department }) => {
    const amount = d(l.amount);
    const repaid = d(l.repaidAmount);
    return {
      loanNumber: l.loanNumber,
      employeeCode: e.employeeCode ?? "",
      name: e.name ?? "",
      uan: e.uanNumber ?? "",
      department,
      issueDate: fmt(l.issueDate),
      purpose: l.reason ?? "",
      amount: money(amount),
      emiAmount: money(d(l.emiAmount)),
      instalments: instalments(amount, d(l.emiAmount)),
      startMonth: monthLabel(l.startMonth, l.startYear),
      repaid: money(repaid),
      outstanding: money(amount.minus(repaid)),
      status: LOAN_STATUS[l.status] ?? l.status,
    };
  });
  return {
    title: `PF Loan Register ${p.label}`,
    filterNote: "PF loans (loan type \"PF loan\") issued in the period, from your own PF trust, and what has been recovered so far.",
    columns: [
      { key: "loanNumber", label: "Loan" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Member" },
      { key: "uan", label: "UAN" },
      { key: "department", label: "Department" },
      { key: "issueDate", label: "Issued", type: "date" },
      { key: "purpose", label: "Purpose" },
      { key: "amount", label: "Amount", type: "money" },
      { key: "emiAmount", label: "Instalment", type: "money" },
      { key: "instalments", label: "Instalments", type: "number" },
      { key: "startMonth", label: "Recovery from" },
      { key: "repaid", label: "Recovered", type: "money" },
      { key: "outstanding", label: "Outstanding", type: "money" },
      { key: "status", label: "Status" },
    ],
    rows,
    totals: sumKeys(rows, ["amount", "repaid", "outstanding"]),
    summary: [
      { label: "Loans", value: String(rows.length), of: "count" },
      { label: "Issued", value: sumKeys(rows, ["amount"]).amount, of: "sum:amount" },
    ],
    filters: [{ key: "status", label: "Status", values: ["Active", "Closed"] }],
  };
}

/** PF loans still being recovered. */
export async function pfLoanOutstanding(ctx: AuthContext): Promise<HrReportPayload> {
  const list = await pfLoans(ctx, { status: "ACTIVE" });
  const rows = list.map(({ loan: l, emp: e, department }) => {
    const outstanding = d(l.amount).minus(d(l.repaidAmount));
    const emi = d(l.emiAmount);
    const left = instalments(Decimal.max(outstanding, 0), emi);
    const lastRepaid = ((l.repayments ?? []) as AnyDoc[]).filter((r) => r.month && r.year).sort((a, b) => b.year - a.year || b.month - a.month)[0];
    const from = lastRepaid ? lastRepaid.year * 12 + lastRepaid.month : l.startYear * 12 + l.startMonth - 1;
    const endN = from + left;
    return {
      loanNumber: l.loanNumber,
      employeeCode: e.employeeCode ?? "",
      name: e.name ?? "",
      uan: e.uanNumber ?? "",
      department,
      issueDate: fmt(l.issueDate),
      amount: money(d(l.amount)),
      emiAmount: money(emi),
      repaid: money(d(l.repaidAmount)),
      outstanding: money(outstanding),
      instalmentsLeft: left,
      lastRecovery: lastRepaid ? monthLabel(lastRepaid.month, lastRepaid.year) : "",
      expectedClosure: left > 0 ? monthLabel(((endN - 1) % 12) + 1, Math.floor((endN - 1) / 12)) : "",
    };
  });
  return {
    title: "PF Loan Outstanding",
    filterNote: "Active PF loans with what is still to be recovered and, at the present instalment, the month the last one falls in.",
    columns: [
      { key: "loanNumber", label: "Loan" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Member" },
      { key: "uan", label: "UAN" },
      { key: "department", label: "Department" },
      { key: "issueDate", label: "Issued", type: "date" },
      { key: "amount", label: "Amount", type: "money" },
      { key: "emiAmount", label: "Instalment", type: "money" },
      { key: "repaid", label: "Recovered", type: "money" },
      { key: "outstanding", label: "Outstanding", type: "money" },
      { key: "instalmentsLeft", label: "Instalments left", type: "number" },
      { key: "lastRecovery", label: "Last recovery" },
      { key: "expectedClosure", label: "Expected to close" },
    ],
    rows,
    totals: sumKeys(rows, ["amount", "repaid", "outstanding"]),
    summary: [
      { label: "Active loans", value: String(rows.length), of: "count" },
      { label: "Outstanding", value: sumKeys(rows, ["outstanding"]).outstanding, of: "sum:outstanding" },
    ],
  };
}

/** PF loan instalments recovered in a wage month. */
export async function pfLoanDeduction(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const list = await pfLoans(ctx, { status: { $nin: NOT_LIVE }, repayments: { $elemMatch: { year, month } } });
  const rows = list.flatMap(({ loan: l, emp: e, department }) => {
    const reps = ((l.repayments ?? []) as AnyDoc[]).filter((r) => r.year === year && r.month === month);
    // Outstanding after this month: everything repaid up to and including it.
    const upTo = ((l.repayments ?? []) as AnyDoc[]).filter((r) => r.year * 12 + r.month <= year * 12 + month).reduce((t, r) => t.plus(d(r.amount)), ZERO);
    return reps.map((r) => ({
      loanNumber: l.loanNumber,
      employeeCode: e.employeeCode ?? "",
      name: e.name ?? "",
      uan: e.uanNumber ?? "",
      department,
      loanAmount: money(d(l.amount)),
      deducted: money(d(r.amount)),
      via: r.fnfSettlementId ? "Full & final" : (r.claimIds ?? []).length > 0 ? "Claims set off" : r.payrollRunId ? "Payroll" : "Direct",
      outstandingAfter: money(d(l.amount).minus(upTo)),
    }));
  });
  return {
    title: `PF Loan Deduction ${monthLabel(month, year)}`,
    filterNote: "PF loan instalments recovered in the month, to be credited back to each member's account in the PF trust.",
    columns: [
      { key: "loanNumber", label: "Loan" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Member" },
      { key: "uan", label: "UAN" },
      { key: "department", label: "Department" },
      { key: "loanAmount", label: "Loan amount", type: "money" },
      { key: "deducted", label: "Recovered", type: "money" },
      { key: "via", label: "How" },
      { key: "outstandingAfter", label: "Outstanding after", type: "money" },
    ],
    rows,
    totals: sumKeys(rows, ["deducted"]),
    summary: [
      { label: "Members", value: String(rows.length), of: "count" },
      { label: "Recovered", value: sumKeys(rows, ["deducted"]).deducted, of: "sum:deducted" },
    ],
  };
}

/** PF loans paid out in the period, as a bank payment sheet. */
export async function pfLoanBankStatement(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = period(year, financial);
  const list = await pfLoans(ctx, { status: { $nin: NOT_LIVE }, issueDate: { $gte: p.start, $lte: p.end } });
  const rows = list.map(({ loan: l, emp: e }) => ({
    issueDate: fmt(l.issueDate),
    loanNumber: l.loanNumber,
    employeeCode: e.employeeCode ?? "",
    name: e.name ?? "",
    bankName: e.bankName ?? "",
    accountNumber: e.bankAccountNumber ?? "",
    ifsc: e.ifscCode ?? "",
    amount: money(d(l.amount)),
    narration: `PF loan ${l.loanNumber}`,
    problem: [!e.bankAccountNumber && "Account number missing", !e.ifscCode && "IFSC missing"].filter(Boolean).join("; "),
  }));
  return {
    title: `Bank Statement for PF Loan ${p.label}`,
    filterNote: "PF loans issued in the period with the member's salary account, to upload to the PF trust's bank.",
    columns: [
      { key: "issueDate", label: "Date", type: "date" },
      { key: "loanNumber", label: "Loan" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Beneficiary" },
      { key: "bankName", label: "Bank" },
      { key: "accountNumber", label: "Account number" },
      { key: "ifsc", label: "IFSC" },
      { key: "amount", label: "Amount", type: "money" },
      { key: "narration", label: "Narration" },
      { key: "problem", label: "To correct" },
    ],
    rows,
    totals: sumKeys(rows, ["amount"]),
    summary: [
      { label: "Payments", value: String(rows.length), of: "count" },
      { label: "Total", value: sumKeys(rows, ["amount"]).amount, of: "sum:amount" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* ESIC                                                                */
/* ------------------------------------------------------------------ */

/** ESIC register of employees (the particulars of Form 1 / Form 7 for each insured person on the rolls). */
export async function esicRegister(ctx: AuthContext): Promise<HrReportPayload> {
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, esiApplicable: true }).sort({ employeeCode: 1 }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const rows = emps.map((e) => ({
    employeeCode: e.employeeCode,
    ipNumber: e.esiNumber ?? "",
    name: e.name,
    father: e.fatherOrSpouseName ?? "",
    dateOfBirth: fmt(e.dateOfBirth),
    gender: GENDER[e.gender] ?? "",
    maritalStatus: MARITAL[e.maritalStatus] ?? "",
    dateOfJoining: fmt(e.dateOfJoining),
    department: labels.get(String(e._id))?.department ?? "",
    designation: labels.get(String(e._id))?.designation ?? "",
    aadhaar: e.aadhaarNumber ?? "",
    phone: e.phone ?? "",
    address: e.permanentAddress || e.currentAddress || "",
    nominee: e.nomineeName ? `${e.nomineeName}${e.nomineeRelation ? ` (${e.nomineeRelation})` : ""}` : "",
    monthlyGross: structureGross(e).toFixed(2),
    ipStatus: e.esiNumber ? "Registered" : "IP number missing",
  }));
  return {
    title: "ESIC Employee Register",
    filterNote: "Employees covered by ESI on the rolls today, with the details asked for when registering an insured person (Form 1) and kept in the register of employees (Form 7).",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "ipNumber", label: "IP number" },
      { key: "name", label: "Name" },
      { key: "father", label: "Father's / husband's name" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "gender", label: "Sex" },
      { key: "maritalStatus", label: "Marital status" },
      { key: "dateOfJoining", label: "Date of appointment", type: "date" },
      { key: "department", label: "Department" },
      { key: "designation", label: "Designation" },
      { key: "aadhaar", label: "Aadhaar" },
      { key: "phone", label: "Mobile" },
      { key: "address", label: "Address" },
      { key: "nominee", label: "Nominee" },
      { key: "monthlyGross", label: "Monthly gross", type: "money" },
      { key: "ipStatus", label: "Registration" },
    ],
    rows,
    totals: sumKeys(rows, ["monthlyGross"]),
    summary: [
      { label: "Insured persons", value: String(rows.length), of: "count" },
      { label: "IP number missing", value: String(rows.filter((r) => !r.ipNumber).length), of: "count:ipStatus=IP number missing" },
    ],
    filters: [{ key: "ipStatus", label: "Registration", values: ["Registered", "IP number missing"] }],
  };
}

/**
 * ESIC monthly contribution, in the portal's upload layout: IP number, name,
 * days, wages, the reason code for zero days and the last working day.
 */
export async function esicReturn(ctx: AuthContext, year: number, month: number, slips: AnyDoc[], runNote: string): Promise<HrReportPayload> {
  const { start, end } = monthRange(year, month);
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: slips.map((s) => s.employeeId) } }, { esiApplicable: 1, dateOfExit: 1, employmentStatus: 1, exitReason: 1, esiNumber: 1 }).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const rows = slips
    .filter((s) => lineAmount(s.deductions, "ESI").gt(0) || lineAmount(s.employerContributions, "ESI_ER").gt(0) || (empBy.get(String(s.employeeId))?.esiApplicable && Number(s.payableDays) === 0))
    .map((s) => {
      const e = empBy.get(String(s.employeeId));
      const exit = e?.dateOfExit ? toDay(e.dateOfExit) : null;
      const leftNow = Boolean(exit && exit >= start && exit <= end);
      const days = Number(s.payableDays ?? 0);
      const death = /death|died|expired|deceased/i.test(String(e?.exitReason ?? ""));
      // ESIC codes: 1 on leave, 2 left service, 3 retired, 5 expired; the last working day goes with 2, 3 and 5.
      const reasonCode = leftNow ? (death ? "5" : e?.employmentStatus === "RETIRED" ? "3" : "2") : days === 0 ? "1" : "0";
      return {
        esiNumber: s.employee?.esiNumber || e?.esiNumber || "",
        name: s.employee?.name ?? "",
        payableDays: days,
        esiWages: money(d(s.esiWages)),
        reasonCode,
        lastWorkingDay: leftNow ? fmt(exit) : "",
        employee: money(lineAmount(s.deductions, "ESI")),
        employer: money(lineAmount(s.employerContributions, "ESI_ER")),
      };
    });
  const missing = rows.filter((r) => !r.esiNumber).map((r) => r.name);
  return {
    title: `ESIC Return ${monthLabel(month, year)}`,
    filterNote: `${runNote} Columns follow the ESIC monthly contribution upload: reason code 0 = worked, 1 = on leave (no days), 2 = left service, 3 = retired, 5 = expired; the last working day is given with 2, 3 and 5.`,
    columns: [
      { key: "esiNumber", label: "IP number" },
      { key: "name", label: "IP name" },
      { key: "payableDays", label: "No. of days", type: "number" },
      { key: "esiWages", label: "Total monthly wages", type: "money" },
      { key: "reasonCode", label: "Reason code" },
      { key: "lastWorkingDay", label: "Last working day", type: "date" },
      { key: "employee", label: "Employee 0.75%", type: "money" },
      { key: "employer", label: "Employer 3.25%", type: "money" },
    ],
    rows,
    totals: sumKeys(rows, ["esiWages", "employee", "employer"]),
    summary: [
      { label: "Insured persons", value: String(rows.length), of: "count" },
      { label: "Total contribution", value: money(rows.reduce((t, r) => t.plus(r.employee).plus(r.employer), ZERO)) },
    ],
    issues: missing.length ? [{ level: "error", message: `IP number missing for ${listed(missing)}. Register them on the ESIC portal and add the number on the employee record.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* Professional tax                                                    */
/* ------------------------------------------------------------------ */

/** Professional tax return for a month: employees and tax by slab of monthly gross. */
export async function ptReturn(ctx: AuthContext, year: number, month: number, slips: AnyDoc[], runNote: string): Promise<HrReportPayload> {
  const rules = await statutoryRules(ctx.businessId);
  const band = (gross: Decimal) => {
    const s = rules.ptSlabs.find((x) => {
      const max = d(x.maxGross);
      return gross.gte(d(x.minGross)) && (max.lte(0) || gross.lte(max));
    });
    if (!s) return "No slab";
    const max = d(s.maxGross);
    return max.lte(0) ? `Above ₹${d(s.minGross).toFixed(0)}` : `₹${d(s.minGross).toFixed(0)} – ₹${max.toFixed(0)}`;
  };
  const groups = new Map<string, { slab: string; rate: Decimal; employees: number; gross: Decimal; tax: Decimal; order: number }>();
  for (const s of slips) {
    const gross = d(s.grossEarnings);
    const pt = lineAmount(s.deductions, "PT");
    const slab = rules.ptSlabs.length > 0 ? band(gross) : pt.gt(0) ? "Liable" : "Not liable";
    const expected = rules.ptSlabs.length > 0 ? ptFromSlabs(rules.ptSlabs, gross, month) ?? ZERO : pt;
    const key = `${slab}|${expected.toFixed(2)}`;
    const g = groups.get(key) ?? groups.set(key, { slab, rate: expected, employees: 0, gross: ZERO, tax: ZERO, order: gross.toNumber() }).get(key)!;
    g.employees += 1;
    g.gross = g.gross.plus(gross);
    g.tax = g.tax.plus(pt);
    g.order = Math.min(g.order, gross.toNumber());
  }
  const rows = [...groups.values()]
    .sort((a, b) => a.order - b.order)
    .map((g) => ({ slab: g.slab, rate: money(g.rate), employees: g.employees, gross: money(g.gross), expected: money(g.rate.times(g.employees)), deducted: money(g.tax) }));
  const totals = sumKeys(rows, ["gross", "expected", "deducted"]);
  const short = d(totals.expected).minus(totals.deducted);
  return {
    title: `PT Return ${monthLabel(month, year)}`,
    filterNote: `${runNote} Professional tax deducted in the month, grouped by the slab of monthly gross (PT Slabs), as entered in the state's monthly return (Form 5 in Karnataka, Form III in Maharashtra, Form 5 in Gujarat). Pay it with the state challan by the due date.`,
    columns: [
      { key: "slab", label: "Monthly gross" },
      { key: "rate", label: "Rate per employee", type: "money" },
      { key: "employees", label: "Employees", type: "number" },
      { key: "gross", label: "Gross wages", type: "money" },
      { key: "expected", label: "Tax due", type: "money" },
      { key: "deducted", label: "Tax deducted", type: "money" },
    ],
    rows,
    totals: { ...totals, employees: String(rows.reduce((t, r) => t + r.employees, 0)) },
    summary: [
      { label: "Employees", value: String(slips.length) },
      { label: "Tax deducted", value: totals.deducted, of: "sum:deducted" },
    ],
    issues: short.abs().gt(0) ? [{ level: "warning", message: `Tax deducted differs from the slabs by ₹${short.toFixed(2)}: an employee marked "PT not applicable", a payslip made before a slab change, or a February rate. Check before filing.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* Register of advances (Form IV, Code on Wages Central Rules)          */
/* ------------------------------------------------------------------ */

/** Register of advances: salary advances and loans given in the period, and each instalment recovered. */
export async function advanceRegister(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = period(year, financial);
  // Given in the period, or given before it and still being recovered during it.
  const startIndex = p.start.getUTCFullYear() * 12 + p.start.getUTCMonth();
  const loans = (
    await EmployeeLoan.find({ businessId: ctx.businessId, loanType: { $in: ["ADVANCE", "LOAN"] }, status: { $nin: NOT_LIVE }, issueDate: { $lte: p.end } })
      .sort({ issueDate: 1, loanNumber: 1 })
      .lean<AnyDoc[]>()
  ).filter((l) => toDay(l.issueDate) >= p.start || l.status === "ACTIVE" || ((l.repayments ?? []) as AnyDoc[]).some((r) => (r.year ?? 0) * 12 + (r.month ?? 1) - 1 >= startIndex));
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: loans.map((l) => l.employeeId) } }, { employeeCode: 1, name: 1, fatherOrSpouseName: 1 }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const rows = loans.map((l, i) => {
    const e = empBy.get(String(l.employeeId)) ?? {};
    const reps = ((l.repayments ?? []) as AnyDoc[]).filter((r) => d(r.amount).gt(0)).sort((a, b) => (a.year ?? 0) * 12 + (a.month ?? 0) - ((b.year ?? 0) * 12 + (b.month ?? 0)));
    const lastRep = reps[reps.length - 1];
    const amount = d(l.amount);
    const repaid = d(l.repaidAmount);
    return {
      sl: i + 1,
      employeeCode: e.employeeCode ?? "",
      name: e.name ?? "",
      father: e.fatherOrSpouseName ?? "",
      department: labels.get(String(l.employeeId))?.department ?? "",
      designation: labels.get(String(l.employeeId))?.designation ?? "",
      loanNumber: l.loanNumber,
      type: l.loanType === "LOAN" ? "Loan" : "Advance",
      issueDate: fmt(l.issueDate),
      amount: money(amount),
      purpose: l.reason ?? "",
      instalments: instalments(amount, d(l.emiAmount)),
      instalmentsRecovered: reps
        .map((r) => `${r.month && r.year ? monthLabel(r.month, r.year) : fmt(r.at).split("-").reverse().join("-")}: ${d(r.amount).toFixed(2)}`)
        .join("; ") || "-",
      lastRepaidOn: lastRep ? (lastRep.month && lastRep.year ? monthLabel(lastRep.month, lastRep.year) : fmt(lastRep.at)) : "",
      repaid: money(repaid),
      balance: money(amount.minus(repaid)),
      remarks: [l.loanNumber, l.loanType === "LOAN" ? "Loan" : "", l.status === "CLOSED" ? "Fully recovered" : ""].filter(Boolean).join(" · "),
    };
  });
  return {
    title: `Form IV Register of Advances ${p.label}`,
    filterNote:
      "Advances of wages and loans given in the period with every instalment recovered, in the format of Form IV under rule 34(1) of the Code on Wages (Central) Rules, 2026 (formerly Form XXII under the Minimum Wages / Contract Labour Rules).",
    columns: [
      { key: "sl", label: "Sl. no.", type: "number" },
      { key: "employeeCode", label: "Employee code" },
      { key: "name", label: "Name of employee" },
      { key: "father", label: "Father's / spouse's name" },
      { key: "designation", label: "Designation" },
      { key: "issueDate", label: "Date of advance", type: "date" },
      { key: "amount", label: "Amount of advance (Rs.)", type: "money" },
      { key: "purpose", label: "Purpose of advance" },
      { key: "instalments", label: "No. of instalments", type: "number" },
      { key: "instalmentsRecovered", label: "Date and amount of each instalment repaid" },
      { key: "repaid", label: "Total repaid (Rs.)", type: "money" },
      { key: "balance", label: "Balance due (Rs.)", type: "money" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals: sumKeys(rows, ["amount", "repaid", "balance"]),
    summary: [
      { label: "Advances", value: String(rows.length), of: "count" },
      { label: "Given", value: sumKeys(rows, ["amount"]).amount, of: "sum:amount" },
    ],
    filters: [{ key: "type", label: "Type", values: ["Advance", "Loan"] }],
  };
}

/* ------------------------------------------------------------------ */
/* Bonus register (Form C)                                              */
/* ------------------------------------------------------------------ */

/** Monthly salary (basic + DA) up to which the Payment of Bonus Act applies. */
export const BONUS_ELIGIBLE_WAGES = 21000;
/** Bonus is worked out on wages as if they were this much (or the minimum wage, if higher). */
export const BONUS_WAGE_CEILING = 7000;
/** Minimum bonus, percent of wages. */
export const BONUS_MIN_PERCENT = new Decimal("8.33");
export const BONUS_MIN_DAYS = 30;

/** Bonus register (Form C) for an accounting year: wages, the minimum bonus and what was paid as bonus. */
export async function bonusRegister(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const start = new Date(Date.UTC(fy, 3, 1));
  const end = new Date(Date.UTC(fy + 1, 2, 31));
  const slips = await slipsBetween(ctx.businessId, start, end, { status: { $in: ["APPROVED", "PAID"] } });
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: [...new Set(slips.map((s) => String(s.employeeId)))] } }, { employeeCode: 1, name: 1, fatherOrSpouseName: 1, dateOfBirth: 1, bonusApplicable: 1, salaryPaymentMode: 1 }).lean<AnyDoc[]>();
  const runs = await PayrollRun.find({ businessId: ctx.businessId, _id: { $in: [...new Set(slips.map((s) => String(s.payrollRunId)))] } }, { paidAt: 1 }).lean<AnyDoc[]>();
  const runBy = new Map(runs.map((r) => [String(r._id), r]));
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const da = (lines: AnyDoc[] | undefined) => lineAmount(lines, "DA");
  type Acc = { days: Decimal; wages: Decimal; bonusWages: Decimal; paid: Decimal; puja: Decimal; interim: Decimal; setOff: Decimal; eligibleMonths: number; months: number; designation: string; department: string; payments: string[] };
  const acc = new Map<string, Acc>();
  for (const s of slips) {
    const e = empBy.get(String(s.employeeId));
    if (!e?.bonusApplicable) continue;
    const a = acc.get(String(s.employeeId)) ?? acc.set(String(s.employeeId), { days: ZERO, wages: ZERO, bonusWages: ZERO, paid: ZERO, puja: ZERO, interim: ZERO, setOff: ZERO, eligibleMonths: 0, months: 0, designation: "", department: "", payments: [] }).get(String(s.employeeId))!;
    const fullMonth = d(s.structure?.basic).plus(((s.structure?.extraHeads ?? []) as AnyDoc[]).filter((h) => h.code === "DA").reduce((t, h) => t.plus(d(h.amount)), ZERO));
    const earned = lineAmount(s.earnings, "BASIC").plus(da(s.earnings));
    a.months += 1;
    a.designation = s.employee?.designation || a.designation;
    a.department = s.employee?.department || a.department;
    a.days = a.days.plus(s.payableDays ?? 0);
    a.wages = a.wages.plus(earned);
    if (fullMonth.lte(BONUS_ELIGIBLE_WAGES)) {
      a.eligibleMonths += 1;
      // Wages above the ceiling count as the ceiling, prorated for the days paid.
      const ceiling = new Decimal(BONUS_WAGE_CEILING).times(d(s.payableDays)).dividedBy(d(s.daysInMonth || 30));
      a.bonusWages = a.bonusWages.plus(fullMonth.gt(BONUS_WAGE_CEILING) ? Decimal.min(earned, ceiling) : earned);
    }
    // Bonus paid in the year, by kind: Puja / customary (festival) bonus and interim bonus are set off against the bonus payable.
    for (const l of (s.earnings ?? []) as AnyDoc[]) {
      const text = `${l.code ?? ""} ${l.label ?? ""}`;
      if (!/bonus|puja|festival|customary/i.test(text)) continue;
      const v = d(l.amount);
      if (/puja|festival|customary/i.test(text)) a.puja = a.puja.plus(v);
      else if (/interim/i.test(text)) a.interim = a.interim.plus(v);
      else {
        a.paid = a.paid.plus(v);
        const run = runBy.get(String(s.payrollRunId));
        const on = run?.paidAt;
        a.payments.push(`${on ? fmt(on).split("-").reverse().join("-") : monthLabel(s.month, s.year)} ${PAY_MODE[String(s.employee?.paymentMode ?? "")] ?? ""}`.trim());
      }
    }
    // Recoveries of bonus (e.g. for financial loss caused by misconduct, Sec. 18 of the Bonus Act) are deductions named "bonus".
    a.setOff = a.setOff.plus(((s.deductions ?? []) as AnyDoc[]).filter((l) => /bonus/i.test(`${l.code ?? ""} ${l.label ?? ""}`)).reduce((t, l) => t.plus(d(l.amount)), ZERO));
  }
  const rows = [...acc.entries()]
    .map(([id, a]) => ({ e: empBy.get(id), a }))
    .sort((x, y) => String(x.e.employeeCode).localeCompare(String(y.e.employeeCode)))
    .map(({ e, a }, i) => {
      const eligible = a.days.gte(BONUS_MIN_DAYS) && a.eligibleMonths > 0;
      const bonus = eligible ? a.bonusWages.times(BONUS_MIN_PERCENT).dividedBy(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP) : ZERO;
      const age = ageOn(e.dateOfBirth, end);
      const netPayable = Decimal.max(ZERO, bonus.minus(a.puja).minus(a.interim).minus(a.setOff));
      const eligibility = !eligible ? (a.days.lt(BONUS_MIN_DAYS) ? "Under 30 days worked" : "Salary above ₹21,000") : a.eligibleMonths < a.months ? "Part of the year" : "Eligible";
      const balance = Decimal.max(ZERO, netPayable.minus(a.paid));
      return {
        sl: i + 1,
        employeeCode: e.employeeCode,
        name: e.name,
        father: e.fatherOrSpouseName ?? "",
        age: age ?? "",
        designation: [a.designation, a.department].filter(Boolean).join(" / "),
        daysWorked: a.days.toNumber(),
        wages: money(a.wages),
        bonusWages: money(a.bonusWages),
        bonusPayable: money(bonus),
        puja: money(a.puja),
        interim: money(a.interim),
        setOff: money(a.setOff),
        netPayable: money(netPayable),
        paid: money(a.paid),
        paidOn: a.payments.join("; "),
        balance: money(balance),
        eligibility,
        remarks: [eligibility === "Eligible" ? "" : eligibility, balance.gt(0) ? `Still payable ${money(balance)}` : "", age !== null && age < 15 ? "Under 15" : ""].filter(Boolean).join("; "),
      };
    });
  const totals = sumKeys(rows, ["wages", "bonusWages", "bonusPayable", "puja", "interim", "setOff", "netPayable", "paid", "balance"]);
  return {
    title: `Register of Bonus Paid, accounting year ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`,
    filterNote: `Employees marked "Bonus applicable", from approved payrolls. Under the Payment of Bonus Act employees drawing up to ₹${BONUS_ELIGIBLE_WAGES} a month (basic + DA) who worked at least ${BONUS_MIN_DAYS} days get at least ${BONUS_MIN_PERCENT}% of their wages, counted as ₹${BONUS_WAGE_CEILING} a month (or the minimum wage, if higher) when above it; the maximum is 20% from the allocable surplus. Bonus paid = Variable Pay earnings named "bonus"; those named "puja", "festival" or "customary" are customary bonus and those named "interim" interim bonus, both set off against the bonus payable; deductions named "bonus" are set-offs. The bonus is worked out on wages capped as above. Pay within 8 months of the year's end.`,
    columns: [
      { key: "sl", label: "Sl. no.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name of employee" },
      { key: "father", label: "Father's name" },
      { key: "age", label: "Age", type: "number" },
      { key: "designation", label: "Designation / department" },
      { key: "daysWorked", label: "Days worked in the year", type: "number" },
      { key: "wages", label: "Total wages earned (basic + DA)", type: "money" },
      { key: "bonusPayable", label: "Bonus payable @ 8.33%", type: "money" },
      { key: "puja", label: "Puja / customary bonus paid", type: "money" },
      { key: "interim", label: "Interim bonus paid", type: "money" },
      { key: "setOff", label: "Deductions / set-off", type: "money" },
      { key: "netPayable", label: "Net bonus payable", type: "money" },
      { key: "paid", label: "Net bonus paid", type: "money" },
      { key: "paidOn", label: "Date and mode of payment" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Minimum bonus", value: totals.bonusPayable, of: "sum:bonusPayable" },
      { label: "Paid", value: totals.paid, of: "sum:paid" },
    ],
    filters: [{ key: "eligibility", label: "Eligibility", values: ["Eligible", "Part of the year", "Under 30 days worked", "Salary above ₹21,000"] }],
    issues: rows.length === 0 ? [{ level: "warning", message: "No payslip of an employee marked \"Bonus applicable\" in the year. Tick it on the employee record (Salary section)." }] : [],
  };
}

