import { Types } from "mongoose";
import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { Attendance, Employee, HrGrade, LeaveApplication, LeaveType, PayrollRun, Payslip, WORKING_STATUSES } from "@/models/hr";
import { Contractor, ContractAttendance, ContractWorker, LabourPayrollRun, LabourWageSlip } from "@/models/contractLabour";
import type { AuthContext } from "@/lib/auth/context";
import type { HrReportPayload } from "./reportCatalog";
import { dayKey, loadCalendar, monthRange, shiftFor, toDay, todayIn } from "./calendar";
import { overtimeReport } from "./contractLabour";
import { salaryForMonth, type MonthStructure } from "./history";
import { yearAttendance } from "./incentive";
import { balancesFor, type LeaveBalance } from "./leave";
import { monthLabel } from "./payroll";
import { businessTimeZone, employeeLabels, type AnyDoc } from "./common";
import { structureGross } from "./salaryStructureMath";

/*
 * Factory registers kept under the state Factories Rules, numbered as in the
 * Delhi and Punjab / Haryana rules: Form 10 (overtime muster roll), Form 12
 * (register of adult workers), Form 15 (register of leave with wages) and
 * Form 16 (leave book). Other states use other numbers for the same
 * registers; the help on each report says so.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const fmt = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");
const hours = (minutes: number) => new Decimal(minutes).dividedBy(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString();
/** "2026-10-04" → "04/10". */
const dayMonth = (v: Date) => `${dayKey(toDay(v)).slice(8)}/${dayKey(toDay(v)).slice(5, 7)}`;

/** Days a monthly wage is divided by for a day's wage (26 working days). */
export const WAGE_DAYS = 26;
/** Overtime is paid at twice the ordinary rate (Factories Act s. 59). */
export const OVERTIME_MULTIPLE = 2;
/** One day of leave with wages for every 20 days worked, after 240 days in the year (Factories Act s. 79). */
export const LEAVE_PER_DAYS = 20;
export const LEAVE_MINIMUM_DAYS = 240;

const grossOf = (s: MonthStructure | undefined) => (s ? structureGross(s) : ZERO);

/** Whole years of age on a day; null without a date of birth. */
export function ageOn(dateOfBirth: Date | null | undefined, on: Date): number | null {
  if (!dateOfBirth) return null;
  const b = toDay(dateOfBirth);
  const before = on.getUTCMonth() < b.getUTCMonth() || (on.getUTCMonth() === b.getUTCMonth() && on.getUTCDate() < b.getUTCDate());
  return on.getUTCFullYear() - b.getUTCFullYear() - (before ? 1 : 0);
}

/**
 * Leave with wages the Factories Act gives for a year: a day per 20 days
 * worked (half or more of a day counts as one), once the days counted reach
 * 240, or two-thirds of the days left in the year for someone who joined
 * during it.
 */
export function statutoryLeave(input: { daysWorked: number; daysCounted: number; daysFromJoining: number; joinedDuringYear: boolean }): { qualifies: boolean; days: number } {
  const needed = input.joinedDuringYear ? Math.ceil((input.daysFromJoining * 2) / 3) : LEAVE_MINIMUM_DAYS;
  const qualifies = input.daysCounted >= needed;
  return { qualifies, days: qualifies ? new Decimal(input.daysWorked).dividedBy(LEAVE_PER_DAYS).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0 };
}

/* ------------------------------------------------------------------ */
/* Form 10: overtime muster roll                                       */
/* ------------------------------------------------------------------ */

