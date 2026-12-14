import Decimal from "decimal.js";
import type { Types } from "mongoose";
import { LeaveType, PayComponent, ATTENDANCE_STATUSES, EMPLOYMENT_STATUSES, EMPLOYMENT_TYPES, GENDERS_HR, MARITAL_STATUSES, SALARY_PAYMENT_MODES, HOLIDAY_TYPES, ASSET_CONDITIONS, ASSET_STATUSES, LEAVE_STATUSES, LOAN_STATUSES, CLAIM_CATEGORIES, CLAIM_STATUSES, CLAIM_SETTLEMENT_MODES, PAYROLL_STATUSES, ATTENDANCE_SOURCES, ASSET_RETURN_OUTCOMES } from "@/models/hr";
import { CONTRACT_STATUSES, SKILL_CATEGORIES, OVERTIME_RATE_TYPES, CONTRACT_ATTENDANCE_STATUSES } from "@/models/contractLabour";
import { loadSalaryHeads } from "@/lib/hr/salaryHeads";
import { structureGross } from "@/lib/hr/salaryStructureMath";
import type { OvertimeRow } from "@/lib/hr/contractLabour";
import type { LeaveBalance } from "@/lib/hr/leave";
import type { MonthSummary } from "@/lib/hr/attendance";
import type { AnyDoc } from "@/lib/hr/common";
import { humanize, monthKey, type CatalogModule, type FieldType, type FilterRule, type ReportCategory, type YM } from "./types";

/*
 * The fields of the Custom Report Builder, built from the HR and contract
 * labour schemas plus the workspace's own masters (leave types, salary heads,
 * pay components), so a field exists only where the data does.
 *
 * A field reads one "source" (the employee record, a month's attendance, a
 * payslip, a claim…). Each source has a level: base (one per employee,
 * contractor or worker), month (one per person per month) or record (many per
 * person). The engine picks one row per the finest level used, which is how
 * modules combine without repeating rows.
 *
 * Modules are what the user picks; a field may sit in several (the payslip's
 * PF line is in Salary Register and PF). Each module lists the permissions
 * that already open the same data elsewhere; a field is readable when any
 * module holding it is.
 */

export type SourceKind = "base" | "month" | "record";

export interface SourceSpec {
  key: string;
  kind: SourceKind;
  label: string;
  /** Record sources: the records need a bounded period (daily attendance is too much over all time). */
  needsPeriod?: boolean;
}

/** The figures of one employee for one month, from the attendance records and summarizeMonth. */
export interface AttMonthRec {
  summary: MonthSummary;
  daysInMonth: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyDays: number;
  earlyMinutes: number;
  overtimeMinutes: number;
}

export interface RepaymentRec {
  loan: AnyDoc;
  month: YM | null;
  at: Date | null;
  amount: unknown;
  note: string;
  via: string;
}

/** The records one report row is made of; a field reads the part it needs. */
export interface RowCtx {
  month?: YM | null;
  emp?: AnyDoc | null;
  att?: AnyDoc;
  leave?: AnyDoc;
  loan?: AnyDoc;
  repay?: RepaymentRec;
  claim?: AnyDoc;
  alloc?: AnyDoc;
  asset?: AnyDoc;
  holiday?: AnyDoc;
  attMonth?: AttMonthRec | null;
  payslip?: (AnyDoc & { run?: AnyDoc; lines?: Map<string, Decimal> }) | null;
  variables?: Map<string, Decimal> | null;
  leaveBal?: Map<string, LeaveBalance> | null;
  loanTot?: { count: number; issued: Decimal; outstanding: Decimal } | null;
  assetsHeld?: { count: number; value: Decimal } | null;
  contractor?: AnyDoc | null;
  worker?: AnyDoc | null;
  labour?: OvertimeRow | null;
  slip?: (AnyDoc & { run?: AnyDoc }) | null;
  cAtt?: AnyDoc;
  lInc?: AnyDoc;
}

export interface Lookups {
  today: Date;
  names: Map<string, string>;
  shifts: Map<string, AnyDoc>;
  departments: Map<string, AnyDoc>;
  employees: Map<string, { code: string; name: string }>;
  contractors: Map<string, AnyDoc>;
  /** Business's leave-balance year (the period's last year). */
  leaveYear: number;
}

export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  source: string;
  get: (r: RowCtx, L: Lookups) => unknown;
  options?: readonly string[];
  groupable?: boolean;
  /** How the column adds up in a detailed report's total row: "sum" (amounts, days) or none (rates, codes). */
  total?: "sum" | null;
  hint?: string;
}

export interface ModuleSpec extends CatalogModule {
  permissions: string[];
}

export interface CategoryDef {
  category: ReportCategory;
  sources: Record<string, SourceSpec>;
  fields: Map<string, FieldSpec>;
  modules: ModuleSpec[];
  /** Readable with any module of the category (who a row is about, and the month). */
  identity: string[];
  peopleLabel: string;
  personOf: (r: RowCtx) => string | null;
}

/* ------------------------------------------------------------------ */
/* Value helpers                                                       */
/* ------------------------------------------------------------------ */

const isSet = (v: unknown) => v !== null && v !== undefined && v !== "";
export const dec = (v: unknown): Decimal => {
  if (!isSet(v)) return new Decimal(0);
  try {
    return new Decimal(String(v));
  } catch {
    return new Decimal(0);
  }
};
const money = (v: unknown): string | null => (isSet(v) ? dec(v).toFixed(2) : null);
const moneyOr0 = (v: unknown): string => dec(v).toFixed(2);
const day = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};
const text = (v: unknown): string | null => (isSet(v) ? String(v).trim() || null : null);
const code = (v: unknown): string | null => (isSet(v) ? humanize(String(v)) : null);
const yesNo = (v: unknown): boolean | null => (v === null || v === undefined ? null : Boolean(v));
const hours = (minutes: unknown): string => new Decimal(Number(minutes) || 0).div(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString();
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (v: unknown) => {
  const d = v ? new Date(String(v instanceof Date ? v.toISOString() : v)) : null;
  return d && !Number.isNaN(d.getTime()) ? WEEKDAY[d.getUTCDay()] : null;
};
const ym = (y: unknown, m: unknown): string | null => (Number(y) && Number(m) ? monthKey({ year: Number(y), month: Number(m) }) : null);
const yearsBetween = (from: unknown, to: Date): string | null => {
  if (!from) return null;
  const d = new Date(String(from instanceof Date ? from.toISOString() : from));
  if (Number.isNaN(d.getTime())) return null;
  return new Decimal(to.getTime() - d.getTime()).div(365.25 * 86400000).toDecimalPlaces(1, Decimal.ROUND_DOWN).toString();
};
const name = (L: Lookups, kind: string, id: unknown) => (id ? L.names.get(`${kind}:${String(id)}`) ?? null : null);
const options = (list: readonly string[]) => list.filter(Boolean).map(humanize);

/* ------------------------------------------------------------------ */
/* Employee category                                                   */
/* ------------------------------------------------------------------ */

const EMP_SOURCES: Record<string, SourceSpec> = {
  emp: { key: "emp", kind: "base", label: "Employee" },
  leaveBal: { key: "leaveBal", kind: "base", label: "Leave balance" },
  loanTot: { key: "loanTot", kind: "base", label: "Advance totals" },
  assetsHeld: { key: "assetsHeld", kind: "base", label: "Assets held" },
  period: { key: "period", kind: "month", label: "Month" },
  attMonth: { key: "attMonth", kind: "month", label: "Monthly attendance" },
  payslip: { key: "payslip", kind: "month", label: "Payslip" },
  variable: { key: "variable", kind: "month", label: "Variable pay" },
  attDay: { key: "attDay", kind: "record", label: "Daily attendance", needsPeriod: true },
  leaveApp: { key: "leaveApp", kind: "record", label: "Leave applications" },
  loan: { key: "loan", kind: "record", label: "Advances & loans" },
  repay: { key: "repay", kind: "record", label: "Advance recoveries" },
  claim: { key: "claim", kind: "record", label: "Expense claims" },
  alloc: { key: "alloc", kind: "record", label: "Asset allocations" },
  asset: { key: "asset", kind: "record", label: "Asset register" },
  holiday: { key: "holiday", kind: "record", label: "Holidays" },
};

const EMP_BASIC_PERMS = ["hr-employees.view", "hr-employee-directory.view", "hr-report-headcount.view"];
const PAYROLL_PERMS = ["hr-payroll.view", "hr-report-salary-register.view"];

/** The amounts of a payslip's lines, by code: "E:BASIC", "D:PF", "R:PF_ER". */
export function payslipLines(p: AnyDoc): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  const add = (prefix: string, lines: AnyDoc[] | undefined) => {
    for (const l of lines ?? []) {
      const k = `${prefix}:${String(l.code)}`;
      out.set(k, (out.get(k) ?? new Decimal(0)).plus(dec(l.amount)));
    }
  };
  add("E", p.earnings);
  add("D", p.deductions);
  add("R", p.employerContributions);
  return out;
}

const line = (r: RowCtx, k: string): string | null => (r.payslip ? (r.payslip.lines?.get(k) ?? new Decimal(0)).toFixed(2) : null);

