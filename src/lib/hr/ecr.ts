import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { Employee, PayrollRun, Payslip } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import { addDays, dayKey, employeesDuring, eachDay, monthRange, toDay } from "./calendar";
import { statutoryRules } from "./payrollSettings";
import { settledEmployeeIds } from "./holds";
import { monthLabel } from "./payroll";
import type { AnyDoc } from "./common";

/*
 * EPFO ECR (Electronic Challan-cum-Return): the text file uploaded on the
 * EPFO employer portal for a wage month. One line per member, no header,
 * 11 values joined by "#~#", whole rupees:
 *   UAN, name, gross wages, EPF wages, EPS wages, EDLI wages,
 *   EPF contribution (employee), EPS contribution, EPF–EPS difference
 *   (employer), NCP days, refund of advances.
 * The contributions are the ones on the month's payslips; EPS is 8.33% of
 * wages up to the statutory ceiling and comes out of the employer's share.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const rupee = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

export const ECR_SEPARATOR = "#~#";
export const EPS_RATE = new Decimal("0.0833");
export const EPF_RATE = new Decimal("0.12");
/** EPS membership ends at this age; EPF goes on and the whole employer share goes to EPF. */
export const EPS_END_AGE = 58;
const ADMIN_RATE = new Decimal("0.005");
const EDLI_RATE = new Decimal("0.005");
const ADMIN_MINIMUM = new Decimal(500);
const ADMIN_MINIMUM_NO_MEMBERS = new Decimal(75);

/** The wage ceiling for EPF, EPS and EDLI by the date it applies from, latest first. */
const PF_CEILINGS = [
  { from: new Date(Date.UTC(2026, 8, 17)), amount: new Decimal(25000) },
  { from: new Date(Date.UTC(2014, 8, 1)), amount: new Decimal(15000) },
];

/* ------------------------------------------------------------------ */
/* Pure rules                                                          */
/* ------------------------------------------------------------------ */

/** The statutory PF wage ceiling on a day. */
export function statutoryPfCeiling(on: Date): Decimal {
  return (PF_CEILINGS.find((c) => on >= c.from) ?? PF_CEILINGS[PF_CEILINGS.length - 1]).amount;
}

/**
 * Wages counted for EPS and EDLI in a wage month: up to the ceiling. In a
 * month the ceiling changes (September 2026) each part of the month counts
 * under its own ceiling, by days.
 */
export function pensionableWages(wages: Decimal, year: number, month: number): Decimal {
  const { start, end, days } = monthRange(year, month);
  if (statutoryPfCeiling(start).eq(statutoryPfCeiling(end))) return Decimal.min(wages, statutoryPfCeiling(end));
  return eachDay(start, end)
    .reduce((t, day) => t.plus(Decimal.min(wages, statutoryPfCeiling(day))), ZERO)
    .dividedBy(days);
}

/** A member's name as the ECR takes it: letters, spaces and dots, capitals, at most 85 characters. */
export function ecrName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z. ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, 85)
    .trim();
}

/** EPS for a member in a month: "NO" when they were 58 before it began, "TURNING" when they reach 58 in it. */
export function epsAge(dateOfBirth: Date | null | undefined, year: number, month: number): "YES" | "NO" | "TURNING" {
  if (!dateOfBirth) return "YES";
  const dob = toDay(dateOfBirth);
  const reaches = new Date(Date.UTC(dob.getUTCFullYear() + EPS_END_AGE, dob.getUTCMonth(), dob.getUTCDate()));
  const { start, end } = monthRange(year, month);
  if (reaches <= start) return "NO";
  return reaches <= end ? "TURNING" : "YES";
}

export interface EcrAmounts {
  epfWages: Decimal;
  epsWages: Decimal;
  edliWages: Decimal;
  employee: Decimal;
  eps: Decimal;
  employer: Decimal;
}

/**
 * One member's figures in whole rupees, from the payslip's PF wages and the
 * two contributions on it. EPF wages are rounded down when rounding up would
 * make 12% come to more than was deducted, which the portal refuses.
 */
export function ecrAmounts(input: { pfWages: Decimal; employee: Decimal; employer: Decimal; epsMember: boolean; year: number; month: number }): EcrAmounts {
  const employee = rupee(input.employee);
  let epfWages = rupee(input.pfWages);
  if (epfWages.gt(input.pfWages) && rupee(epfWages.times(EPF_RATE)).gt(employee)) epfWages = input.pfWages.floor();
  const pensionable = Decimal.min(epfWages, rupee(pensionableWages(input.pfWages, input.year, input.month)));
  const epsWages = input.epsMember ? pensionable : ZERO;
  const eps = rupee(epsWages.times(EPS_RATE));
  return { epfWages, epsWages, edliWages: pensionable, employee, eps, employer: Decimal.max(0, rupee(input.employer).minus(eps)) };
}