export async function form10(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { start, end } = monthRange(year, month);
  const [empOt, labourOt, labour, runs] = await Promise.all([
    Attendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, overtimeMinutes: { $gt: 0 } }, { employeeId: 1, date: 1, overtimeMinutes: 1 }).sort({ date: 1 }).lean<AnyDoc[]>(),
    ContractAttendance.find({ businessId: ctx.businessId, date: { $gte: start, $lte: end }, overtimeMinutes: { $gt: 0 } }, { workerId: 1, contractorId: 1, date: 1, overtimeMinutes: 1 }).sort({ date: 1 }).lean<AnyDoc[]>(),
    overtimeReport(ctx, year, month),
    PayrollRun.find({ businessId: ctx.businessId, year, month, status: { $ne: "CANCELLED" } }, { status: 1, paidAt: 1 }).lean<AnyDoc[]>(),
  ]);

  const group = (rows: AnyDoc[], key: (r: AnyDoc) => string) => {
    const by = new Map<string, { minutes: number; dates: string[] }>();
    for (const r of rows) {
      const g = by.get(key(r)) ?? by.set(key(r), { minutes: 0, dates: [] }).get(key(r))!;
      g.minutes += r.overtimeMinutes;
      g.dates.push(`${dayMonth(r.date)} (${hours(r.overtimeMinutes)}h)`);
    }
    return by;
  };

  const byEmp = group(empOt, (r) => String(r.employeeId));
  const emps = await Employee.find({ businessId: ctx.businessId, _id: { $in: [...byEmp.keys()] } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>();
  const [labels, salaries, cal, slips] = await Promise.all([
    employeeLabels(ctx.businessId, emps.map((e) => e._id)),
    salaryForMonth(ctx.businessId, emps, start, end),
    loadCalendar(ctx.businessId, start, end),
    // Every run of the month: payroll may be paid department by department.
    runs.length ? Payslip.find({ businessId: ctx.businessId, payrollRunId: { $in: runs.map((r) => r._id) }, employeeId: { $in: emps.map((e) => e._id) } }, { employeeId: 1, earnings: 1, payrollRunId: 1 }).lean<AnyDoc[]>() : Promise.resolve([] as AnyDoc[]),
  ]);
  const slipBy = new Map(slips.map((s) => [String(s.employeeId), s]));
  const FIXED = new Set(["BASIC", "HRA", "CONV", "SPECIAL", "OTHER"]);
  // The paid date of the run each payslip is in.
  const runBy = new Map(runs.map((r) => [String(r._id), r]));
  const paidOnFor = (slip: AnyDoc | undefined) => {
    const r = slip ? runBy.get(String(slip.payrollRunId)) : undefined;
    return r?.status === "PAID" ? fmt(r.paidAt) : "";
  };

  const rows: Record<string, unknown>[] = [];
  for (const e of emps) {
    const id = String(e._id);
    const g = byEmp.get(id)!;
    const shiftHours = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id).fullDayHours || 8;
    const normal = grossOf(salaries.get(id)).dividedBy(WAGE_DAYS).dividedBy(shiftHours);
    const rate = normal.times(OVERTIME_MULTIPLE).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const ot = rate.times(g.minutes).dividedBy(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const slip = slipBy.get(id);
    const earned: Decimal | null = slip ? (slip.earnings ?? []).filter((l: AnyDoc) => FIXED.has(l.code)).reduce((t: Decimal, l: AnyDoc) => t.plus(d(l.amount)), ZERO) : null;
    const otPaid = slip ? (slip.earnings ?? []).filter((l: AnyDoc) => l.code === "OT").reduce((t: Decimal, l: AnyDoc) => t.plus(d(l.amount)), ZERO) : ZERO;
    rows.push({
      code: e.employeeCode,
      name: e.name,
      engaged: "Direct",
      department: labels.get(id)?.department ?? "",
      dates: g.dates.join(", "),
      occasions: g.dates.length,
      totalHours: hours(g.minutes),
      normalHours: shiftHours,
      normalRate: normal.toFixed(2),
      overtimeRate: rate.toFixed(2),
      normalEarnings: earned ? earned.toFixed(2) : "",
      overtimeEarnings: ot.toFixed(2),
      concession: "",
      total: (earned ?? ZERO).plus(ot).toFixed(2),
      paidInPayroll: otPaid.gt(0) ? otPaid.toFixed(2) : "",
      paidOn: otPaid.gt(0) ? paidOnFor(slip) : "",
    });
  }

  const labourRuns = await LabourPayrollRun.find({ businessId: ctx.businessId, year, month, status: { $in: ["APPROVED", "PAID"] } }, { contractorId: 1, status: 1, paidAt: 1 }).lean<AnyDoc[]>();
  const labourSlips = await LabourWageSlip.find({ businessId: ctx.businessId, runId: { $in: labourRuns.map((r) => r._id) } }, { runId: 1, workerId: 1, overtimeAmount: 1 }).lean<AnyDoc[]>();
  const labourPaid = (workerId: string, contractorId: string) => {
    const on = labourRuns.find((r) => String(r.contractorId) === contractorId);
    const slip = on && labourSlips.find((s) => String(s.runId) === String(on._id) && String(s.workerId) === workerId);
    const amount = d(slip?.overtimeAmount);
    return amount.gt(0) ? { paidInPayroll: amount.toFixed(2), paidOn: on!.status === "PAID" ? fmt(on!.paidAt) : "" } : { paidInPayroll: "", paidOn: "" };
  };
  const byWorker = group(labourOt, (r) => `${r.workerId}:${r.contractorId}`);
  for (const r of labour.rows) {
    const g = byWorker.get(`${r.workerId}:${r.contractorId}`);
    if (!g) continue;
    rows.push({
      code: r.workerCode,
      name: r.name,
      engaged: r.contractor,
      department: "Contract labour",
      dates: g.dates.join(", "),
      occasions: g.dates.length,
      totalHours: r.overtimeHours,
      normalHours: r.fullDayHours,
      normalRate: d(r.dailyWage).dividedBy(r.fullDayHours || 8).toFixed(2),
      overtimeRate: r.overtimeRate,
      normalEarnings: r.wages,
      overtimeEarnings: r.overtimeAmount,
      concession: "",
      total: d(r.wages).plus(r.overtimeAmount).toFixed(2),
      ...labourPaid(r.workerId, r.contractorId),
    });
  }
  const sum = (k: string) => rows.reduce((t, r) => t.plus(d(r[k])), ZERO).toFixed(2);

  return {
    title: `Form 10 Overtime Muster Roll ${monthLabel(month, year)}`,
    filterNote:
      `Overtime hours are the ones on attendance. For employees the rate is worked out as monthly gross ÷ ${WAGE_DAYS} ÷ shift hours × ${OVERTIME_MULTIPLE}; payroll pays overtime only when it is entered in Variable Pay (component OT), shown under “Paid in payroll”. ` +
      "Contract workers use their contractor's overtime terms. Cash equivalent of concessional grain and contract workers' payment dates are filled in by hand.",
    columns: [
      { key: "sr", label: "Sr. no.", type: "number" },
      { key: "code", label: "No. in register" },
      { key: "name", label: "Name" },
      { key: "engaged", label: "Engaged through" },
      { key: "department", label: "Department" },
      { key: "dates", label: "Dates and extent of overtime" },
      { key: "occasions", label: "Occasions", type: "number" },
      { key: "totalHours", label: "Total overtime (hours)", type: "number" },
      { key: "normalHours", label: "Normal hours a day", type: "number" },
      { key: "normalRate", label: "Normal rate / hour", type: "money" },
      { key: "overtimeRate", label: "Overtime rate / hour", type: "money" },
      { key: "normalEarnings", label: "Normal earnings", type: "money" },
      { key: "overtimeEarnings", label: "Overtime earnings", type: "money" },
      { key: "concession", label: "Cash equivalent of concessional grain", type: "money" },
      { key: "total", label: "Total earnings", type: "money" },
      { key: "paidInPayroll", label: "Paid in payroll", type: "money" },
      { key: "paidOn", label: "Overtime paid on", type: "date" },
    ],
    rows: rows.map((r, i) => ({ sr: i + 1, ...r })),
    totals: { totalHours: sum("totalHours"), normalEarnings: sum("normalEarnings"), overtimeEarnings: sum("overtimeEarnings"), total: sum("total"), paidInPayroll: sum("paidInPayroll") },
    summary: [
      { label: "Workers with overtime", value: String(rows.length), of: "count" },
      { label: "Overtime earnings", value: sum("overtimeEarnings"), of: "sum:overtimeEarnings" },
      { label: "Paid in payroll", value: sum("paidInPayroll"), of: "sum:paidInPayroll" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Form 12: register of adult workers                                  */
/* ------------------------------------------------------------------ */

export async function form12(ctx: AuthContext): Promise<HrReportPayload> {
  const today = todayIn(await businessTimeZone(ctx.businessId));
  const [emps, workers, contractors, cal, grades] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES }, dateOfJoining: { $lte: today } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>(),
    ContractWorker.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE", $or: [{ dateOfExit: null }, { dateOfExit: { $gte: today } }] }).sort({ workerCode: 1 }).lean<AnyDoc[]>(),
    Contractor.find({ businessId: ctx.businessId }, { name: 1, shiftId: 1 }).lean<AnyDoc[]>(),
    loadCalendar(ctx.businessId, today, today),
    HrGrade.find({ businessId: ctx.businessId }, { name: 1 }).lean<AnyDoc[]>(),
  ]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  const contractorBy = new Map(contractors.map((c) => [String(c._id), c]));
  const gradeName = new Map(grades.map((g) => [String(g._id), g.name as string]));
  const weekday = (w: string) => w.charAt(0) + w.slice(1, 3).toLowerCase();

  const row = (w: AnyDoc, x: { code: string; address: string; work: string; skill: string; engaged: string; shiftId: unknown; statutory: string }) => {
    const age = ageOn(w.dateOfBirth, today);
    const shift = shiftFor(cal, x.shiftId);
    const exit = w.dateOfExit ? `Leaving on ${fmt(w.dateOfExit).split("-").reverse().join("-")}${w.exitReason ? ` (${w.exitReason})` : ""}` : "";
    const remarks = [
      x.engaged === "Direct" ? "" : `Through ${x.engaged || "contractor"}`,
      exit,
      age === null ? "Date of birth missing" : age < 18 ? "Under 18: needs a certificate of fitness" : "",
      w.fatherOrSpouseName ? "" : "Father's / husband's name missing",
    ].filter(Boolean);
    return {
      code: x.code,
      name: w.name,
      father: w.fatherOrSpouseName ?? "",
      address: x.address,
      dateOfBirth: fmt(w.dateOfBirth),
      age: age ?? "",
      gender: w.gender ? String(w.gender).charAt(0) + String(w.gender).slice(1).toLowerCase() : "",
      dateOfJoining: fmt(w.dateOfJoining),
      work: x.work,
      skill: x.skill,
      engaged: x.engaged,
      relay: `${shift.name} (${shift.startTime}–${shift.endTime})`,
      weeklyRest: (shift.weeklyOffs ?? []).map(weekday).join(", ") || "-",
      statutory: x.statutory,
      card: x.code,
      remarks: remarks.join("; "),
    };
  };
  const ids = (e: AnyDoc) => [e.pfNumber ? `PF ${e.pfNumber}` : "", e.uanNumber ? `UAN ${e.uanNumber}` : "", e.esiNumber ? `ESIC ${e.esiNumber}` : ""].filter(Boolean).join(" / ") || "-";
  const rows = [
    ...emps.map((e) =>
      row(e, {
        code: e.employeeCode,
        address: e.currentAddress || e.permanentAddress || "",
        work: [labels.get(String(e._id))?.department, labels.get(String(e._id))?.designation].filter(Boolean).join(" / "),
        skill: e.gradeId ? gradeName.get(String(e.gradeId)) ?? "" : "",
        engaged: "Direct",
        shiftId: e.shiftId,
        statutory: ids(e),
      })
    ),
    ...workers.map((w) => {
      const own = (w.contractorIds ?? []).map((c: unknown) => contractorBy.get(String(c))).filter(Boolean) as AnyDoc[];
      const skill = w.skillCategory ? String(w.skillCategory).toLowerCase().replace(/_/g, "-") : "";
      return row(w, { code: w.workerCode, address: w.address ?? "", work: "Contract labour", skill: skill ? `${skill.charAt(0).toUpperCase()}${skill.slice(1)}` : "", engaged: own.map((c) => c.name).join(", "), shiftId: w.shiftId ?? own[0]?.shiftId, statutory: ids(w) });
    }),
  ].map((r, i) => ({ sr: i + 1, ...r }));

  return {
    title: "Form 12 Register of Adult Workers",
    filterNote: `Everyone working on ${dayKey(today).split("-").reverse().join("/")}: employees and active contract workers. Skill / grade is the employee's grade or the worker's skill category; weekly rest is the shift's weekly off; the leave / wage card number is the employee or worker code.`,
    columns: [
      { key: "sr", label: "Sl. no.", type: "number" },
      { key: "code", label: "Emp. code" },
      { key: "name", label: "Name of worker" },
      { key: "father", label: "Father's / husband's name" },
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "age", label: "Age", type: "number" },
      { key: "gender", label: "Gender" },
      { key: "work", label: "Nature of work / department / designation" },
      { key: "skill", label: "Skill category / grade" },
      { key: "relay", label: "Shift and timing (relay)" },
      { key: "weeklyRest", label: "Weekly rest day" },
      { key: "dateOfJoining", label: "Date of joining", type: "date" },
      { key: "statutory", label: "PF / UAN / ESIC no." },
      { key: "card", label: "Leave / wage card no." },
      { key: "remarks", label: "Remarks / date of exit" },
    ],
    rows,
    summary: [
      { label: "Workers", value: String(rows.length), of: "count" },
      { label: "Employees", value: String(emps.length) },
      { label: "Contract workers", value: String(workers.length) },
      { label: "Details missing", value: String(rows.filter((r) => r.remarks).length), of: "count:remarks" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Forms 15 and 16: leave with wages                                   */
/* ------------------------------------------------------------------ */

/** Earned leave: paid types that carry forward or can be encashed, or are called EL / PL / AL. */
export const isLeaveWithWages = (t: AnyDoc) => t.isPaid !== false && (Boolean(t.carryForward) || Boolean(t.encashable) || ["EL", "PL", "AL"].includes(String(t.code).toUpperCase()));
const isMaternity = (t: AnyDoc) => /maternity/i.test(String(t.name)) || String(t.code).toUpperCase() === "MAT";

interface LeaveYear {
  emp: AnyDoc;
  department: string;
  daysWorked: number;
  maternity: number;
  opening: number;
  earned: number;
  enjoyed: number;
  balance: number;
  dailyRate: Decimal;
  leaves: AnyDoc[];
  statutory: { qualifies: boolean; days: number };
  counted: number;
}

/** Each employee's year of leave with wages, up to today in the current year. */
async function leaveYear(ctx: AuthContext, year: number, employeeId?: string) {
  const start = new Date(Date.UTC(year, 0, 1));
  const yearEnd = new Date(Date.UTC(year, 11, 31));
  const today = todayIn(await businessTimeZone(ctx.businessId));
  if (start > today) throw AppError.badRequest(`${year} has not started yet.`, "FUTURE_YEAR");
  const end = yearEnd < today ? yearEnd : today;

  const types = await LeaveType.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }).sort({ code: 1 }).lean<AnyDoc[]>();
  const earnedTypes = types.filter(isLeaveWithWages);
  const earnedIds = new Set(earnedTypes.map((t) => String(t._id)));
  const maternityIds = new Set(types.filter(isMaternity).map((t) => String(t._id)));

  const attendance = await yearAttendance(ctx, start, end);
  const rows = employeeId ? attendance.rows.filter((r) => r.employeeId === employeeId) : attendance.rows;
  const empBy = new Map(attendance.emps.map((e) => [String(e._id), e]));
  const ids = rows.map((r) => new Types.ObjectId(r.employeeId));
  const lastMonth = monthRange(end.getUTCFullYear(), end.getUTCMonth() + 1);
  const [balances, leaves, salaries] = await Promise.all([
    balancesFor(ctx.businessId, ids, year),
    LeaveApplication.find({ businessId: ctx.businessId, employeeId: { $in: ids }, status: "APPROVED", fromDate: { $gte: start, $lte: yearEnd } }).sort({ fromDate: 1 }).lean<AnyDoc[]>(),
    salaryForMonth(ctx.businessId, rows.map((r) => empBy.get(r.employeeId)), lastMonth.start, lastMonth.end),
  ]);

  const out: LeaveYear[] = rows.map((r) => {
    const emp = empBy.get(r.employeeId);
    const own = leaves.filter((l) => String(l.employeeId) === r.employeeId);
    const earnedLeaves = own.filter((l) => earnedIds.has(String(l.leaveTypeId)));
    const bal = (balances.get(r.employeeId) ?? []).filter((b: LeaveBalance) => earnedIds.has(b.leaveTypeId));
    const add = (xs: number[]) => xs.reduce((t, x) => t.plus(x), ZERO).toNumber();
    const opening = add(bal.map((b) => b.carriedForward));
    const earned = add(bal.map((b) => b.allocated));
    const enjoyed = add(earnedLeaves.map((l) => l.days));
    const maternity = add(own.filter((l) => maternityIds.has(String(l.leaveTypeId))).map((l) => l.days));
    // As payroll counts them: a working day with nothing marked is a day worked.
    const daysWorked = add([r.present, r.onDuty, r.unmarked, r.halfDays / 2]);
    const counted = add([daysWorked, Math.min(maternity, 84), enjoyed]);
    const joined = toDay(emp.dateOfJoining);
    const from = joined > start ? joined : start;
    return {
      emp,
      department: r.department,
      daysWorked,
      maternity,
      opening,
      earned,
      enjoyed,
      balance: add([opening, earned, -enjoyed]),
      dailyRate: grossOf(salaries.get(r.employeeId)).dividedBy(WAGE_DAYS).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      leaves: earnedLeaves,
      counted,
      statutory: statutoryLeave({ daysWorked, daysCounted: counted, daysFromJoining: Math.round((yearEnd.getTime() - from.getTime()) / 86_400_000) + 1, joinedDuringYear: joined > start }),
    };
  });
  const codes = earnedTypes.map((t) => t.code).join(", ");
  const people = attendance.rows.map((r) => ({ id: r.employeeId, label: `${r.employeeCode} · ${r.name}` }));
  return { rows: out, people, codes, end, running: end < yearEnd };
}

const leaveDates = (l: AnyDoc) => (fmt(l.fromDate) === fmt(l.toDate) ? dayMonth(l.fromDate) : `${dayMonth(l.fromDate)}–${dayMonth(l.toDate)}`);
const upTo = (end: Date) => dayKey(end).split("-").reverse().join("/");
const noLeaveType = "No leave type is set up as earned leave. Tick “Carry forward” or “Encashable” on your earned / privilege leave type. ";

export async function form15(ctx: AuthContext, year: number): Promise<HrReportPayload> {
  const { rows: people, codes, end, running } = await leaveYear(ctx, year);
  const labels = await employeeLabels(ctx.businessId, people.map((p) => p.emp._id));
  const rows = people.map((p, i) => {
    const days = (l: AnyDoc) => `${leaveDates(l)} (${l.days})`;
    const discharge = p.emp.dateOfExit ? `Discharged ${fmt(p.emp.dateOfExit).split("-").reverse().join("-")}` : "";
    return {
      sr: i + 1,
      code: p.emp.employeeCode,
      name: p.emp.name,
      father: p.emp.fatherOrSpouseName ?? "",
      department: [p.department, labels.get(String(p.emp._id))?.designation].filter(Boolean).join(" / "),
      dateOfEntry: fmt(p.emp.dateOfJoining),
      dateOfDischarge: fmt(p.emp.dateOfExit),
      opening: p.opening,
      daysWorked: p.daysWorked,
      totalDays: p.counted,
      interruptions: [p.maternity ? `Maternity ${p.maternity}` : ""].filter(Boolean).join("; ") || "-",
      maternity: p.maternity,
      earned: p.earned,
      statutory: p.statutory.days,
      leaveDates: p.leaves.map(days).join(", ") || "-",
      leaveEnjoyed: p.enjoyed,
      refused: 0,
      balance: p.balance,
      dailyRate: p.dailyRate.toFixed(2),
      leaveWages: p.dailyRate.times(p.enjoyed).toFixed(2),
      discharge: discharge || "-",
      remarks: [
        `By law ${p.statutory.days} day(s)`,
        p.statutory.qualifies ? "" : running ? "240 days not reached yet" : "240 days not reached",
        p.emp.fatherOrSpouseName ? "" : "Father's / husband's name missing",
      ]
        .filter(Boolean)
        .join("; "),
    };
  });
  const leaveWages = rows.reduce((t, r) => t.plus(r.leaveWages), ZERO).toFixed(2);
  return {
    title: `Form 15 Register of Leave with Wages ${year}`,
    filterNote:
      (codes ? `Leave with wages here is ${codes}. ` : noLeaveType) +
      `${running ? `Days are counted up to ${upTo(end)}. ` : ""}Qualifying days are days worked plus maternity leave (up to 12 weeks) and leave enjoyed. “Leave earned” is what your leave policy grants for the year; the remarks give the legal minimum: one day for every ${LEAVE_PER_DAYS} days worked once ${LEAVE_MINIMUM_DAYS} days are reached (two-thirds of the remaining days for someone who joined in the year), due in the next year. Leave wages are monthly gross ÷ ${WAGE_DAYS} a day. Working days with no attendance count as worked, as in payroll. Lay-off days and leave refused are filled in by hand.`,
    columns: [
      { key: "sr", label: "Sl. no.", type: "number" },
      { key: "code", label: "Worker ID" },
      { key: "name", label: "Name of worker" },
      { key: "department", label: "Department & designation" },
      { key: "dateOfEntry", label: "Date of joining", type: "date" },
      { key: "opening", label: "Opening balance (1 January)", type: "number" },
      { key: "totalDays", label: "Qualifying days worked", type: "number" },
      { key: "interruptions", label: "Interruptions (lay-off / maternity)" },
      { key: "earned", label: "Leave earned", type: "number" },
      { key: "leaveDates", label: "Leave availed: dates (days)" },
      { key: "leaveEnjoyed", label: "Leave availed (days)", type: "number" },
      { key: "refused", label: "Leave refused", type: "number" },
      { key: "balance", label: "Closing / next year balance", type: "number" },
      { key: "leaveWages", label: "Leave wages paid (Rs.)", type: "money" },
      { key: "discharge", label: "Discharge / encashment" },
      { key: "remarks", label: "Remarks" },
    ],
    rows,
    totals: { leaveWages },
    summary: [
      { label: "Workers", value: String(rows.length), of: "count" },
      { label: "Leave days availed", value: people.reduce((t, p) => t.plus(p.enjoyed), ZERO).toString(), of: "sum:leaveEnjoyed" },
      { label: "Leave wages", value: leaveWages, of: "sum:leaveWages" },
    ],
  };
}

export async function form16LeaveBook(ctx: AuthContext, year: number, employeeId?: string): Promise<HrReportPayload> {
  if (employeeId && !Types.ObjectId.isValid(employeeId)) throw AppError.badRequest("Choose a valid employee", "BAD_EMPLOYEE");
  const { rows: people, people: everyone, codes, end } = await leaveYear(ctx, year, employeeId);
  const rows: Record<string, unknown>[] = [];
  for (const p of people) {
    const who = { code: p.emp.employeeCode, name: p.emp.name, father: p.emp.fatherOrSpouseName ?? "", department: p.department, dateOfEntry: fmt(p.emp.dateOfJoining) };
    let balance = new Decimal(p.opening);
    rows.push({ ...who, particulars: "Balance from last year", credit: p.opening, balance: balance.toString() });
    balance = balance.plus(p.earned);
    rows.push({ ...who, particulars: `Leave earned in ${year}`, credit: p.earned, balance: balance.toString() });
    for (const l of p.leaves) {
      balance = balance.minus(l.days);
      rows.push({ ...who, particulars: `Leave taken (${l.leaveNumber})`, fromDate: fmt(l.fromDate), toDate: fmt(l.toDate), enjoyed: l.days, balance: balance.toString(), rate: p.dailyRate.toFixed(2), wages: p.dailyRate.times(l.days).toFixed(2) });
    }
    rows.push({ ...who, particulars: `Balance (${p.daysWorked} days worked up to ${upTo(end)})`, credit: new Decimal(p.opening).plus(p.earned).toString(), enjoyed: p.enjoyed, balance: p.balance, wages: p.dailyRate.times(p.enjoyed).toFixed(2), _bold: true });
  }
  return {
    title: `Form 16 Leave Book ${year}`,
    filterNote: `${codes ? `Leave with wages here is ${codes}. ` : noLeaveType}Each worker's own account of leave: what was brought forward, what was earned, every approved leave and what is left. The day's rate is monthly gross ÷ ${WAGE_DAYS}. Choose one employee to download or print their book.`,
    columns: [
      { key: "code", label: "No. in register" },
      { key: "name", label: "Name" },
      { key: "father", label: "Father's / husband's name" },
      { key: "department", label: "Department" },
      { key: "dateOfEntry", label: "Date of entry", type: "date" },
      { key: "particulars", label: "Particulars" },
      { key: "credit", label: "Leave credited", type: "number" },
      { key: "fromDate", label: "From", type: "date" },
      { key: "toDate", label: "To", type: "date" },
      { key: "enjoyed", label: "Leave enjoyed", type: "number" },
      { key: "balance", label: "Balance", type: "number" },
      { key: "rate", label: "Rate / day", type: "money" },
      { key: "wages", label: "Wages for leave", type: "money" },
      { key: "signature", label: "Worker's signature" },
    ],
    rows,
    summary: [{ label: "Workers", value: String(people.length), of: "distinct:code" }],
    people: everyone,
  };
}