async function employeeDef(businessId: Types.ObjectId): Promise<CategoryDef> {
  const [heads, components, leaveTypes] = await Promise.all([
    loadSalaryHeads(businessId),
    PayComponent.find({ businessId, deletedAt: null }, { code: 1, name: 1, kind: 1 }).sort({ code: 1 }).lean<AnyDoc[]>(),
    LeaveType.find({ businessId, deletedAt: null, status: "ACTIVE" }, { code: 1, name: 1 }).sort({ code: 1 }).lean<AnyDoc[]>(),
  ]);
  const liveHeads = [...heads.values()].filter((h) => h.active).sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));

  const fields: FieldSpec[] = [];
  const f = (key: string, label: string, type: FieldType, source: string, get: FieldSpec["get"], extra: Partial<FieldSpec> = {}) => {
    const total = extra.total !== undefined ? extra.total : type === "money" ? "sum" : null;
    fields.push({ key, label, type, source, get, groupable: type === "text" || type === "date" || type === "month" || type === "boolean", ...extra, total });
    return key;
  };
  const E = (r: RowCtx) => r.emp ?? null;

  /* Who and the month — readable with any module. */
  const identity = [
    f("emp.code", "Employee code", "text", "emp", (r) => text(E(r)?.employeeCode), { groupable: false }),
    f("emp.name", "Employee name", "text", "emp", (r) => text(E(r)?.name)),
    f("emp.department", "Department", "text", "emp", (r, L) => name(L, "dept", E(r)?.departmentId)),
    f("emp.designation", "Designation", "text", "emp", (r, L) => name(L, "desig", E(r)?.designationId)),
    f("period.month", "Month", "month", "period", (r) => (r.month ? monthKey(r.month) : null), { hint: "The payroll / attendance month (for records, the month of their date)" }),
    f("period.year", "Year", "text", "period", (r) => (r.month ? String(r.month.year) : null)),
  ];

  /* Employee master */
  const empMaster = [
    "emp.code",
    "emp.name",
    "emp.department",
    f("emp.departmentCode", "Department code", "text", "emp", (r, L) => (E(r)?.departmentId ? text(L.departments.get(String(E(r).departmentId))?.code) : null)),
    f("emp.costCenter", "Cost centre", "text", "emp", (r, L) => (E(r)?.departmentId ? text(L.departments.get(String(E(r).departmentId))?.costCenter) : null)),
    "emp.designation",
    f("emp.grade", "Grade", "text", "emp", (r, L) => name(L, "grade", E(r)?.gradeId)),
    f("emp.manager", "Reporting manager", "text", "emp", (r, L) => (E(r)?.reportingManagerId ? L.employees.get(String(E(r).reportingManagerId))?.name ?? null : null)),
    f("emp.managerCode", "Reporting manager code", "text", "emp", (r, L) => (E(r)?.reportingManagerId ? L.employees.get(String(E(r).reportingManagerId))?.code ?? null : null), { groupable: false }),
    f("emp.branch", "Branch", "text", "emp", (r, L) => name(L, "branch", E(r)?.branchId)),
    f("emp.location", "Location", "text", "emp", (r) => text(E(r)?.workLocation)),
    f("emp.employmentType", "Employment type", "text", "emp", (r) => code(E(r)?.employmentType), { options: options(EMPLOYMENT_TYPES) }),
    f("emp.employmentStatus", "Employment status", "text", "emp", (r) => code(E(r)?.employmentStatus), { options: options(EMPLOYMENT_STATUSES) }),
    f("emp.doj", "Joining date", "date", "emp", (r) => day(E(r)?.dateOfJoining)),
    f("emp.probationEnd", "Probation end date", "date", "emp", (r) => day(E(r)?.probationEndDate)),
    f("emp.confirmation", "Confirmation date", "date", "emp", (r) => day(E(r)?.confirmationDate)),
    f("emp.exit", "Exit date", "date", "emp", (r) => day(E(r)?.dateOfExit)),
    f("emp.exitReason", "Exit reason", "text", "emp", (r) => text(E(r)?.exitReason), { groupable: false }),
    f("emp.service", "Service (years)", "number", "emp", (r, L) => (E(r) ? yearsBetween(E(r).dateOfJoining, E(r).dateOfExit ? new Date(E(r).dateOfExit) : L.today) : null)),
    f("emp.holidayCalendar", "Holiday calendar", "text", "emp", (r, L) => name(L, "calendar", E(r)?.holidayCalendarId) ?? (E(r) ? "Default" : null)),
    f("emp.punchCard", "Punch card no.", "text", "emp", (r) => text(E(r)?.punchCardNo), { groupable: false }),
    f("emp.otApplicable", "OT applicable", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).otApplicable) : null)),
    f("emp.otSetting", "OT setting", "text", "emp", (r, L) => name(L, "ot", E(r)?.otSettingId)),
    f("emp.wfh", "Permanent work from home", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).permanentWfh) : null)),
    f("emp.portal", "Self-service login", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).userId) : null)),
    f("emp.recordStatus", "Record status", "text", "emp", (r) => code(E(r)?.status), { options: ["Active", "Inactive"] }),
  ];

  const empPersonal = [
    "emp.code",
    "emp.name",
    f("emp.gender", "Gender", "text", "emp", (r) => code(E(r)?.gender), { options: options(GENDERS_HR) }),
    f("emp.dob", "Date of birth", "date", "emp", (r) => day(E(r)?.dateOfBirth)),
    f("emp.age", "Age (years)", "number", "emp", (r, L) => (E(r)?.dateOfBirth ? yearsBetween(E(r).dateOfBirth, L.today)?.split(".")[0] ?? null : null)),
    f("emp.marital", "Marital status", "text", "emp", (r) => code(E(r)?.maritalStatus), { options: options(MARITAL_STATUSES) }),
    f("emp.bloodGroup", "Blood group", "text", "emp", (r) => text(E(r)?.bloodGroup)),
    f("emp.father", "Father / spouse name", "text", "emp", (r) => text(E(r)?.fatherOrSpouseName), { groupable: false }),
    f("emp.phone", "Mobile number", "text", "emp", (r) => text(E(r)?.phone), { groupable: false }),
    f("emp.workEmail", "Work email", "text", "emp", (r) => text(E(r)?.workEmail), { groupable: false }),
    f("emp.personalEmail", "Personal email", "text", "emp", (r) => text(E(r)?.personalEmail), { groupable: false }),
    f("emp.emergencyName", "Emergency contact", "text", "emp", (r) => text(E(r)?.emergencyContactName), { groupable: false }),
    f("emp.emergencyPhone", "Emergency phone", "text", "emp", (r) => text(E(r)?.emergencyContactPhone), { groupable: false }),
    f("emp.currentAddress", "Current address", "text", "emp", (r) => text(E(r)?.currentAddress), { groupable: false }),
    f("emp.permanentAddress", "Permanent address", "text", "emp", (r) => text(E(r)?.permanentAddress), { groupable: false }),
    f("emp.qualifications", "Qualifications", "text", "emp", (r) => text(((E(r)?.qualifications ?? []) as AnyDoc[]).map((q) => [q.qualification, q.specialization].filter(Boolean).join(" – ") + (q.yearOfPassing ? ` (${q.yearOfPassing})` : "")).join("; ")), { groupable: false }),
    f("emp.previousEmployers", "Previous employers", "text", "emp", (r) => text(((E(r)?.previousExperience ?? []) as AnyDoc[]).map((x) => x.company).join("; ")), { groupable: false }),
  ];

  const empStatutory = [
    "emp.code",
    "emp.name",
    f("emp.pan", "PAN", "text", "emp", (r) => text(E(r)?.panNumber), { groupable: false }),
    f("emp.aadhaar", "Aadhaar", "text", "emp", (r) => text(E(r)?.aadhaarNumber), { groupable: false }),
    f("emp.uan", "UAN", "text", "emp", (r) => text(E(r)?.uanNumber), { groupable: false }),
    f("emp.pfNumber", "PF number", "text", "emp", (r) => text(E(r)?.pfNumber), { groupable: false }),
    f("emp.esiNumber", "ESIC number", "text", "emp", (r) => text(E(r)?.esiNumber), { groupable: false }),
    f("emp.paymentMode", "Salary payment mode", "text", "emp", (r) => code(E(r)?.salaryPaymentMode), { options: options(SALARY_PAYMENT_MODES) }),
    f("emp.bank", "Bank name", "text", "emp", (r) => text(E(r)?.bankName)),
    f("emp.account", "Bank account no.", "text", "emp", (r) => text(E(r)?.bankAccountNumber), { groupable: false }),
    f("emp.ifsc", "IFSC", "text", "emp", (r) => text(E(r)?.ifscCode), { groupable: false }),
    f("emp.crn", "CRN", "text", "emp", (r) => text(E(r)?.crnNumber), { groupable: false }),
    f("emp.pfApplicable", "PF applicable", "boolean", "emp", (r) => (E(r) ? E(r).pfApplicable !== false : null)),
    f("emp.epsApplicable", "EPS applicable", "boolean", "emp", (r) => (E(r) ? E(r).epsApplicable !== false : null)),
    f("emp.esiApplicable", "ESIC applicable", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).esiApplicable) : null)),
    f("emp.ptApplicable", "PT applicable", "boolean", "emp", (r) => (E(r) ? E(r).ptApplicable !== false : null)),
    f("emp.bonusApplicable", "Bonus applicable", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).bonusApplicable) : null)),
    f("emp.loanApplicable", "Loan applicable", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).loanApplicable) : null)),
    f("emp.advanceApplicable", "Advance applicable", "boolean", "emp", (r) => (E(r) ? Boolean(E(r).advanceApplicable) : null)),
  ];

  const salary = [
    "emp.code",
    "emp.name",
    f("emp.structure", "Salary structure", "text", "emp", (r, L) => name(L, "structure", E(r)?.salaryStructureId) ?? (E(r) ? "Typed by hand" : null)),
    f("emp.salaryAmount", "Salary amount entered", "money", "emp", (r) => money(E(r)?.salaryAmount), { total: null }),
    f("emp.basic", "Basic", "money", "emp", (r) => money(E(r)?.basic)),
    f("emp.hra", "HRA", "money", "emp", (r) => money(E(r)?.hra)),
    f("emp.conveyance", "Conveyance", "money", "emp", (r) => money(E(r)?.conveyance)),
    f("emp.special", "Special allowance", "money", "emp", (r) => money(E(r)?.specialAllowance)),
    f("emp.other", "Other allowance", "money", "emp", (r) => money(E(r)?.otherAllowance)),
    ...liveHeads.map((h) =>
      f(`emp.head.${h.code}`, h.name, "money", "emp", (r) => (E(r) ? moneyOr0(((E(r).extraHeads ?? []) as AnyDoc[]).find((x) => String(x.code) === h.code)?.amount) : null), { hint: `Salary head ${h.code}` })
    ),
    f("emp.monthlyGross", "Monthly gross", "money", "emp", (r) => (E(r) ? structureGross(E(r)).toFixed(2) : null)),
    f("emp.annualGross", "Annual gross", "money", "emp", (r) => (E(r) ? structureGross(E(r)).times(12).toFixed(2) : null)),
    f("emp.pt", "Professional tax (fixed)", "money", "emp", (r) => money(E(r)?.professionalTax)),
    f("emp.tds", "Monthly TDS", "money", "emp", (r) => money(E(r)?.monthlyTds)),
  ];

  const SH = (r: RowCtx, L: Lookups) => (E(r)?.shiftId ? L.shifts.get(String(E(r).shiftId)) : undefined);
  const shift = [
    "emp.code",
    "emp.name",
    f("emp.shift", "Shift", "text", "emp", (r, L) => text(SH(r, L)?.name)),
    f("emp.shiftStart", "Shift start", "time", "emp", (r, L) => text(SH(r, L)?.startTime), { groupable: false }),
    f("emp.shiftEnd", "Shift end", "time", "emp", (r, L) => text(SH(r, L)?.endTime), { groupable: false }),
    f("emp.grace", "Grace minutes", "number", "emp", (r, L) => SH(r, L)?.graceMinutes ?? null),
    f("emp.halfDayHours", "Half-day hours", "number", "emp", (r, L) => SH(r, L)?.halfDayHours ?? null),
    f("emp.fullDayHours", "Full-day hours", "number", "emp", (r, L) => SH(r, L)?.fullDayHours ?? null),
  ];
  const weeklyOff = [
    "emp.code",
    "emp.name",
    "emp.shift",
    f("emp.weeklyOff1", "Weekly off 1", "text", "emp", (r, L) => code(SH(r, L)?.weeklyOff1)),
    f("emp.weeklyOff2", "Weekly off 2", "text", "emp", (r, L) => code(SH(r, L)?.weeklyOff2)),
  ];

  /* Daily attendance (one row per day) */
  const A = (r: RowCtx) => r.att;
  const attStatus = options(ATTENDANCE_STATUSES);
  f("att.date", "Attendance date", "date", "attDay", (r) => day(A(r)?.date));
  f("att.weekday", "Day", "text", "attDay", (r) => weekday(A(r)?.date), { options: WEEKDAY });
  f("att.status", "Attendance status", "text", "attDay", (r) => code(A(r)?.status), { options: attStatus });
  f("att.checkIn", "In-time", "time", "attDay", (r) => text(A(r)?.checkIn), { groupable: false });
  f("att.checkOut", "Out-time", "time", "attDay", (r) => text(A(r)?.checkOut), { groupable: false });
  f("att.workedHours", "Working hours", "number", "attDay", (r) => (A(r) ? hours(A(r).workedMinutes) : null), { total: "sum" });
  f("att.lateMinutes", "Late minutes", "number", "attDay", (r) => (A(r) ? Number(A(r).lateMinutes ?? 0) : null), { total: "sum" });
  f("att.isLate", "Late", "boolean", "attDay", (r) => (A(r) ? Number(A(r).lateMinutes ?? 0) > 0 : null));
  f("att.earlyMinutes", "Early going minutes", "number", "attDay", (r) => (A(r) ? Number(A(r).earlyMinutes ?? 0) : null), { total: "sum" });
  f("att.isEarly", "Left early", "boolean", "attDay", (r) => (A(r) ? Number(A(r).earlyMinutes ?? 0) > 0 : null));
  f("att.otHours", "Overtime hours", "number", "attDay", (r) => (A(r) ? hours(A(r).overtimeMinutes) : null), { total: "sum" });
  f("att.source", "Marked by", "text", "attDay", (r) => code(A(r)?.source), { options: options(ATTENDANCE_SOURCES) });
  f("att.leavePaid", "Leave paid", "boolean", "attDay", (r) => (A(r)?.leaveApplicationId ? A(r).leaveIsPaid !== false : null));
  f("att.notes", "Attendance notes", "text", "attDay", (r) => text(A(r)?.notes), { groupable: false });

  /* Monthly attendance (one row per employee per month) */
  const M = (r: RowCtx) => r.attMonth;
  const mnum = (key: string, label: string, get: (m: AttMonthRec) => number | string, hint?: string) =>
    f(key, label, "number", "attMonth", (r) => (M(r) ? get(M(r)!) : null), { total: "sum", hint });
  const monthly = [
    "emp.code",
    "emp.name",
    "period.month",
    mnum("am.days", "Days in month", (m) => m.daysInMonth),
    mnum("am.present", "Present days", (m) => m.summary.present, "Half days count half; unmarked working days are counted separately"),
    mnum("am.absent", "Absent days", (m) => m.summary.absent),
    mnum("am.halfDays", "Half days", (m) => m.summary.halfDays),
    mnum("am.paidLeave", "Paid leave days", (m) => m.summary.paidLeave),
    mnum("am.unpaidLeave", "Unpaid leave days", (m) => m.summary.unpaidLeave),
    mnum("am.holidays", "Holidays", (m) => m.summary.holidays),
    mnum("am.weeklyOffs", "Weekly offs", (m) => m.summary.weeklyOffs),
    mnum("am.onDuty", "On-duty days", (m) => m.summary.onDuty),
    mnum("am.unmarked", "Unmarked days", (m) => m.summary.unmarked, "Working days with nothing recorded (paid as present)"),
    mnum("am.notEmployed", "Days not employed", (m) => m.summary.notEmployed),
    mnum("am.lateDays", "Late days", (m) => m.summary.lateDays),
    mnum("am.lateMinutes", "Late minutes (total)", (m) => m.lateMinutes),
    mnum("am.earlyDays", "Early going days", (m) => m.earlyDays),
    mnum("am.earlyMinutes", "Early going minutes (total)", (m) => m.earlyMinutes),
    mnum("am.otHours", "Overtime hours (month)", (m) => hours(m.overtimeMinutes)),
    mnum("am.workedHours", "Working hours (month)", (m) => hours(m.workedMinutes)),
    mnum("am.penaltyDays", "Late / early penalty days", (m) => m.summary.penaltyDays),
    mnum("am.lopDays", "Loss-of-pay days", (m) => m.summary.lopDays),
    mnum("am.payableDays", "Payable days", (m) => new Decimal(m.daysInMonth).minus(m.summary.lopDays).toString()),
  ];

  /* Leave applications */
  const LV = (r: RowCtx) => r.leave;
  f("leave.number", "Leave number", "text", "leaveApp", (r) => text(LV(r)?.leaveNumber), { groupable: false });
  f("leave.type", "Leave type", "text", "leaveApp", (r, L) => name(L, "leaveType", LV(r)?.leaveTypeId));
  f("leave.from", "Leave from", "date", "leaveApp", (r) => day(LV(r)?.fromDate));
  f("leave.to", "Leave to", "date", "leaveApp", (r) => day(LV(r)?.toDate));
  f("leave.days", "Leave days", "number", "leaveApp", (r) => (LV(r) ? Number(LV(r).days ?? 0) : null), { total: "sum" });
  f("leave.halfDay", "Half day", "boolean", "leaveApp", (r) => yesNo(LV(r)?.halfDay));
  f("leave.half", "Half taken off", "text", "leaveApp", (r) => (!LV(r)?.halfDay ? null : LV(r)?.leaveHalf === "FIRST" ? "1st half" : LV(r)?.leaveHalf === "SECOND" ? "2nd half" : null), { options: ["1st half", "2nd half"] });
  f("leave.reason", "Leave reason", "text", "leaveApp", (r) => text(LV(r)?.reason), { groupable: false });
  f("leave.status", "Leave status", "text", "leaveApp", (r) => code(LV(r)?.status), { options: options(LEAVE_STATUSES) });
  f("leave.appliedOn", "Applied on", "date", "leaveApp", (r) => day(LV(r)?.createdAt));
  f("leave.decidedAs", "Decided by", "text", "leaveApp", (r) => (LV(r)?.decidedAs === "MANAGER" ? "Reporting manager" : LV(r)?.decidedAs === "HR" ? "HR" : null), { options: ["HR", "Reporting manager"] });
  f("leave.decidedOn", "Decided on", "date", "leaveApp", (r) => day(LV(r)?.decidedAt));
  f("leave.note", "Decision note", "text", "leaveApp", (r) => text(LV(r)?.decisionNote), { groupable: false });
  const leaveApp = ["emp.code", "emp.name", "leave.number", "leave.type", "leave.from", "leave.to", "leave.days", "leave.halfDay", "leave.half", "leave.reason", "leave.status", "leave.appliedOn", "leave.decidedAs", "leave.decidedOn", "leave.note"];
  const leaveMgmt = ["emp.code", "emp.name", "period.month", "am.paidLeave", "am.unpaidLeave", "leave.type", "leave.days", "leave.status"];

  /* Leave balance, one set of columns per leave type */
  const leaveBal: string[] = ["emp.code", "emp.name", f("lb.year", "Leave year", "text", "leaveBal", (r, L) => (r.leaveBal ? String(L.leaveYear) : null), { hint: "The calendar year the report's period ends in" })];
  for (const t of leaveTypes) {
    const B = (r: RowCtx) => r.leaveBal?.get(String(t._id));
    const n = (k: string, label: string, get: (b: LeaveBalance) => number) => leaveBal.push(f(`lb.${t.code}.${k}`, `${t.code} ${label}`, "number", "leaveBal", (r) => (r.leaveBal ? (B(r) ? get(B(r)!) : 0) : null), { total: "sum", hint: t.name }));
    n("granted", "granted", (b) => b.allocated);
    n("carried", "carried forward", (b) => b.carriedForward);
    n("availed", "availed", (b) => b.used);
    n("pending", "pending", (b) => b.pending);
    n("balance", "balance", (b) => b.available);
  }
  leaveBal.push(f("lb.total", "Total leave balance", "number", "leaveBal", (r) => (r.leaveBal ? [...r.leaveBal.values()].reduce((t, b) => t.plus(b.available), new Decimal(0)).toString() : null), { total: "sum" }));

  /* Holidays (a list on its own) */
  const H = (r: RowCtx) => r.holiday;
  const holiday = [
    f("hol.name", "Holiday", "text", "holiday", (r) => text(H(r)?.name)),
    f("hol.date", "Holiday date", "date", "holiday", (r) => day(H(r)?.date)),
    f("hol.weekday", "Holiday day", "text", "holiday", (r) => weekday(H(r)?.date), { options: WEEKDAY }),
    f("hol.type", "Holiday type", "text", "holiday", (r) => code(H(r)?.holidayType), { options: options(HOLIDAY_TYPES) }),
    f("hol.calendar", "Holiday calendar", "text", "holiday", (r, L) => (H(r) ? name(L, "calendar", H(r).calendarId) ?? "All employees" : null)),
    f("hol.description", "Holiday description", "text", "holiday", (r) => text(H(r)?.description), { groupable: false }),
    "period.month",
    "period.year",
  ];

  /* Payroll (one payslip per employee per month) */
  const P = (r: RowCtx) => r.payslip;
  const runOf = (r: RowCtx) => P(r)?.run;
  f("ps.run", "Payroll run no.", "text", "payslip", (r) => text(runOf(r)?.runNumber), { groupable: false });
  f("ps.status", "Payroll status", "text", "payslip", (r) => code(runOf(r)?.status ?? P(r)?.status), { options: options(PAYROLL_STATUSES) });
  f("ps.approvedOn", "Payroll approved on", "date", "payslip", (r) => day(runOf(r)?.approvedAt));
  f("ps.paidOn", "Payment date", "date", "payslip", (r) => day(runOf(r)?.paidAt));
  f("ps.payRef", "Payment reference", "text", "payslip", (r) => text(runOf(r)?.paymentReference), { groupable: false });
  f("ps.payMode", "Paid by", "text", "payslip", (r) => code(P(r)?.employee?.paymentMode), { options: options(SALARY_PAYMENT_MODES) });
  f("ps.structure", "Salary structure (as paid)", "text", "payslip", (r) => (P(r) ? text(P(r)!.employee?.salaryStructure) ?? "Typed by hand" : null));
  const pnum = (key: string, label: string, get: (p: AnyDoc) => unknown) => f(key, label, "number", "payslip", (r) => (P(r) ? Number(get(P(r)!) ?? 0) : null), { total: "sum" });
  pnum("ps.days", "Days in month (payslip)", (p) => p.daysInMonth);
  pnum("ps.payableDays", "Paid days", (p) => p.payableDays);
  pnum("ps.lopDays", "LOP days (payslip)", (p) => p.lopDays);
  pnum("ps.presentDays", "Present days (payslip)", (p) => p.presentDays);
  pnum("ps.paidLeave", "Paid leave (payslip)", (p) => p.paidLeaveDays);
  pnum("ps.holidays", "Holidays (payslip)", (p) => p.holidays);
  pnum("ps.weeklyOffs", "Weekly offs (payslip)", (p) => p.weeklyOffs);
  pnum("ps.unmarked", "Unmarked days paid", (p) => p.unmarkedDays);

  const earningCodes: { code: string; label: string }[] = [
    { code: "BASIC", label: "Basic (earned)" },
    { code: "HRA", label: "HRA (earned)" },
    { code: "CONV", label: "Conveyance (earned)" },
    { code: "SPECIAL", label: "Special allowance (earned)" },
    { code: "OTHER", label: "Other allowance (earned)" },
    ...[...heads.values()].map((h) => ({ code: h.code, label: `${h.name} (earned)` })),
    ...components.filter((c) => c.kind !== "DEDUCTION").map((c) => ({ code: String(c.code), label: String(c.name) })),
    { code: "ARR_INC", label: "Increment arrears" },
    { code: "ARR_DAY", label: "Day arrears" },
    { code: "ARR_DA", label: "DA arrears" },
  ];
  const seenE = new Set<string>();
  const earnKeys = earningCodes.filter((e) => !seenE.has(e.code) && seenE.add(e.code)).map((e) => f(`ps.earn.${e.code}`, e.label, "money", "payslip", (r) => line(r, `E:${e.code}`), { hint: `Payslip earning ${e.code}` }));
  const deductionCodes = [
    { code: "PF", label: "PF (employee)" },
    { code: "ESI", label: "ESIC (employee)" },
    { code: "PT", label: "Professional tax" },
    { code: "TDS", label: "TDS" },
    { code: "LOAN", label: "Advance / loan recovery" },
    ...components.filter((c) => c.kind === "DEDUCTION").map((c) => ({ code: String(c.code), label: String(c.name) })),
  ];
  const seenD = new Set<string>();
  const dedKeys = deductionCodes.filter((d) => !seenD.has(d.code) && seenD.add(d.code)).map((d) => f(`ps.ded.${d.code}`, d.label, "money", "payslip", (r) => line(r, `D:${d.code}`), { hint: `Payslip deduction ${d.code}` }));
  f("ps.er.PF_ER", "PF (employer)", "money", "payslip", (r) => line(r, "R:PF_ER"));
  f("ps.er.ESI_ER", "ESIC (employer)", "money", "payslip", (r) => line(r, "R:ESI_ER"));
  f("ps.gross", "Gross salary", "money", "payslip", (r) => money(P(r)?.grossEarnings));
  f("ps.reimb", "Reimbursements (payslip)", "money", "payslip", (r) => money(P(r)?.reimbursements));
  f("ps.otherDed", "Other deductions", "money", "payslip", (r) => {
    if (!P(r)) return null;
    const known = ["PF", "ESI", "PT", "TDS"].reduce((t, c) => t.plus(P(r)!.lines?.get(`D:${c}`) ?? 0), new Decimal(0));
    return dec(P(r)!.totalDeductions).minus(known).toFixed(2);
  }, { hint: "Deductions other than PF, ESIC, PT and TDS" });
  f("ps.totalDed", "Total deductions", "money", "payslip", (r) => money(P(r)?.totalDeductions));
  f("ps.net", "Net salary", "money", "payslip", (r) => money(P(r)?.netPay));
  f("ps.employerTotal", "Employer contributions", "money", "payslip", (r) => (P(r) ? ((P(r)!.employerContributions ?? []) as AnyDoc[]).reduce((t, l) => t.plus(dec(l.amount)), new Decimal(0)).toFixed(2) : null));
  f("ps.ctc", "Cost to company (month)", "money", "payslip", (r) => (P(r) ? dec(P(r)!.grossEarnings).plus(((P(r)!.employerContributions ?? []) as AnyDoc[]).reduce((t, l) => t.plus(dec(l.amount)), new Decimal(0))).toFixed(2) : null));
  f("ps.pfWages", "PF wages", "money", "payslip", (r) => money(P(r)?.pfWages));
  f("ps.esiWages", "ESIC wages", "money", "payslip", (r) => money(P(r)?.esiWages));
  f("ps.uan", "UAN (as paid)", "text", "payslip", (r) => text(P(r)?.employee?.uanNumber), { groupable: false });
  f("ps.esiNo", "ESIC no. (as paid)", "text", "payslip", (r) => text(P(r)?.employee?.esiNumber), { groupable: false });
  f("ps.pan", "PAN (as paid)", "text", "payslip", (r) => text(P(r)?.employee?.panNumber), { groupable: false });

  const payrollProcessing = ["emp.code", "emp.name", "period.month", "ps.run", "ps.status", "ps.approvedOn", "ps.paidOn", "ps.payRef", "ps.payMode", "ps.structure", "ps.gross", "ps.net"];
  const salaryRegister = ["emp.code", "emp.name", "period.month", ...earnKeys, "ps.gross", "ps.reimb", ...dedKeys, "ps.otherDed", "ps.totalDed", "ps.net", "ps.er.PF_ER", "ps.er.ESI_ER", "ps.employerTotal", "ps.ctc"];
  const payslip = ["emp.code", "emp.name", "period.month", "ps.days", "ps.payableDays", "ps.lopDays", "ps.presentDays", "ps.paidLeave", "ps.holidays", "ps.weeklyOffs", "ps.unmarked", "ps.gross", "ps.totalDed", "ps.net"];
  const pf = ["emp.code", "emp.name", "period.month", "ps.uan", "ps.pfWages", "ps.ded.PF", "ps.er.PF_ER"];
  const esic = ["emp.code", "emp.name", "period.month", "ps.esiNo", "ps.esiWages", "ps.ded.ESI", "ps.er.ESI_ER"];
  const tds = ["emp.code", "emp.name", "period.month", "ps.pan", "ps.gross", "ps.ded.TDS", "emp.tds"];
  const pt = ["emp.code", "emp.name", "period.month", "ps.gross", "ps.ded.PT", "emp.pt"];

  /* Advances */
  const LN = (r: RowCtx) => r.loan;
  const outstanding = (l: AnyDoc) => (l.status === "ACTIVE" ? Decimal.max(dec(l.amount).minus(dec(l.repaidAmount)), 0) : new Decimal(0));
  const advance = [
    "emp.code",
    "emp.name",
    f("loan.number", "Advance number", "text", "loan", (r) => text(LN(r)?.loanNumber), { groupable: false }),
    f("loan.type", "Advance type", "text", "loan", (r) => code(LN(r)?.loanType), { options: ["Advance", "Loan", "Pf Loan"] }),
    f("loan.date", "Advance date", "date", "loan", (r) => day(LN(r)?.issueDate)),
    f("loan.amount", "Advance amount", "money", "loan", (r) => money(LN(r)?.amount)),
    f("loan.emi", "Monthly instalment", "money", "loan", (r) => money(LN(r)?.emiAmount)),
    f("loan.startMonth", "Recovery starts", "month", "loan", (r) => ym(LN(r)?.startYear, LN(r)?.startMonth)),
    f("loan.repaid", "Recovered amount", "money", "loan", (r) => money(LN(r)?.repaidAmount)),
    f("loan.outstanding", "Remaining amount", "money", "loan", (r) => (LN(r) ? outstanding(LN(r)).toFixed(2) : null)),
    f("loan.instalments", "Instalments recovered", "number", "loan", (r) => (LN(r) ? ((LN(r).repayments ?? []) as AnyDoc[]).length : null), { total: "sum" }),
    f("loan.status", "Advance status", "text", "loan", (r) => code(LN(r)?.status), { options: options(LOAN_STATUSES) }),
    f("loan.reason", "Advance reason", "text", "loan", (r) => text(LN(r)?.reason), { groupable: false }),
    f("loan.requestedBy", "Requested by", "text", "loan", (r) => code(LN(r)?.requestedBy), { options: ["Employee", "Hr"] }),
    f("loan.decidedOn", "Advance decided on", "date", "loan", (r) => day(LN(r)?.decidedAt)),
    f("loan.note", "Advance decision note", "text", "loan", (r) => text(LN(r)?.decisionNote), { groupable: false }),
    f("lt.count", "Active advances", "number", "loanTot", (r) => (r.loanTot ? r.loanTot.count : null), { total: "sum" }),
    f("lt.issued", "Active advances issued", "money", "loanTot", (r) => (r.loanTot ? r.loanTot.issued.toFixed(2) : null)),
    f("lt.outstanding", "Total outstanding advance", "money", "loanTot", (r) => (r.loanTot ? r.loanTot.outstanding.toFixed(2) : null), { hint: "Everything still to recover on active advances, as of today" }),
  ];
  const RP = (r: RowCtx) => r.repay;
  const recovery = [
    "emp.code",
    "emp.name",
    "loan.number",
    "loan.type",
    f("rp.month", "Recovery month", "month", "repay", (r) => (RP(r)?.month ? monthKey(RP(r)!.month!) : null)),
    f("rp.date", "Recovered on", "date", "repay", (r) => day(RP(r)?.at)),
    f("rp.amount", "Recovery amount", "money", "repay", (r) => money(RP(r)?.amount)),
    f("rp.via", "Recovered through", "text", "repay", (r) => RP(r)?.via ?? null, { options: ["Payroll", "F&F settlement", "Claims set off", "Manual"] }),
    f("rp.note", "Recovery note", "text", "repay", (r) => text(RP(r)?.note), { groupable: false }),
    "ps.ded.LOAN",
  ];

  /* Claims */
  const CL = (r: RowCtx) => r.claim;
  f("cl.number", "Claim number", "text", "claim", (r) => text(CL(r)?.claimNumber), { groupable: false });
  f("cl.date", "Claim date", "date", "claim", (r) => day(CL(r)?.claimDate));
  f("cl.category", "Claim category", "text", "claim", (r) => code(CL(r)?.category), { options: options(CLAIM_CATEGORIES) });
  f("cl.amount", "Claim amount", "money", "claim", (r) => money(CL(r)?.amount));
  f("cl.description", "Claim description", "text", "claim", (r) => text(CL(r)?.description), { groupable: false });
  f("cl.bill", "Bill reference", "text", "claim", (r) => text(CL(r)?.billReference), { groupable: false });
  f("cl.hasBill", "Bill attached", "boolean", "claim", (r) => (CL(r) ? Boolean(CL(r).attachment) : null));
  f("cl.status", "Approval status", "text", "claim", (r) => code(CL(r)?.status), { options: options(CLAIM_STATUSES) });
  f("cl.decidedOn", "Claim decided on", "date", "claim", (r) => day(CL(r)?.decidedAt));
  f("cl.note", "Claim decision note", "text", "claim", (r) => text(CL(r)?.decisionNote), { groupable: false });
  f("cl.paid", "Payment status", "text", "claim", (r) => (CL(r) ? (CL(r).status === "REIMBURSED" ? "Paid" : CL(r).status === "APPROVED" ? "To be paid" : "Not payable") : null), { options: ["Paid", "To be paid", "Not payable"] });
  f("cl.mode", "Paid through", "text", "claim", (r) => code(CL(r)?.settlementMode), { options: options(CLAIM_SETTLEMENT_MODES) });
  f("cl.settledOn", "Reimbursed on", "date", "claim", (r) => day(CL(r)?.settledAt));
  f("cl.reference", "Payment reference (claim)", "text", "claim", (r) => text(CL(r)?.settlementReference), { groupable: false });
  f("cl.payIn", "Pay with payroll of", "month", "claim", (r) => ym(CL(r)?.payInYear, CL(r)?.payInMonth));
  f("cl.run", "Paid in payroll run", "text", "claim", (r, L) => name(L, "run", CL(r)?.payrollRunId), { groupable: false });
  const claims = ["emp.code", "emp.name", "cl.number", "cl.date", "cl.category", "cl.amount", "cl.description", "cl.bill", "cl.hasBill", "cl.status", "cl.decidedOn", "cl.note", "cl.paid"];
  const reimbursement = ["emp.code", "emp.name", "cl.number", "cl.date", "cl.category", "cl.amount", "cl.status", "cl.paid", "cl.mode", "cl.settledOn", "cl.reference", "cl.payIn", "cl.run", "ps.reimb"];

  /* Assets */
  const AL = (r: RowCtx) => r.alloc;
  const assetOf = (r: RowCtx) => AL(r)?.asset;
  f("al.number", "Allocation number", "text", "alloc", (r) => text(AL(r)?.allocationNumber), { groupable: false });
  f("al.tag", "Asset code", "text", "alloc", (r) => text(assetOf(r)?.assetTag), { groupable: false });
  f("al.name", "Asset name", "text", "alloc", (r) => text(assetOf(r)?.name));
  f("al.category", "Asset category", "text", "alloc", (r) => text(assetOf(r)?.category));
  f("al.serial", "Serial number", "text", "alloc", (r) => text(assetOf(r)?.serialNumber), { groupable: false });
  f("al.value", "Asset value", "money", "alloc", (r) => (assetOf(r) ? money(assetOf(r).value) : null));
  f("al.allocatedOn", "Allocation date", "date", "alloc", (r) => day(AL(r)?.allocatedOn));
  f("al.expectedReturn", "Expected return", "date", "alloc", (r) => day(AL(r)?.expectedReturnDate));
  f("al.conditionIssue", "Condition at issue", "text", "alloc", (r) => code(AL(r)?.conditionAtIssue), { options: options(ASSET_CONDITIONS) });
  f("al.issueNotes", "Issue notes", "text", "alloc", (r) => text(AL(r)?.issueNotes), { groupable: false });
  f("al.status", "Allocation status", "text", "alloc", (r) => code(AL(r)?.status), { options: ["Allocated", "Returned"] });
  f("al.returnedOn", "Return date", "date", "alloc", (r) => day(AL(r)?.returnedOn));
  f("al.outcome", "Return outcome", "text", "alloc", (r) => code(AL(r)?.outcome), { options: options(ASSET_RETURN_OUTCOMES) });
  f("al.conditionReturn", "Condition at return", "text", "alloc", (r) => code(AL(r)?.conditionAtReturn), { options: options(ASSET_CONDITIONS) });
  f("al.recovery", "Recovery for damage / loss", "money", "alloc", (r) => money(AL(r)?.recoveryAmount));
  f("al.returnNotes", "Return notes", "text", "alloc", (r) => text(AL(r)?.returnNotes), { groupable: false });
  f("al.daysHeld", "Days held", "number", "alloc", (r, L) => {
    if (!AL(r)?.allocatedOn) return null;
    const end = AL(r).returnedOn ? new Date(AL(r).returnedOn) : L.today;
    return Math.max(0, Math.round((end.getTime() - new Date(AL(r).allocatedOn).getTime()) / 86400000));
  });
  f("al.overdue", "Overdue", "boolean", "alloc", (r, L) => (AL(r) ? AL(r).status === "ALLOCATED" && Boolean(AL(r).expectedReturnDate) && new Date(AL(r).expectedReturnDate) < L.today : null));
  f("ah.count", "Assets held now", "number", "assetsHeld", (r) => (r.assetsHeld ? r.assetsHeld.count : null), { total: "sum" });
  f("ah.value", "Value of assets held", "money", "assetsHeld", (r) => (r.assetsHeld ? r.assetsHeld.value.toFixed(2) : null));
  const allocation = ["emp.code", "emp.name", "al.number", "al.tag", "al.name", "al.category", "al.serial", "al.value", "al.allocatedOn", "al.expectedReturn", "al.conditionIssue", "al.issueNotes", "al.status", "al.daysHeld", "al.overdue", "ah.count", "ah.value"];
  const assetReturn = ["emp.code", "emp.name", "al.number", "al.tag", "al.name", "al.category", "al.serial", "al.allocatedOn", "al.returnedOn", "al.outcome", "al.conditionReturn", "al.recovery", "al.returnNotes", "al.daysHeld"];
  const assetHistory = ["emp.code", "emp.name", "al.number", "al.tag", "al.name", "al.category", "al.serial", "al.value", "al.allocatedOn", "al.expectedReturn", "al.conditionIssue", "al.status", "al.returnedOn", "al.outcome", "al.conditionReturn", "al.recovery", "al.daysHeld"];
  const AS = (r: RowCtx) => r.asset;
  const register = [
    f("as.tag", "Asset code (register)", "text", "asset", (r) => text(AS(r)?.assetTag), { groupable: false }),
    f("as.name", "Asset name (register)", "text", "asset", (r) => text(AS(r)?.name)),
    f("as.category", "Asset category (register)", "text", "asset", (r) => text(AS(r)?.category)),
    f("as.serial", "Serial number (register)", "text", "asset", (r) => text(AS(r)?.serialNumber), { groupable: false }),
    f("as.condition", "Asset condition", "text", "asset", (r) => code(AS(r)?.condition), { options: options(ASSET_CONDITIONS) }),
    f("as.status", "Asset status", "text", "asset", (r) => code(AS(r)?.assetStatus), { options: options(ASSET_STATUSES) }),
    f("as.value", "Asset value (register)", "money", "asset", (r) => money(AS(r)?.value)),
    f("as.purchaseDate", "Purchase date", "date", "asset", (r) => day(AS(r)?.purchaseDate)),
    f("as.assignedDate", "With holder since", "date", "asset", (r) => day(AS(r)?.assignedDate)),
    "emp.code",
    "emp.name",
  ];

  /* Incentive & variable pay */
  const variableKeys = components.map((c) =>
    f(`var.${c.code}`, `${c.name} (entered)`, "money", "variable", (r) => (r.variables ? (r.variables.get(String(c.code)) ?? new Decimal(0)).toFixed(2) : null), { hint: `${c.kind === "DEDUCTION" ? "Deduction" : "Earning"} ${c.code} entered for the month` })
  );
  const sumKinds = (r: RowCtx, kind: string) => (r.variables ? components.filter((c) => (c.kind === "DEDUCTION") === (kind === "DEDUCTION")).reduce((t, c) => t.plus(r.variables!.get(String(c.code)) ?? 0), new Decimal(0)).toFixed(2) : null);
  f("var.earnings", "Total variable earnings", "money", "variable", (r) => sumKinds(r, "EARNING"));
  f("var.deductions", "Total variable deductions", "money", "variable", (r) => sumKinds(r, "DEDUCTION"));
  const incentiveCalc = ["emp.code", "emp.name", "period.month", ...variableKeys, "var.earnings", "var.deductions"];
  const incentivePay = ["emp.code", "emp.name", "period.month", ...components.filter((c) => c.kind !== "DEDUCTION").map((c) => `ps.earn.${c.code}`), "ps.status", "ps.paidOn"];

  const ATT = ["hr-attendance.view"];
  const MONTHLY = ["hr-attendance-monthly.view", "hr-attendance-register.view", "hr-report-attendance-summary.view", "hr-attendance.view"];
  const modules: ModuleSpec[] = [
    { key: "employee", section: "Employees", label: "Employee Master", description: "Code, department, designation, grade, manager, branch, location, status and dates.", fields: empMaster, permissions: EMP_BASIC_PERMS },
    { key: "employee-personal", section: "Employees", label: "Personal & Contact", description: "Gender, birth date, contact numbers, emails, addresses and qualifications.", fields: empPersonal, permissions: ["hr-employees.view", "hr-employee-directory.view"] },
    { key: "employee-statutory", section: "Employees", label: "Statutory & Bank Details", description: "PAN, Aadhaar, UAN, PF and ESIC numbers, bank account and applicability flags.", fields: empStatutory, permissions: ["hr-employees.edit", "hr-payroll.view", "hr-report-bank-transfer.view", "hr-report-pf-statement.view", "hr-report-esi-statement.view"] },
    { key: "attendance-daily", section: "Time & Leave", label: "Daily Attendance", description: "One row per employee per day: status, hours and how it was marked.", fields: ["emp.code", "emp.name", "att.date", "att.weekday", "att.status", "att.workedHours", "att.source", "att.leavePaid", "att.notes"], permissions: ATT },
    { key: "attendance-monthly", section: "Time & Leave", label: "Monthly Attendance", description: "Present, absent, leave, holidays, weekly offs, LOP and payable days per month, as payroll counts them.", fields: monthly, permissions: MONTHLY },
    { key: "attendance-times", section: "Time & Leave", label: "In-Time & Out-Time", description: "Punch in and out times and the hours worked each day.", fields: ["emp.code", "emp.name", "att.date", "att.checkIn", "att.checkOut", "att.workedHours"], permissions: ATT },
    { key: "attendance-late", section: "Time & Leave", label: "Late Coming", description: "Days an employee came in after the shift's grace time.", fields: ["emp.code", "emp.name", "att.date", "att.checkIn", "att.lateMinutes", "att.isLate", "emp.shift"], permissions: ATT, suggestedFilter: { field: "att.lateMinutes", op: "gt", value: "0", value2: "" } },
    { key: "attendance-early", section: "Time & Leave", label: "Early Going", description: "Days an employee left before the shift ended.", fields: ["emp.code", "emp.name", "att.date", "att.checkOut", "att.earlyMinutes", "att.isEarly", "emp.shift"], permissions: ATT, suggestedFilter: { field: "att.earlyMinutes", op: "gt", value: "0", value2: "" } },
    { key: "attendance-overtime", section: "Time & Leave", label: "Overtime", description: "Overtime hours by day or by month, and who is on an OT rule.", fields: ["emp.code", "emp.name", "att.date", "att.otHours", "period.month", "am.otHours", "emp.otApplicable", "emp.otSetting"], permissions: [...ATT, ...MONTHLY, "hr-overtime.view"] },
    { key: "leave-management", section: "Time & Leave", label: "Leave Management", description: "Paid and unpaid leave days per month, and leave taken by type.", fields: leaveMgmt, permissions: ["hr-leaves.view", "hr-report-leave-register.view"] },
    { key: "leave-balance", section: "Time & Leave", label: "Leave Balance", description: "Granted, carried forward, availed, pending and balance for each of your leave types.", fields: leaveBal, permissions: ["hr-leave-balances.view"] },
    { key: "leave-application", section: "Time & Leave", label: "Leave Application", description: "Every leave request: type, dates, days, status and who decided.", fields: leaveApp, permissions: ["hr-leaves.view", "hr-report-leave-register.view"] },
    { key: "holiday", section: "Time & Leave", label: "Holiday", description: "The holiday list with type and calendar. Listed on its own (holidays are not per employee).", fields: holiday, permissions: ["hr-holidays.view"], standalone: true },
    { key: "weekly-off", section: "Time & Leave", label: "Weekly Off", description: "Each employee's weekly off days, and weekly offs in a month.", fields: [...weeklyOff, "period.month", "am.weeklyOffs"], permissions: ["hr-shifts.view", "hr-employees.view", "hr-shift-assign-employees.view"] },
    { key: "shift", section: "Time & Leave", label: "Shift Management", description: "Each employee's shift, its timings, grace and day lengths.", fields: shift, permissions: ["hr-shifts.view", "hr-employees.view", "hr-shift-assign-employees.view"] },
    { key: "salary-structure", section: "Payroll", label: "Salary Structure", description: "Current monthly salary: structure, every salary head, gross, PT and TDS.", fields: salary, permissions: ["hr-payroll.view", "hr-report-salary-register.view", "hr-report-salary-breakdown.view"] },
    { key: "payroll-processing", section: "Payroll", label: "Payroll Processing", description: "Payroll run, status, approval and payment per employee per month.", fields: payrollProcessing, permissions: PAYROLL_PERMS },
    { key: "salary-register", section: "Payroll", label: "Salary Register", description: "Every earning and deduction line, gross, net and employer cost from the payslips.", fields: salaryRegister, permissions: PAYROLL_PERMS },
    { key: "payslip", section: "Payroll", label: "Payslip", description: "Days paid, LOP and the payslip's totals.", fields: payslip, permissions: [...PAYROLL_PERMS, "hr-payslips.view"] },
    { key: "pf", section: "Payroll", label: "PF", description: "PF wages and employee / employer PF from the payslips.", fields: pf, permissions: [...PAYROLL_PERMS, "hr-report-pf-statement.view"] },
    { key: "esic", section: "Payroll", label: "ESIC", description: "ESIC wages and employee / employer ESIC from the payslips.", fields: esic, permissions: [...PAYROLL_PERMS, "hr-report-esi-statement.view"] },
    { key: "tds", section: "Payroll", label: "TDS", description: "Income tax deducted each month.", fields: tds, permissions: [...PAYROLL_PERMS, "hr-report-form-16.view"] },
    { key: "professional-tax", section: "Payroll", label: "Professional Tax", description: "Professional tax deducted each month.", fields: pt, permissions: PAYROLL_PERMS },
    { key: "advance", section: "Advance & Claim", label: "Advance Management", description: "Every advance or loan: amount, instalment, recovered and remaining.", fields: advance, permissions: ["hr-loans.view", "hr-loan-requests.view", "hr-report-loans-outstanding.view"] },
    { key: "advance-recovery", section: "Advance & Claim", label: "Advance Recovery", description: "Each instalment recovered: month, amount and how.", fields: recovery, permissions: ["hr-loans.view", "hr-report-loans-outstanding.view"] },
    { key: "claims", section: "Advance & Claim", label: "Expense Claims", description: "Claims with category, amount and approval status.", fields: claims, permissions: ["hr-claims.view", "hr-claim-settlement.view"] },
    { key: "reimbursement", section: "Advance & Claim", label: "Reimbursement", description: "How and when approved claims were paid.", fields: reimbursement, permissions: ["hr-claims.view", "hr-claim-settlement.view"] },
    { key: "asset-allocation", section: "Asset Management", label: "Asset Allocation", description: "Assets handed to employees, and what each employee holds now.", fields: allocation, permissions: ["hr-asset-allocation.view", "hr-report-assets-with-employees.view", "hr-report-asset-movement.view"] },
    { key: "asset-return", section: "Asset Management", label: "Asset Return", description: "Assets returned, their condition and recoveries.", fields: assetReturn, permissions: ["hr-asset-return.view", "hr-report-asset-movement.view"], suggestedFilter: { field: "al.status", op: "eq", value: "Returned", value2: "" } },
    { key: "asset-history", section: "Asset Management", label: "Asset History", description: "Every allocation and return in the period.", fields: assetHistory, permissions: ["hr-asset-allocation.view", "hr-asset-return.view", "hr-report-asset-movement.view"] },
    { key: "asset-register", section: "Asset Management", label: "Asset Register", description: "Every asset with status, value and current holder.", fields: register, permissions: ["hr-assets.view", "hr-report-asset-register.view"] },
    { key: "incentive-calculation", section: "Incentive Reports", label: "Incentive Calculation", description: "Incentive, bonus, overtime and other variable pay entered per month, one column per pay component.", fields: incentiveCalc, permissions: ["hr-incentive.view", "hr-variable-pay.view", "hr-payroll.view", "hr-report-attendance-incentive.view"] },
    { key: "incentive-payment", section: "Incentive Reports", label: "Incentive Payment", description: "Variable pay as paid on the payslips, with the payroll status and payment date.", fields: incentivePay, permissions: ["hr-payroll.view", "hr-incentive.view", "hr-report-salary-register.view"] },
  ];

  return {
    category: "EMPLOYEE",
    sources: EMP_SOURCES,
    fields: new Map(fields.map((x) => [x.key, x])),
    modules,
    identity,
    peopleLabel: "Employees",
    personOf: (r) => (r.emp ? String(r.emp._id) : null),
  };
}

