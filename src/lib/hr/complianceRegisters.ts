import Decimal from "decimal.js";
import { Employee, WORKING_STATUSES } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, toDay, todayIn } from "./calendar";
import { businessTimeZone, employeeLabels, monthLabel, type AnyDoc } from "./common";
import { monthlyRegister } from "./attendance";
import { fyEcr, slipsBetween } from "./complianceReports";
import { monthPayroll } from "./payrollRange";

/*
 * Compliance registers and returns added with the Compliance Reports section,
 * built from attendance, payslips and the ECR figures (nothing is stored):
 * the muster roll (Form D), PF Form 6A, the PF KYC and coverage reports, the
 * ESI company summary, coverage report and Form 5 return of contributions,
 * and the month-wise professional tax summary.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const fmt = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");
const lineAmount = (lines: AnyDoc[] | undefined, code: string) => (lines ?? []).filter((l) => l.code === code).reduce((t, l) => t.plus(d(l.amount)), ZERO);
const sumKeys = (rows: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.filter((r) => !r._bold).reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2)]));
const GENDER: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };
const fyLabel = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
/** ESI applies to employees whose monthly gross is up to this. */
export const ESI_WAGE_LIMIT = 21000;

/** The wage months of a calendar or financial year, oldest first, with their dates and label. */
export function yearMonths(year: number, financial: boolean) {
  const months = Array.from({ length: 12 }, (_, i) => (financial ? (i < 9 ? { year, month: i + 4 } : { year: year + 1, month: i - 8 }) : { year, month: i + 1 }));
  return {
    months,
    start: new Date(Date.UTC(months[0].year, months[0].month - 1, 1)),
    end: new Date(Date.UTC(months[11].year, months[11].month, 0)),
    label: financial ? fyLabel(year) : String(year),
  };
}