export interface EcrRow {
  employeeId: string;
  employeeCode: string;
  uan: string;
  name: string;
  grossWages: string;
  epfWages: string;
  epsWages: string;
  edliWages: string;
  eeShare: string;
  epsShare: string;
  erShare: string;
  ncpDays: number;
  refund: string;
  /** What stops this member's line from being accepted; "" when it is fine. */
  problem: string;
}

/** The file's text. Every line ends in CR LF, the last one too. */
export function ecrText(rows: Omit<EcrRow, "problem" | "employeeId" | "employeeCode">[]): string {
  return rows
    .map((r) => [r.uan, r.name, r.grossWages, r.epfWages, r.epsWages, r.edliWages, r.eeShare, r.epsShare, r.erShare, String(r.ncpDays), r.refund].join(ECR_SEPARATOR) + "\r\n")
    .join("");
}

/* ------------------------------------------------------------------ */
/* A month's return                                                    */
/* ------------------------------------------------------------------ */

const listed = (names: string[]) => `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}`;

export interface ReportIssue {
  level: "error" | "warning";
  message: string;
}

/** The wage month's ECR lines from its payroll, what is wrong with them, and the challan they come to. */
export async function pfEcr(ctx: AuthContext, year: number, month: number) {
  const period = monthLabel(month, year);
  const run = await PayrollRun.findOne({ businessId: ctx.businessId, year, month, status: { $ne: "CANCELLED" } }).lean<AnyDoc>();
  if (!run) throw AppError.notFound(`There is no payroll for ${period} yet.`, "NO_PAYROLL");
  const { start, end, days } = monthRange(year, month);
  const [slips, rules, onRolls, settled] = await Promise.all([
    Payslip.find({ businessId: ctx.businessId, payrollRunId: run._id }).sort({ "employee.code": 1 }).lean<AnyDoc[]>(),
    statutoryRules(ctx.businessId),
    employeesDuring(ctx.businessId, start, end),
    settledEmployeeIds(ctx.businessId, year, month),
  ]);
  const emps = await Employee.find(
    { businessId: ctx.businessId, _id: { $in: slips.map((s) => s.employeeId) } },
    { uanNumber: 1, dateOfBirth: 1, dateOfJoining: 1, dateOfExit: 1, pfApplicable: 1, epsApplicable: 1 }
  ).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const line = (lines: AnyDoc[] | undefined, code: string) => d((lines ?? []).find((l) => l.code === code)?.amount);

  const rows: EcrRow[] = [];
  const turning: string[] = [];
  const low: string[] = [];
  let aboveCeiling = 0;
  for (const s of slips) {
    const e = empBy.get(String(s.employeeId));
    const employee = line(s.deductions, "PF");
    // A member with no pay for the month is still reported, with zeros and every day as NCP.
    const unpaidMember = rules.pfEnabled && Number(s.payableDays) === 0 && Boolean(e) && e!.pfApplicable !== false;
    if (employee.lte(0) && !unpaidMember) continue;

    const age = epsAge(e?.dateOfBirth, year, month);
    if (age === "TURNING") turning.push(s.employee?.name ?? "");
    const a = ecrAmounts({ pfWages: d(s.pfWages), employee, employer: line(s.employerContributions, "PF_ER"), epsMember: e?.epsApplicable !== false && age !== "NO", year, month });
    if (rupee(a.epfWages.times(EPF_RATE)).gt(a.employee)) low.push(s.employee?.name ?? "");
    if (rules.pfCapAtCeiling && line(s.earnings, "BASIC").gt(rules.pfWageCeiling)) aboveCeiling += 1;

    // Non-contributory days: unpaid days while employed (days before joining or after leaving are not NCP).
    const from = e?.dateOfJoining && toDay(e.dateOfJoining) > start ? toDay(e.dateOfJoining) : start;
    const to = e?.dateOfExit && toDay(e.dateOfExit) < end ? toDay(e.dateOfExit) : end;
    const employedDays = Math.max(0, Math.round((addDays(to, 1).getTime() - from.getTime()) / 86_400_000));
    const ncp = Math.min(31, Math.max(0, Math.floor(Number(s.lopDays ?? 0) - (days - employedDays))));

    const gross = Decimal.max(rupee(d(s.grossEarnings)), a.epfWages);
    rows.push({
      employeeId: String(s.employeeId),
      employeeCode: s.employee?.code ?? "",
      uan: String(s.employee?.uanNumber || e?.uanNumber || "").replace(/\s+/g, ""),
      name: ecrName(String(s.employee?.name ?? "")),
      grossWages: gross.toFixed(0),
      epfWages: a.epfWages.toFixed(0),
      epsWages: a.epsWages.toFixed(0),
      edliWages: a.edliWages.toFixed(0),
      eeShare: a.employee.toFixed(0),
      epsShare: a.eps.toFixed(0),
      erShare: a.employer.toFixed(0),
      ncpDays: ncp,
      refund: "0",
      problem: "",
    });
  }

  const uses = new Map<string, number>();
  for (const r of rows) uses.set(r.uan, (uses.get(r.uan) ?? 0) + 1);
  for (const r of rows) {
    if (!r.uan) r.problem = "UAN missing";
    else if (!/^\d{12}$/.test(r.uan)) r.problem = "UAN is not 12 digits";
    else if ((uses.get(r.uan) ?? 0) > 1) r.problem = "UAN used by more than one employee";
    else if (!r.name) r.problem = "Name has no letters A–Z";
  }

  const issues: ReportIssue[] = [];
  const byProblem = new Map<string, string[]>();
  for (const r of rows.filter((x) => x.problem)) byProblem.set(r.problem, [...(byProblem.get(r.problem) ?? []), `${r.name || "—"} (${r.employeeCode})`]);
  for (const [problem, names] of byProblem) issues.push({ level: "error", message: `${problem}: ${listed(names)}. Correct it on the employee's record.` });

  if (run.status === "DRAFT") issues.push({ level: "warning", message: `${run.runNumber} is still a draft. Approve the payroll before filing, so the return matches what was paid.` });
  const ceiling = statutoryPfCeiling(end);
  if (rules.pfEnabled && rules.pfCapAtCeiling && ceiling.gt(rules.pfWageCeiling) && aboveCeiling > 0) {
    issues.push({
      level: "warning",
      message: `${aboveCeiling} employee(s) have an earned basic above the ₹${new Decimal(rules.pfWageCeiling).toFixed(0)} ceiling in PF Settings, but the statutory ceiling is ₹${ceiling.toFixed(0)} since 17 September 2026, so their PF is short. Change the ceiling in PF Settings and generate the payroll again.`,
    });
  }
  if (low.length > 0) issues.push({ level: "warning", message: `The employee share is below 12% of EPF wages, which the portal refuses unless your establishment has the 10% rate: ${listed(low)}.` });
  if (turning.length > 0) issues.push({ level: "warning", message: `Turning ${EPS_END_AGE} in ${period}: ${listed(turning)}. EPS stops on that birthday; check the split for the part of the month before it.` });
  const inRun = new Set(slips.map((s) => String(s.employeeId)));
  const left = onRolls.filter((e) => e.pfApplicable !== false && !inRun.has(String(e._id)));
  if (rules.pfEnabled && left.length > 0) {
    const name = (e: AnyDoc) => `${e.name} (${settled.has(String(e._id)) ? "full & final" : "not in the payroll"})`;
    issues.push({ level: "warning", message: `PF members employed in ${period} without a payslip are not in this file; add them on the portal if wages are due: ${listed(left.map(name))}.` });
  }

  const sum = (k: "grossWages" | "epfWages" | "epsWages" | "edliWages" | "eeShare" | "epsShare" | "erShare", of = rows) => of.reduce((t, r) => t.plus(r[k]), ZERO);
  const challanFor = (of: EcrRow[]) => {
    const contributing = of.some((r) => d(r.eeShare).gt(0));
    const admin = Decimal.max(rupee(sum("epfWages", of).times(ADMIN_RATE)), contributing ? ADMIN_MINIMUM : ADMIN_MINIMUM_NO_MEMBERS);
    const edli = rupee(sum("edliWages", of).times(EDLI_RATE));
    const account1 = sum("eeShare", of).plus(sum("erShare", of));
    const account10 = sum("epsShare", of);
    return { account1, account10, account2: admin, account21: edli, total: account1.plus(account10).plus(admin).plus(edli) };
  };

  return {
    run: { runNumber: run.runNumber as string, status: run.status as string },
    period,
    ceiling: ceiling.toFixed(0),
    rows,
    issues,
    ready: rows.filter((r) => !r.problem).length,
    failing: rows.filter((r) => r.problem).length,
    challan: challanFor(rows),
    fileName: `ECR${dayKey(start).slice(0, 7).replace("-", "")}.txt`,
  };
}

/** The upload file. Refused while a member's line would be rejected, unless `skip` leaves those members out. */
export async function pfEcrFile(ctx: AuthContext, year: number, month: number, skip: boolean) {
  const r = await pfEcr(ctx, year, month);
  if (r.failing > 0 && !skip) {
    throw AppError.badRequest(r.issues.filter((i) => i.level === "error").map((i) => i.message).join(" "), "ECR_NOT_READY");
  }
  const rows = r.rows.filter((x) => !x.problem);
  if (rows.length === 0) throw AppError.badRequest(`No PF member can be put in the ${r.period} file.`, "ECR_EMPTY");
  return { text: ecrText(rows), fileName: r.fileName };
}