/* ------------------------------------------------------------------ */
/* Contractor category                                                 */
/* ------------------------------------------------------------------ */

const CON_SOURCES: Record<string, SourceSpec> = {
  contractor: { key: "contractor", kind: "base", label: "Contractor" },
  worker: { key: "worker", kind: "base", label: "Worker" },
  period: { key: "period", kind: "month", label: "Month" },
  labour: { key: "labour", kind: "month", label: "Monthly wages" },
  slip: { key: "slip", kind: "month", label: "Labour payroll" },
  cAtt: { key: "cAtt", kind: "record", label: "Labour attendance", needsPeriod: true },
  lInc: { key: "lInc", kind: "record", label: "Labour incentive" },
};

function contractorDef(): CategoryDef {
  const fields: FieldSpec[] = [];
  const f = (key: string, label: string, type: FieldType, source: string, get: FieldSpec["get"], extra: Partial<FieldSpec> = {}) => {
    const total = extra.total !== undefined ? extra.total : type === "money" ? "sum" : null;
    fields.push({ key, label, type, source, get, groupable: type === "text" || type === "date" || type === "month" || type === "boolean", ...extra, total });
    return key;
  };
  const C = (r: RowCtx) => r.contractor ?? null;
  const W = (r: RowCtx) => r.worker ?? null;

  const identity = [
    f("c.code", "Contractor code", "text", "contractor", (r) => text(C(r)?.contractorCode), { groupable: false }),
    f("c.name", "Contractor name", "text", "contractor", (r) => text(C(r)?.name)),
    f("w.code", "Worker code", "text", "worker", (r) => text(W(r)?.workerCode), { groupable: false }),
    f("w.name", "Labour name", "text", "worker", (r) => text(W(r)?.name)),
    f("period.month", "Month", "month", "period", (r) => (r.month ? monthKey(r.month) : null)),
    f("period.year", "Year", "text", "period", (r) => (r.month ? String(r.month.year) : null)),
  ];

  const cShift = (r: RowCtx, L: Lookups) => (C(r)?.shiftId ? L.shifts.get(String(C(r).shiftId)) : undefined);
  const contractor = [
    "c.code",
    "c.name",
    f("c.firm", "Firm name", "text", "contractor", (r) => text(C(r)?.firmName)),
    f("c.parent", "Works under", "text", "contractor", (r, L) => (C(r)?.parentContractorId ? text(L.contractors.get(String(C(r).parentContractorId))?.name) : null)),
    f("c.supervisor", "Supervisor", "text", "contractor", (r, L) => (C(r)?.supervisorEmployeeId ? L.employees.get(String(C(r).supervisorEmployeeId))?.name ?? null : null)),
    f("c.department", "Department", "text", "contractor", (r, L) => name(L, "dept", C(r)?.departmentId)),
    f("c.branch", "Branch", "text", "contractor", (r, L) => name(L, "branch", C(r)?.branchId)),
    f("c.location", "Location", "text", "contractor", (r) => text(C(r)?.workLocation)),
    f("c.contractStatus", "Contract status", "text", "contractor", (r) => code(C(r)?.contractStatus), { options: options(CONTRACT_STATUSES) }),
    f("c.contractStart", "Contract start", "date", "contractor", (r) => day(C(r)?.contractStartDate)),
    f("c.contractEnd", "Contract end", "date", "contractor", (r) => day(C(r)?.contractEndDate)),
    f("c.licence", "Labour licence no.", "text", "contractor", (r) => text(C(r)?.labourLicenceNumber), { groupable: false }),
    f("c.licenceValid", "Licence valid up to", "date", "contractor", (r) => day(C(r)?.licenceValidUpto)),
    f("c.maxWorkers", "Licensed workers", "number", "contractor", (r) => (C(r) ? Number(C(r).maxWorkers ?? 0) : null)),
    f("c.workers", "Workers (now)", "number", "contractor", (r) => (C(r) ? Number(C(r)._workerCount ?? 0) : null), { total: "sum" }),
    f("c.gender", "Gender", "text", "contractor", (r) => code(C(r)?.gender), { options: options(GENDERS_HR) }),
    f("c.dob", "Date of birth", "date", "contractor", (r) => day(C(r)?.dateOfBirth)),
    f("c.father", "Father / spouse name", "text", "contractor", (r) => text(C(r)?.fatherOrSpouseName), { groupable: false }),
    f("c.phone", "Phone", "text", "contractor", (r) => text(C(r)?.phone), { groupable: false }),
    f("c.email", "Email", "text", "contractor", (r) => text(C(r)?.email), { groupable: false }),
    f("c.emergencyName", "Emergency contact", "text", "contractor", (r) => text(C(r)?.emergencyContactName), { groupable: false }),
    f("c.emergencyPhone", "Emergency phone", "text", "contractor", (r) => text(C(r)?.emergencyContactPhone), { groupable: false }),
    f("c.currentAddress", "Current address", "text", "contractor", (r) => text(C(r)?.currentAddress), { groupable: false }),
    f("c.permanentAddress", "Permanent address", "text", "contractor", (r) => text(C(r)?.permanentAddress), { groupable: false }),
    f("c.pan", "PAN", "text", "contractor", (r) => text(C(r)?.panNumber), { groupable: false }),
    f("c.aadhaar", "Aadhaar", "text", "contractor", (r) => text(C(r)?.aadhaarNumber), { groupable: false }),
    f("c.gstin", "GSTIN", "text", "contractor", (r) => text(C(r)?.gstin), { groupable: false }),
    f("c.pfCode", "PF code", "text", "contractor", (r) => text(C(r)?.pfCode), { groupable: false }),
    f("c.esiCode", "ESIC code", "text", "contractor", (r) => text(C(r)?.esiCode), { groupable: false }),
    f("c.paymentMode", "Payment mode", "text", "contractor", (r) => code(C(r)?.paymentMode), { options: options(SALARY_PAYMENT_MODES) }),
    f("c.bank", "Bank name", "text", "contractor", (r) => text(C(r)?.bankName)),
    f("c.account", "Bank account no.", "text", "contractor", (r) => text(C(r)?.bankAccountNumber), { groupable: false }),
    f("c.ifsc", "IFSC", "text", "contractor", (r) => text(C(r)?.ifscCode), { groupable: false }),
    f("c.defaultWage", "Default day wage", "money", "contractor", (r) => money(C(r)?.defaultDailyWage), { total: null }),
    f("c.recordStatus", "Record status", "text", "contractor", (r) => code(C(r)?.status), { options: ["Active", "Inactive"] }),
  ];
  const otTerms = [
    f("c.otRateType", "OT rate type", "text", "contractor", (r) => code(C(r)?.overtimeRateType), { options: options(OVERTIME_RATE_TYPES) }),
    f("c.otMultiplier", "OT multiplier", "number", "contractor", (r) => (C(r) ? Number(C(r).overtimeMultiplier ?? 0) : null)),
    f("c.otRate", "OT rate per hour (fixed)", "money", "contractor", (r) => money(C(r)?.overtimeRatePerHour), { total: null }),
    f("c.minOt", "Minimum OT minutes", "number", "contractor", (r) => (C(r) ? Number(C(r).minOvertimeMinutes ?? 0) : null)),
  ];
  f("c.shift", "Contractor shift", "text", "contractor", (r, L) => text(cShift(r, L)?.name));

  const wShift = (r: RowCtx, L: Lookups) => {
    const id = W(r)?.shiftId ?? C(r)?.shiftId;
    return id ? L.shifts.get(String(id)) : undefined;
  };
  const worker = [
    "w.code",
    "w.name",
    f("w.contractors", "Contractors", "text", "worker", (r, L) => (W(r) ? text(((W(r).contractorIds ?? []) as unknown[]).map((id) => L.contractors.get(String(id))?.name).filter(Boolean).join(", ")) : null), { hint: "Every contractor the worker works for" }),
    f("w.phone", "Phone", "text", "worker", (r) => text(W(r)?.phone), { groupable: false }),
    f("w.emergencyPhone", "Emergency phone", "text", "worker", (r) => text(W(r)?.emergencyPhone), { groupable: false }),
    f("w.gender", "Gender", "text", "worker", (r) => code(W(r)?.gender), { options: options(GENDERS_HR) }),
    f("w.father", "Father / spouse name", "text", "worker", (r) => text(W(r)?.fatherOrSpouseName), { groupable: false }),
    f("w.dob", "Date of birth", "date", "worker", (r) => day(W(r)?.dateOfBirth)),
    f("w.age", "Age (years)", "number", "worker", (r, L) => (W(r)?.dateOfBirth ? yearsBetween(W(r).dateOfBirth, L.today)?.split(".")[0] ?? null : null)),
    f("w.address", "Address", "text", "worker", (r) => text(W(r)?.address), { groupable: false }),
    f("w.aadhaar", "Aadhaar", "text", "worker", (r) => text(W(r)?.aadhaarNumber), { groupable: false }),
    f("w.skill", "Skill category", "text", "worker", (r) => code(W(r)?.skillCategory), { options: options(SKILL_CATEGORIES) }),
    f("w.doj", "Joining date", "date", "worker", (r) => day(W(r)?.dateOfJoining)),
    f("w.doe", "Exit date", "date", "worker", (r) => day(W(r)?.dateOfExit)),
    f("w.dailyWage", "Day wage", "money", "worker", (r) => (W(r) ? (dec(W(r).dailyWage).gt(0) ? dec(W(r).dailyWage) : dec(C(r)?.defaultDailyWage)).toFixed(2) : null), { total: null, hint: "The worker's own day wage, else the contractor's default" }),
    f("w.otRate", "OT rate per hour (worker)", "money", "worker", (r) => money(W(r)?.overtimeRatePerHour), { total: null }),
    f("w.recordStatus", "Record status", "text", "worker", (r) => code(W(r)?.status), { options: ["Active", "Inactive"] }),
  ];
  const shift = [
    "c.code",
    "c.name",
    "w.code",
    "w.name",
    f("w.shift", "Worker shift", "text", "worker", (r, L) => text(wShift(r, L)?.name), { hint: "The worker's own shift, else the contractor's" }),
    f("w.shiftStart", "Shift start", "time", "worker", (r, L) => text(wShift(r, L)?.startTime), { groupable: false }),
    f("w.shiftEnd", "Shift end", "time", "worker", (r, L) => text(wShift(r, L)?.endTime), { groupable: false }),
    f("w.fullDayHours", "Full-day hours", "number", "worker", (r, L) => wShift(r, L)?.fullDayHours ?? null),
    "c.shift",
  ];

  /* Daily labour attendance */
  const A = (r: RowCtx) => r.cAtt;
  f("ca.date", "Attendance date", "date", "cAtt", (r) => day(A(r)?.date));
  f("ca.weekday", "Day", "text", "cAtt", (r) => weekday(A(r)?.date), { options: WEEKDAY });
  f("ca.status", "Attendance status", "text", "cAtt", (r) => code(A(r)?.status), { options: options(CONTRACT_ATTENDANCE_STATUSES) });
  f("ca.checkIn", "In-time", "time", "cAtt", (r) => text(A(r)?.checkIn), { groupable: false });
  f("ca.checkOut", "Out-time", "time", "cAtt", (r) => text(A(r)?.checkOut), { groupable: false });
  f("ca.workedHours", "Working hours", "number", "cAtt", (r) => (A(r) ? hours(A(r).workedMinutes) : null), { total: "sum" });
  f("ca.otHours", "Overtime hours", "number", "cAtt", (r) => (A(r) ? hours(A(r).overtimeMinutes) : null), { total: "sum" });
  f("ca.otManual", "Overtime typed in", "boolean", "cAtt", (r) => yesNo(A(r)?.overtimeManual));
  f("ca.notes", "Attendance notes", "text", "cAtt", (r) => text(A(r)?.notes), { groupable: false });

  /* Monthly wages (overtimeReport) */
  const LB = (r: RowCtx) => r.labour;
  const lnum = (key: string, label: string, get: (o: OvertimeRow) => number | string) => f(key, label, "number", "labour", (r) => (LB(r) ? get(LB(r)!) : null), { total: "sum" });
  const lmoney = (key: string, label: string, get: (o: OvertimeRow) => string, total: "sum" | null = "sum") => f(key, label, "money", "labour", (r) => (LB(r) ? get(LB(r)!) : null), { total });
  lnum("lm.present", "Present days", (o) => o.presentDays);
  lnum("lm.half", "Half days", (o) => o.halfDays);
  lnum("lm.absent", "Absent days", (o) => o.absentDays);
  lnum("lm.payable", "Attendance days (payable)", (o) => o.payableDays);
  lmoney("lm.dayWage", "Day wage (month)", (o) => o.dailyWage, null);
  lmoney("lm.wages", "Wages", (o) => o.wages);
  lnum("lm.otDays", "Overtime days", (o) => o.overtimeDays);
  lnum("lm.otHours", "Overtime hours (month)", (o) => new Decimal(o.overtimeMinutes).div(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString());
  lmoney("lm.otRate", "Overtime rate per hour", (o) => o.overtimeRate, null);
  lmoney("lm.otAmount", "Overtime amount", (o) => o.overtimeAmount);
  lnum("lm.incDays", "Incentive days", (o) => o.incentiveDays);
  lmoney("lm.incAmount", "Incentive amount", (o) => o.incentiveAmount);
  lmoney("lm.total", "Total wages", (o) => o.total);

  /* Labour payroll wage slips */
  const S = (r: RowCtx) => r.slip;
  f("sl.run", "Labour payroll run no.", "text", "slip", (r) => text(S(r)?.run?.runNumber), { groupable: false });
  f("sl.status", "Payment status", "text", "slip", (r) => code(S(r)?.run?.status), { options: options(PAYROLL_STATUSES) });
  f("sl.approvedOn", "Approved on", "date", "slip", (r) => day(S(r)?.run?.approvedAt));
  f("sl.paidOn", "Payment date", "date", "slip", (r) => day(S(r)?.run?.paidAt));
  f("sl.payMode", "Paid by", "text", "slip", (r) => code(S(r)?.run?.paymentMode));
  f("sl.payRef", "Payment reference", "text", "slip", (r) => text(S(r)?.run?.paymentReference), { groupable: false });
  const snum = (key: string, label: string, get: (s: AnyDoc) => unknown) => f(key, label, "number", "slip", (r) => (S(r) ? Number(get(S(r)!) ?? 0) : null), { total: "sum" });
  const smoney = (key: string, label: string, get: (s: AnyDoc) => unknown, total: "sum" | null = "sum") => f(key, label, "money", "slip", (r) => (S(r) ? moneyOr0(get(S(r)!)) : null), { total });
  snum("sl.present", "Present days (paid)", (s) => s.presentDays);
  snum("sl.half", "Half days (paid)", (s) => s.halfDays);
  snum("sl.payable", "Payable days (paid)", (s) => s.payableDays);
  smoney("sl.dayWage", "Day wage (paid)", (s) => s.dailyWage, null);
  smoney("sl.wages", "Wages (paid)", (s) => s.wages);
  snum("sl.otHours", "Overtime hours (paid)", (s) => new Decimal(Number(s.overtimeMinutes) || 0).div(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber());
  smoney("sl.otAmount", "Overtime amount (paid)", (s) => s.overtimeAmount);
  smoney("sl.incAmount", "Incentive (paid)", (s) => s.incentiveAmount);
  smoney("sl.gross", "Gross wages", (s) => s.gross);
  smoney("sl.deduction", "Deduction", (s) => s.deduction);
  f("sl.deductionNote", "Deduction note", "text", "slip", (r) => text(S(r)?.deductionNote), { groupable: false });
  smoney("sl.net", "Net pay", (s) => s.netPay);

  /* Labour incentive records */
  const I = (r: RowCtx) => r.lInc;
  const incentive = [
    "c.code",
    "c.name",
    "w.code",
    "w.name",
    f("li.matrix", "Incentive matrix", "text", "lInc", (r, L) => name(L, "matrix", I(r)?.matrixId)),
    f("li.from", "Earned from", "date", "lInc", (r) => day(I(r)?.periodStart)),
    f("li.to", "Earned to", "date", "lInc", (r) => day(I(r)?.periodEnd)),
    f("li.payMonth", "Paid with wages of", "month", "lInc", (r) => ym(I(r)?.payYear, I(r)?.payMonth)),
    f("li.days", "Days counted", "number", "lInc", (r) => (I(r) ? Number(I(r).daysCounted ?? 0) : null), { total: "sum" }),
    f("li.incDays", "Incentive days (earned)", "number", "lInc", (r) => (I(r) ? Number(I(r).incentiveDays ?? 0) : null), { total: "sum" }),
    f("li.dayWage", "Day wage (incentive)", "money", "lInc", (r) => money(I(r)?.dayWage), { total: null }),
    f("li.amount", "Incentive amount (earned)", "money", "lInc", (r) => money(I(r)?.amount)),
    f("li.note", "Incentive note", "text", "lInc", (r) => text(I(r)?.note), { groupable: false }),
  ];

  const ATT = ["hr-contract-attendance.view", "hr-contract-attendance-monthly.view", "hr-contract-attendance-register.view"];
  const WAGES = ["hr-labour-overtime.view", "hr-labour-payroll.view"];
  const modules: ModuleSpec[] = [
    { key: "contractor", section: "Contractor Labour", label: "Contractor Master", description: "Firm, contract, licence, statutory codes, bank and wage terms.", fields: [...contractor, ...otTerms, "c.shift"], permissions: ["hr-contractors.view"] },
    { key: "worker", section: "Contractor Labour", label: "Contractor Labour Details", description: "Each worker: contractors, personal details, skill, dates and wage.", fields: worker, permissions: ["hr-contract-workers.view"] },
    { key: "attendance", section: "Contractor Labour", label: "Contractor Attendance", description: "Daily attendance, or present / half / absent days per month.", fields: ["c.name", "w.code", "w.name", "ca.date", "ca.weekday", "ca.status", "ca.notes", "period.month", "lm.present", "lm.half", "lm.absent", "lm.payable"], permissions: ATT },
    { key: "times", section: "Contractor Labour", label: "Contractor In-Time & Out-Time", description: "In and out times and the hours worked each day.", fields: ["c.name", "w.code", "w.name", "ca.date", "ca.checkIn", "ca.checkOut", "ca.workedHours"], permissions: ATT },
    { key: "out-time", section: "Contractor Labour", label: "Contractor Out-Time", description: "Out times with the hours worked.", fields: ["c.name", "w.code", "w.name", "ca.date", "ca.checkOut", "ca.workedHours"], permissions: ATT },
    { key: "shift", section: "Contractor Labour", label: "Contractor Shift", description: "The shift each worker and contractor follows.", fields: shift, permissions: ["hr-contract-workers.view", "hr-contractors.view", "hr-shift-assign-contractors.view"] },
    { key: "payment", section: "Contractor Labour", label: "Contractor Payment", description: "Labour payroll per worker per month: run, status, payment and net pay.", fields: ["c.name", "w.code", "w.name", "period.month", "sl.run", "sl.status", "sl.approvedOn", "sl.paidOn", "sl.payMode", "sl.payRef", "sl.gross", "sl.net"], permissions: ["hr-labour-payroll.view"] },
    { key: "wages", section: "Contractor Labour", label: "Contractor Wage Details", description: "Days, day wage, wages, overtime and incentive per worker per month, as wages are worked out.", fields: ["c.name", "w.code", "w.name", "period.month", "lm.payable", "lm.dayWage", "lm.wages", "lm.otAmount", "lm.incDays", "lm.incAmount", "lm.total", "sl.present", "sl.half", "sl.payable", "sl.dayWage", "sl.wages", "sl.otHours", "sl.otAmount", "sl.incAmount", "sl.gross"], permissions: WAGES },
    { key: "overtime", section: "Contractor Labour", label: "Contractor Overtime", description: "Overtime by day or by month, the rate and the amount.", fields: ["c.name", "w.code", "w.name", "ca.date", "ca.otHours", "ca.otManual", "period.month", "lm.otDays", "lm.otHours", "lm.otRate", "lm.otAmount", ...otTerms], permissions: ["hr-labour-overtime.view", ...ATT] },
    { key: "deduction", section: "Contractor Labour", label: "Contractor Deduction", description: "Deductions (advance, canteen, damage…) recovered in labour payroll.", fields: ["c.name", "w.code", "w.name", "period.month", "sl.gross", "sl.deduction", "sl.deductionNote", "sl.net"], permissions: ["hr-labour-payroll.view"] },
    { key: "incentive", section: "Contractor Labour", label: "Contractor Labour Incentive", description: "Labour incentive earned: matrix, days counted, incentive days and amount.", fields: incentive, permissions: ["hr-labour-incentive.view"] },
  ];

  return {
    category: "CONTRACTOR",
    sources: CON_SOURCES,
    fields: new Map(fields.map((x) => [x.key, x])),
    modules,
    identity,
    peopleLabel: "Workers",
    personOf: (r) => (r.worker ? String(r.worker._id) : null),
  };
}

export async function buildCategory(businessId: Types.ObjectId, category: ReportCategory): Promise<CategoryDef> {
  return category === "EMPLOYEE" ? employeeDef(businessId) : contractorDef();
}

/** Suggested filter type guard for the catalog output. */
export type { FilterRule };