/** Payslips of a calendar or financial year, grouped by "year-month". */
async function slipsByMonth(ctx: AuthContext, year: number, financial: boolean) {
  const p = yearMonths(year, financial);
  const slips = await slipsBetween(ctx.businessId, p.start, p.end);
  const by = new Map<string, AnyDoc[]>();
  for (const s of slips) {
    const k = `${s.year}-${s.month}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(s);
  }
  return { ...p, slips, by };
}

/* ------------------------------------------------------------------ */
/* Muster roll (Form D)                                                */
/* ------------------------------------------------------------------ */

export async function musterRoll(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const reg = await monthlyRegister(ctx, year, month);
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: reg.rows.map((r) => r.employeeId) } }, { fatherOrSpouseName: 1, gender: 1 }).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const labels = await employeeLabels(ctx.businessId, reg.rows.map((r) => r.employeeId));
  const rows = reg.rows.map((r, i) => {
    const e = empBy.get(r.employeeId);
    const s = r.summary;
    const days = Object.fromEntries(reg.days.map((day, k) => [`d${day.day}`, r.codes[k] === "" ? "x" : r.codes[k]]));
    return {
      sl: i + 1,
      employeeCode: r.employeeCode,
      name: r.name,
      father: e?.fatherOrSpouseName ?? "",
      gender: GENDER[String(e?.gender)] ?? "",
      designation: [labels.get(r.employeeId)?.designation, r.department].filter(Boolean).join(" / "),
      ...days,
      present: new Decimal(s.present).plus(s.onDuty).plus(s.unmarked).plus(new Decimal(s.halfDays).dividedBy(2)).toNumber(),
      leave: new Decimal(s.paidLeave).plus(s.unpaidLeave).toNumber(),
      absent: s.absent,
      weeklyOffs: s.weeklyOffs,
      holidays: s.holidays,
      payable: r.payableDays,
    };
  });
  return {
    title: `Form D Muster Roll ${monthLabel(month, year)}`,
    filterNote:
      "Every employee on the rolls in the month, day by day, from attendance. P present, A absent, HD half day (HD1 / HD2: first / second half worked), L paid leave, LOP leave without pay, OD on duty, WO weekly off, H holiday, - working day not marked (paid as present, as in payroll), x not on the rolls.",
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "father", label: "Father's / husband's name" },
      { key: "gender", label: "Gender" },
      { key: "designation", label: "Designation / department" },
      ...reg.days.map((day) => ({ key: `d${day.day}`, label: String(day.day) })),
      { key: "present", label: "Days worked", type: "number" },
      { key: "leave", label: "Leave", type: "number" },
      { key: "absent", label: "Absent", type: "number" },
      { key: "weeklyOffs", label: "Weekly off", type: "number" },
      { key: "holidays", label: "Holidays", type: "number" },
      { key: "payable", label: "Days paid", type: "number" },
    ],
    rows,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "Days paid", value: rows.reduce((t, r) => t.plus(r.payable), ZERO).toString(), of: "sum:payable" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* PF Form 6A: annual contribution statement                           */
/* ------------------------------------------------------------------ */

export async function pfForm6a(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const months = await fyEcr(ctx, fy);
  type Acc = { code: string; name: string; uan: string; wages: Decimal; epfWages: Decimal; ee: Decimal; eps: Decimal; er: Decimal; ncp: number; months: number };
  const acc = new Map<string, Acc>();
  for (const m of months) {
    for (const r of m.ecr.rows) {
      const a = acc.get(r.employeeId) ?? acc.set(r.employeeId, { code: r.employeeCode, name: r.name, uan: r.uan, wages: ZERO, epfWages: ZERO, ee: ZERO, eps: ZERO, er: ZERO, ncp: 0, months: 0 }).get(r.employeeId)!;
      a.wages = a.wages.plus(d(r.grossWages));
      a.epfWages = a.epfWages.plus(d(r.epfWages));
      a.ee = a.ee.plus(d(r.eeShare));
      a.eps = a.eps.plus(d(r.epsShare));
      a.er = a.er.plus(d(r.erShare));
      a.ncp += r.ncpDays;
      a.months += 1;
      if (r.uan) a.uan = r.uan;
    }
  }
  const rows = [...acc.values()]
    .sort((x, y) => x.code.localeCompare(y.code))
    .map((a, i) => ({
      sl: i + 1,
      uan: a.uan,
      employeeCode: a.code,
      name: a.name,
      wages: money(a.epfWages),
      ee: money(a.ee),
      er: money(a.er),
      eps: money(a.eps),
      total: money(a.ee.plus(a.er).plus(a.eps)),
      refund: "0.00",
      rate: a.epfWages.gt(0) ? a.ee.times(100).dividedBy(a.epfWages).toDecimalPlaces(2).toFixed(2) : "",
      ncp: a.ncp,
      months: a.months,
      remarks: a.uan ? "" : "UAN missing",
    }));
  const totals = sumKeys(rows, ["wages", "ee", "er", "eps", "total", "refund"]);
  return {
    title: `PF Form 6A Annual Contribution Statement ${fyLabel(fy)}`,
    filterNote: `Each member's EPF wages and contributions for ${fyLabel(fy)} (March paid in April to February paid in March, as on the ECRs), totalled from the month-by-month ECR figures. "Employer EPF" is the difference (A/c 1 share), "EPS" the pension share (A/c 10).`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "uan", label: "UAN / account no." },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name of member" },
      { key: "wages", label: "Wages, retaining allowance & DA", type: "money" },
      { key: "ee", label: "Worker's share EPF", type: "money" },
      { key: "er", label: "Employer's share EPF (difference)", type: "money" },
      { key: "eps", label: "Employer's share pension fund", type: "money" },
      { key: "total", label: "Total contribution", type: "money" },
      { key: "refund", label: "Refund of advances", type: "money" },
      { key: "rate", label: "Rate of contribution (%)" },
      { key: "ncp", label: "NCP days", type: "number" },
      { key: "months", label: "Months", type: "number" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals,
    summary: [
      { label: "Members", value: String(rows.length), of: "count" },
      { label: "Total contribution", value: totals.total, of: "sum:total" },
    ],
    issues: months.length === 0 ? [{ level: "warning", message: `No payroll in ${fyLabel(fy)}.` }] : [],
  };
}

/* ------------------------------------------------------------------ */
/* PF number & KYC report                                              */
/* ------------------------------------------------------------------ */

export async function pfKyc(ctx: AuthContext): Promise<HrReportPayload> {
  const today = todayIn(await businessTimeZone(ctx.businessId));
  const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, dateOfJoining: { $lte: today } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const mask = (v: unknown) => {
    const s = String(v ?? "").replace(/\s/g, "");
    return s.length > 4 ? `XXXX XXXX ${s.slice(-4)}` : s;
  };
  const rows = emps.map((e, i) => {
    const aadhaar = /^\d{12}$/.test(String(e.aadhaarNumber ?? "").replace(/\s/g, ""));
    const pan = /^[A-Z]{5}\d{4}[A-Z]$/.test(String(e.panNumber ?? ""));
    const bank = Boolean(e.bankAccountNumber && e.ifscCode);
    const missing = [e.pfApplicable !== false && !e.uanNumber ? "UAN" : "", aadhaar ? "" : "Aadhaar", pan ? "" : "PAN", bank ? "" : "Bank"].filter(Boolean);
    return {
      sl: i + 1,
      employeeCode: e.employeeCode,
      name: e.name,
      department: labels.get(String(e._id))?.department ?? "",
      dateOfBirth: fmt(e.dateOfBirth),
      gender: GENDER[String(e.gender)] ?? "",
      father: e.fatherOrSpouseName ?? "",
      dateOfJoining: fmt(e.dateOfJoining),
      pfApplicable: e.pfApplicable === false ? "No" : "Yes",
      uan: e.uanNumber ?? "",
      pfNumber: e.pfNumber ?? "",
      aadhaar: mask(e.aadhaarNumber),
      aadhaarStatus: aadhaar ? "Aadhaar" : "Non-Aadhaar",
      pan: e.panNumber ?? "",
      bank: bank ? `${e.bankAccountNumber} / ${e.ifscCode}` : "",
      kyc: missing.length ? `Missing ${missing.join(", ")}` : "Complete",
    };
  });
  return {
    title: "PF Number & KYC Report",
    filterNote: "Everyone on the rolls today with their PF account, UAN and the KYC the EPFO portal seeds against the UAN (Aadhaar, PAN, bank account with IFSC). Aadhaar numbers are masked. Filter by Aadhaar / Non-Aadhaar or KYC status.",
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name (as per Aadhaar)" },
      { key: "department", label: "Department" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "gender", label: "Gender" },
      { key: "father", label: "Father's / husband's name" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "pfApplicable", label: "PF applicable" },
      { key: "uan", label: "UAN" },
      { key: "pfNumber", label: "PF no." },
      { key: "aadhaar", label: "Aadhaar" },
      { key: "aadhaarStatus", label: "Aadhaar / Non-Aadhaar" },
      { key: "pan", label: "PAN" },
      { key: "bank", label: "Bank account / IFSC" },
      { key: "kyc", label: "KYC status" },
    ],
    rows,
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "With UAN", value: String(rows.filter((r) => r.uan).length), of: "count:uan" },
      { label: "Non-Aadhaar", value: String(rows.filter((r) => r.aadhaarStatus === "Non-Aadhaar").length), of: "count:aadhaarStatus=Non-Aadhaar" },
      { label: "KYC complete", value: String(rows.filter((r) => r.kyc === "Complete").length), of: "count:kyc=Complete" },
    ],
    filters: [
      { key: "aadhaarStatus", label: "Aadhaar", values: ["Aadhaar", "Non-Aadhaar"] },
      { key: "pfApplicable", label: "PF applicable", values: ["Yes", "No"] },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* PF and ESI covered / exempted                                       */
/* ------------------------------------------------------------------ */

async function monthWithEmployees(ctx: AuthContext, year: number, month: number) {
  const { slips, run } = await monthPayroll(ctx.businessId, year, month);
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: slips.map((s) => s.employeeId) } }, { pfApplicable: 1, esiApplicable: 1, uanNumber: 1, esiNumber: 1, dateOfBirth: 1 }).lean<AnyDoc[]>();
  return { slips, run, empBy: new Map(emps.map((e) => [String(e._id), e])) };
}

const coverageSummary = (rows: { status: string }[], what: string) => [
  { label: "Employees paid", value: String(rows.length), of: "count" },
  { label: `${what} covered`, value: String(rows.filter((r) => r.status === "Covered").length), of: "count:status=Covered" },
  { label: "Exempted / excluded", value: String(rows.filter((r) => r.status !== "Covered").length) },
];

export async function pfCoverage(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips, run, empBy } = await monthWithEmployees(ctx, year, month);
  const rows = slips.map((s, i) => {
    const e = empBy.get(String(s.employeeId));
    const pf = lineAmount(s.deductions, "PF");
    const status = pf.gt(0) ? "Covered" : "Exempted";
    const uan = s.employee?.uanNumber || e?.uanNumber || "";
    const reason = pf.gt(0) ? (uan ? "" : "UAN to be generated (new member)") : e?.pfApplicable === false ? "PF not applicable on the employee (excluded employee)" : d(s.pfWages).eq(0) ? "No PF wages in the month" : "No PF deducted";
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      department: s.employee?.department ?? "",
      uan,
      gross: money(d(s.grossEarnings)),
      pfWages: money(d(s.pfWages)),
      pf: money(pf),
      employerPf: money(lineAmount(s.employerContributions, "PF_ER")),
      status,
      reason,
    };
  });
  return {
    title: `PF Covered / Exempted Summary ${monthLabel(month, year)}`,
    filterNote: `Everyone in the ${monthLabel(month, year)} payroll (${run.runNumber || "no run"}${run.status ? `, ${run.status.toLowerCase()}` : ""}): covered when PF was deducted, else the reason. Excluded employees are those whose PF is not applicable (e.g. joined above the wage ceiling and not a member before).`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "uan", label: "UAN" },
      { key: "gross", label: "Gross", type: "money" },
      { key: "pfWages", label: "PF wages", type: "money" },
      { key: "pf", label: "Employee PF", type: "money" },
      { key: "employerPf", label: "Employer PF", type: "money" },
      { key: "status", label: "Covered / exempted" },
      { key: "reason", label: "Reason" },
    ],
    rows,
    totals: sumKeys(rows, ["gross", "pfWages", "pf", "employerPf"]),
    summary: coverageSummary(rows, "PF"),
    filters: [{ key: "status", label: "Coverage", values: ["Covered", "Exempted"] }],
  };
}

export async function esiCoverage(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { slips, run, empBy } = await monthWithEmployees(ctx, year, month);
  const rows = slips.map((s, i) => {
    const e = empBy.get(String(s.employeeId));
    const esi = lineAmount(s.deductions, "ESI");
    const employer = lineAmount(s.employerContributions, "ESI_ER");
    const covered = esi.gt(0) || employer.gt(0);
    const reason = covered ? "" : e?.esiApplicable === false ? "ESI not applicable on the employee" : d(s.grossEarnings).gt(ESI_WAGE_LIMIT) ? `Gross above Rs. ${ESI_WAGE_LIMIT.toLocaleString("en-IN")}` : "No ESI wages in the month";
    return {
      sl: i + 1,
      employeeCode: s.employee?.code ?? "",
      name: s.employee?.name ?? "",
      department: s.employee?.department ?? "",
      ipNumber: s.employee?.esiNumber || e?.esiNumber || "",
      days: s.payableDays ?? 0,
      gross: money(d(s.grossEarnings)),
      esiWages: money(d(s.esiWages)),
      esi: money(esi),
      employerEsi: money(employer),
      status: covered ? "Covered" : "Exempted",
      reason: covered && !(s.employee?.esiNumber || e?.esiNumber) ? "IP number missing" : reason,
    };
  });
  return {
    title: `ESI Number & Covered / Exempted Report ${monthLabel(month, year)}`,
    filterNote: `Everyone in the ${monthLabel(month, year)} payroll (${run.runNumber || "no run"}): covered when ESI was contributed, with the IP number, else the reason. An employee covered at the start of a contribution period (April–September, October–March) stays covered for the whole period even if their wages go above Rs. ${ESI_WAGE_LIMIT.toLocaleString("en-IN")}.`,
    columns: [
      { key: "sl", label: "Sl.", type: "number" },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      { key: "ipNumber", label: "ESI IP no." },
      { key: "days", label: "Days paid", type: "number" },
      { key: "gross", label: "Gross", type: "money" },
      { key: "esiWages", label: "ESI wages", type: "money" },
      { key: "esi", label: "Employee ESI", type: "money" },
      { key: "employerEsi", label: "Employer ESI", type: "money" },
      { key: "status", label: "Covered / exempted" },
      { key: "reason", label: "Reason / remarks" },
    ],
    rows,
    totals: sumKeys(rows, ["gross", "esiWages", "esi", "employerEsi"]),
    summary: coverageSummary(rows, "ESI"),
    filters: [{ key: "status", label: "Coverage", values: ["Covered", "Exempted"] }],
  };
}

/* ------------------------------------------------------------------ */
/* ESI: company summary and Form 5                                     */
/* ------------------------------------------------------------------ */

export async function esiCompanySummary(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = await slipsByMonth(ctx, year, financial);
  const rows = p.months.map((m) => {
    const slips = (p.by.get(`${m.year}-${m.month}`) ?? []).filter((s) => lineAmount(s.deductions, "ESI").gt(0) || lineAmount(s.employerContributions, "ESI_ER").gt(0));
    const ee = slips.reduce((t, s) => t.plus(lineAmount(s.deductions, "ESI")), ZERO);
    const er = slips.reduce((t, s) => t.plus(lineAmount(s.employerContributions, "ESI_ER")), ZERO);
    return {
      month: monthLabel(m.month, m.year),
      employees: slips.length,
      days: slips.reduce((t, s) => t + (s.payableDays ?? 0), 0),
      wages: money(slips.reduce((t, s) => t.plus(d(s.esiWages)), ZERO)),
      ee: money(ee),
      er: money(er),
      total: money(ee.plus(er)),
    };
  });
  const totals = sumKeys(rows, ["wages", "ee", "er", "total"]);
  return {
    title: `Company ESI Summary ${p.label}`,
    filterNote: "Month by month: insured persons contributed for, days paid, ESI wages, employee (0.75%) and employer (3.25%) shares, and the challan total to pay by the 15th of the next month.",
    columns: [
      { key: "month", label: "Contribution month" },
      { key: "employees", label: "Insured persons", type: "number" },
      { key: "days", label: "Days paid", type: "number" },
      { key: "wages", label: "ESI wages", type: "money" },
      { key: "ee", label: "Employee share", type: "money" },
      { key: "er", label: "Employer share", type: "money" },
      { key: "total", label: "Challan total", type: "money" },
    ],
    rows,
    totals: { month: "Total", ...totals },
    summary: [{ label: "Challan total", value: totals.total, of: "sum:total" }],
  };
}

export async function esiForm5(ctx: AuthContext, fy: number): Promise<HrReportPayload> {
  const p = await slipsByMonth(ctx, fy, true);
  const periods = [
    { label: `April ${fy} to September ${fy}`, months: p.months.slice(0, 6) },
    { label: `October ${fy} to March ${fy + 1}`, months: p.months.slice(6) },
  ];
  const ids = [...new Set(p.slips.map((s) => String(s.employeeId)))];
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: ids } }, { esiNumber: 1, dateOfExit: 1, employmentStatus: 1 }).lean<AnyDoc[]>();
  const empBy = new Map(emps.map((e) => [String(e._id), e]));
  const rows: Record<string, unknown>[] = [];
  let eeAll = ZERO;
  let erAll = ZERO;
  for (const period of periods) {
    const keys = new Set(period.months.map((m) => `${m.year}-${m.month}`));
    const lastMonth = period.months[period.months.length - 1];
    const acc = new Map<string, { code: string; name: string; ip: string; days: number; wages: Decimal; ee: Decimal; er: Decimal; lastMonth: number }>();
    for (const s of p.slips) {
      if (!keys.has(`${s.year}-${s.month}`)) continue;
      const ee = lineAmount(s.deductions, "ESI");
      const er = lineAmount(s.employerContributions, "ESI_ER");
      if (ee.eq(0) && er.eq(0)) continue;
      const id = String(s.employeeId);
      const a = acc.get(id) ?? acc.set(id, { code: s.employee?.code ?? "", name: s.employee?.name ?? "", ip: s.employee?.esiNumber || empBy.get(id)?.esiNumber || "", days: 0, wages: ZERO, ee: ZERO, er: ZERO, lastMonth: 0 }).get(id)!;
      a.days += s.payableDays ?? 0;
      a.wages = a.wages.plus(d(s.esiWages));
      a.ee = a.ee.plus(ee);
      a.er = a.er.plus(er);
      a.lastMonth = Math.max(a.lastMonth, s.year * 12 + s.month);
    }
    const list = [...acc.entries()].sort((x, y) => x[1].code.localeCompare(y[1].code));
    let ee = ZERO;
    let er = ZERO;
    let wages = ZERO;
    list.forEach(([id, a], i) => {
      const e = empBy.get(id);
      const left = e?.dateOfExit && toDay(e.dateOfExit) <= new Date(Date.UTC(lastMonth.year, lastMonth.month, 0));
      ee = ee.plus(a.ee);
      er = er.plus(a.er);
      wages = wages.plus(a.wages);
      rows.push({
        period: period.label,
        sl: i + 1,
        ipNumber: a.ip,
        employeeCode: a.code,
        name: a.name,
        days: a.days,
        wages: money(a.wages),
        ee: money(a.ee),
        dailyWages: a.days > 0 ? money(a.wages.dividedBy(a.days)) : "0.00",
        continuing: left ? "No" : "Yes",
        remarks: [a.ip ? "" : "IP number missing", left ? `Left on ${fmt(e?.dateOfExit).split("-").reverse().join("-")}` : ""].filter(Boolean).join("; "),
      });
    });
    rows.push({ period: period.label, name: `Total ${period.label} (employer share ${money(er)})`, wages: money(wages), ee: money(ee), _bold: true });
    eeAll = eeAll.plus(ee);
    erAll = erAll.plus(er);
  }
  return {
    title: `ESI Form 5 Return of Contributions ${fyLabel(fy)}`,
    filterNote: "Return of contributions for each contribution period of the year (April–September and October–March): per insured person, days paid, wages, the employee's contribution and the average daily wages, from the payslips. The employer's share is in each period's total line.",
    columns: [
      { key: "period", label: "Contribution period" },
      { key: "sl", label: "Sl.", type: "number" },
      { key: "ipNumber", label: "Insurance no." },
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name of insured person" },
      { key: "days", label: "No. of days wages paid", type: "number" },
      { key: "wages", label: "Total amount of wages paid", type: "money" },
      { key: "ee", label: "Employee's contribution deducted", type: "money" },
      { key: "dailyWages", label: "Average daily wages", type: "money" },
      { key: "continuing", label: "Whether still continues working" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    summary: [
      { label: "Employee share", value: money(eeAll) },
      { label: "Employer share", value: money(erAll) },
      { label: "Total", value: money(eeAll.plus(erAll)) },
    ],
    filters: [{ key: "period", label: "Contribution period", values: periods.map((x) => x.label) }],
  };
}

/* ------------------------------------------------------------------ */
/* Professional tax: month-wise summary                                */
/* ------------------------------------------------------------------ */

export async function ptSummary(ctx: AuthContext, year: number, financial: boolean): Promise<HrReportPayload> {
  const p = await slipsByMonth(ctx, year, financial);
  const rows = p.months.map((m) => {
    const slips = p.by.get(`${m.year}-${m.month}`) ?? [];
    const taxed = slips.filter((s) => lineAmount(s.deductions, "PT").gt(0));
    return {
      month: monthLabel(m.month, m.year),
      employees: slips.length,
      taxed: taxed.length,
      exempt: slips.length - taxed.length,
      gross: money(taxed.reduce((t, s) => t.plus(d(s.grossEarnings)), ZERO)),
      pt: money(taxed.reduce((t, s) => t.plus(lineAmount(s.deductions, "PT")), ZERO)),
    };
  });
  const totals = sumKeys(rows, ["gross", "pt"]);
  return {
    title: `Professional Tax Summary ${p.label}`,
    filterNote: "Month by month: employees paid, how many had professional tax deducted, their gross and the tax to pay with the state's monthly return. The PT return (Form 5) gives a month by slab.",
    columns: [
      { key: "month", label: "Month" },
      { key: "employees", label: "Employees paid", type: "number" },
      { key: "taxed", label: "PT deducted from", type: "number" },
      { key: "exempt", label: "No PT", type: "number" },
      { key: "gross", label: "Gross of those taxed", type: "money" },
      { key: "pt", label: "Professional tax", type: "money" },
    ],
    rows,
    totals: { month: "Total", ...totals },
    summary: [{ label: "Professional tax", value: totals.pt, of: "sum:pt" }],
  };
}
