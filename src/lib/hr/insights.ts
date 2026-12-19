import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { applyDueChanges } from "./history";
import {
  Employee,
  Attendance,
  LeaveApplication,
  ExpenseClaim,
  AttendanceRequest,
  PayrollRun,
  Payslip,
  Holiday,
  HrDepartment,
  EmployeeLoan,
  LeaveType,
  IncentiveMatrix,
  WORKING_STATUSES,
} from "@/models/hr";
import { Business } from "@/models/Business";
import type { AuthContext } from "@/lib/auth/context";
import { structureGross } from "./salaryStructureMath";
import { toDay, dayKey, addDays, monthRange, todayIn } from "./calendar";
import { monthlyRegister } from "./attendance";
import { yearAttendance, attendanceIncentive, reportPeriod, restDayWorking } from "./incentive";
import { assetRegister, listAllocations } from "./assets";
import { activeAnnouncements } from "./people";
import { monthLabel } from "./payroll";
import { pfEcr } from "./ecr";
import { payrollInRange, reportRange, runsNote, monthPayroll, combinedStatus } from "./payrollRange";
import { isSingleMonth, monthName, rangeLabel, type YearMonth } from "./periodRange";
import { salaryBreakdown } from "./salaryBreakdown";
import { leaveCalendarReport } from "./leaveCalendar";
import { form10, form12, form15, form16LeaveBook } from "./statutoryForms";
import { employeeLabels, businessTimeZone, type AnyDoc } from "./common";
import {
  pfLeftEmployees,
  pfForm2,
  pfForm5,
  pfForm10c,
  pfForm19,
  pfLedger,
  pfSummary,
  pfLoanRegister,
  pfLoanOutstanding,
  pfLoanDeduction,
  pfLoanBankStatement,
  esicRegister,
  esicReturn,
  ptReturn,
  advanceRegister,
  bonusRegister,
} from "./complianceReports";
import { form24q, taxCalculationSheet, taxDeclarationReport, taxProjection } from "./taxReports";
import { employeeRegister, wagesRegister, deductionRegister, overtimeRegister, damageLossRegister, finesRegister, wageCodeCheck } from "./wageCodeReports";
import { musterRoll, pfForm6a, pfKyc, pfCoverage, esiCompanySummary, esiCoverage, esiForm5, ptSummary } from "./complianceRegisters";
import { employeeSalarySummary, departmentSummary, companyMonthwiseSummary, genderSummary, overtimeMonthwise, birthdayReport, joinLeftReport, incrementReport, ctcReport, leaveBalanceRegister } from "./summaryReports";

const d = (v: unknown) => new Decimal(v ? String(v) : "0");

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

/** Next occurrence (within `days`) of a yearly date such as a birthday. */
function upcoming(date: Date | null | undefined, today: Date, days: number): { on: Date; years: number } | null {
  if (!date) return null;
  const src = toDay(date);
  for (const y of [today.getUTCFullYear(), today.getUTCFullYear() + 1]) {
    const on = new Date(Date.UTC(y, src.getUTCMonth(), src.getUTCDate()));
    if (on >= today && on <= addDays(today, days)) return { on, years: y - src.getUTCFullYear() };
  }
  return null;
}

export async function hrDashboard(ctx: AuthContext) {
  // Bring future-dated promotions and revisions that are now due onto the employee records.
  await applyDueChanges(ctx.businessId);
  const tz = await businessTimeZone(ctx.businessId);
  const today = todayIn(tz);
  const { start: monthStart, end: monthEnd } = monthRange(today.getUTCFullYear(), today.getUTCMonth() + 1);
  const working = { businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES } };

  const [emps, todayRows, pendingLeaves, pendingClaims, runs, holidays, departments, joiners, exits, business, announcements, onLeaveRows] = await Promise.all([
    Employee.find(working, { name: 1, employeeCode: 1, departmentId: 1, employmentType: 1, dateOfBirth: 1, dateOfJoining: 1, gender: 1 }).lean<AnyDoc[]>(),
    Attendance.find({ businessId: ctx.businessId, date: today }, { status: 1 }).lean<AnyDoc[]>(),
    LeaveApplication.find({ businessId: ctx.businessId, status: "PENDING" }).sort({ createdAt: -1 }).limit(6).lean<AnyDoc[]>(),
    ExpenseClaim.find({ businessId: ctx.businessId, status: "PENDING" }, { amount: 1 }).lean<AnyDoc[]>(),
    PayrollRun.find({ businessId: ctx.businessId, status: { $ne: "CANCELLED" } }).sort({ year: -1, month: -1, createdAt: 1 }).limit(120).lean<AnyDoc[]>(),
    Holiday.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE", date: { $gte: today } }).sort({ date: 1 }).limit(50).lean<AnyDoc[]>(), // the dashboard card scrolls through these
    HrDepartment.find({ businessId: ctx.businessId, deletedAt: null }, { name: 1 }).lean<AnyDoc[]>(),
    Employee.countDocuments({ businessId: ctx.businessId, deletedAt: null, dateOfJoining: { $gte: monthStart, $lte: monthEnd } }),
    Employee.countDocuments({ businessId: ctx.businessId, deletedAt: null, dateOfExit: { $gte: monthStart, $lte: monthEnd } }),
    Business.findById(ctx.businessId, { maxEmployees: 1, plan: 1, subscriptionEndsAt: 1 }).lean<AnyDoc>(),
    activeAnnouncements(ctx.businessId, today),
    LeaveApplication.find({ businessId: ctx.businessId, status: "APPROVED", fromDate: { $lte: today }, toDate: { $gte: today } }, { employeeId: 1 }).lean<AnyDoc[]>(),
  ]);

  const deptName = new Map(departments.map((x) => [String(x._id), x.name as string]));
  const byDept = new Map<string, number>();
  const byType = new Map<string, number>();
  for (const e of emps) {
    const k = e.departmentId ? deptName.get(String(e.departmentId)) ?? "Unassigned" : "Unassigned";
    byDept.set(k, (byDept.get(k) ?? 0) + 1);
    byType.set(e.employmentType ?? "FULL_TIME", (byType.get(e.employmentType ?? "FULL_TIME") ?? 0) + 1);
  }

  const statusCount = (s: string) => todayRows.filter((r) => r.status === s).length;
  const leaveLabels = await employeeLabels(ctx.businessId, [...pendingLeaves.map((l) => l.employeeId), ...onLeaveRows.map((l) => l.employeeId)]);
  const leaveTypes = await LeaveType.find({ businessId: ctx.businessId }, { code: 1 }).lean<AnyDoc[]>();
  const typeCode = new Map(leaveTypes.map((t) => [String(t._id), t.code as string]));

  const celebrations = emps
    .flatMap((e) => {
      const out: { kind: "BIRTHDAY" | "ANNIVERSARY"; name: string; date: string; years: number; employeeId: string }[] = [];
      const b = upcoming(e.dateOfBirth, today, 30);
      if (b) out.push({ kind: "BIRTHDAY", name: e.name, date: dayKey(b.on), years: b.years, employeeId: String(e._id) });
      const a = upcoming(e.dateOfJoining, today, 30);
      if (a && a.years > 0) out.push({ kind: "ANNIVERSARY", name: e.name, date: dayKey(a.on), years: a.years, employeeId: String(e._id) });
      return out;
    })
    .sort((x, y) => x.date.localeCompare(y.date))
    .slice(0, 8);

  // A month may be paid in several runs (one per department): the card and trend show months, each summed.
  const months: AnyDoc[] = [];
  for (const r of runs) {
    const last = months[months.length - 1];
    if (last && last.year === r.year && last.month === r.month) last.runs.push(r);
    else if (months.length < 6) months.push({ year: r.year, month: r.month, runs: [r] });
  }
  const sum = (rs: AnyDoc[], k: string) => rs.reduce((t, r) => t.plus(d(r[k])), new Decimal(0)).toFixed(2);
  const latestMonth = months[0];
  const latest = latestMonth
    ? {
        _id: latestMonth.runs[0]._id,
        runNumber: latestMonth.runs.map((r: AnyDoc) => r.runNumber).join(", "),
        month: latestMonth.month,
        year: latestMonth.year,
        status: combinedStatus(latestMonth.runs),
        totalNet: sum(latestMonth.runs, "totalNet"),
        totalGross: sum(latestMonth.runs, "totalGross"),
        employeeCount: latestMonth.runs.reduce((t: number, r: AnyDoc) => t + (r.employeeCount ?? 0), 0),
      }
    : null;
  return {
    today: dayKey(today),
    headcount: emps.length,
    maxEmployees: business?.maxEmployees ?? null,
    plan: business?.plan ?? null,
    subscriptionEndsAt: business?.subscriptionEndsAt ?? null,
    joinersThisMonth: joiners,
    exitsThisMonth: exits,
    attendanceToday: {
      marked: todayRows.length,
      present: statusCount("PRESENT") + statusCount("ON_DUTY"),
      halfDay: statusCount("HALF_DAY"),
      absent: statusCount("ABSENT"),
      onLeave: onLeaveRows.length,
      unmarked: Math.max(0, emps.length - todayRows.length),
    },
    pendingLeaves: {
      count: await LeaveApplication.countDocuments({ businessId: ctx.businessId, status: "PENDING" }),
      items: pendingLeaves.map((l) => ({
        id: String(l._id),
        leaveNumber: l.leaveNumber,
        employeeName: leaveLabels.get(String(l.employeeId))?.name ?? "—",
        leaveType: typeCode.get(String(l.leaveTypeId)) ?? "",
        fromDate: dayKey(toDay(l.fromDate)),
        toDate: dayKey(toDay(l.toDate)),
        days: l.days,
      })),
    },
    onLeaveToday: onLeaveRows.map((l) => leaveLabels.get(String(l.employeeId))?.name ?? "—"),
    pendingClaims: { count: pendingClaims.length, amount: pendingClaims.reduce((t, c) => t.plus(d(c.amount)), new Decimal(0)).toFixed(2) },
    pendingCorrections: await AttendanceRequest.countDocuments({ businessId: ctx.businessId, status: "PENDING" }),
    latestPayroll: latest
      ? { id: String(latest._id), runNumber: latest.runNumber, period: monthLabel(latest.month, latest.year), status: latest.status, totalNet: d(latest.totalNet).toFixed(2), totalGross: d(latest.totalGross).toFixed(2), employeeCount: latest.employeeCount }
      : null,
    payrollTrend: [...months].reverse().map((m) => ({ period: monthLabel(m.month, m.year).slice(0, 3) + " " + String(m.year).slice(2), gross: sum(m.runs, "totalGross"), net: sum(m.runs, "totalNet") })),
    // Headcount by department and type: shown by the mobile app, not the web dashboard.
    departments: [...byDept.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    employmentTypes: [...byType.entries()].map(([type, count]) => ({ type, count })),
    celebrations,
    holidays: holidays.map((h) => ({ name: h.name, date: dayKey(toDay(h.date)) })),
    announcements,
  };
}

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

export { HR_REPORTS, type HrReportKey } from "./reportCatalog";
import type { HrReportKey, HrReportPayload } from "./reportCatalog";

const money = (v: unknown) => d(v).toFixed(2);
const fmtDate = (v: unknown) => (v ? dayKey(toDay(v as Date)) : "");

/** The month's payroll: every live run (it may be paid department by department) and their payslips. */
async function liveRun(ctx: AuthContext, year: number, month: number) {
  return monthPayroll(ctx.businessId, year, month);
}

const lineAmount = (lines: AnyDoc[] | undefined, code: string) => d((lines ?? []).find((l) => l.code === code)?.amount);

function sumColumns(rows: Record<string, unknown>[], keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) out[k] = rows.reduce((t, r) => t.plus(d(r[k])), new Decimal(0)).toFixed(2);
  return out;
}

export async function hrReport(
  ctx: AuthContext,
  key: string,
  params: { year?: number; month?: number; financial?: boolean; groupBy?: string; detail?: boolean; employeeId?: string; from?: YearMonth; to?: YearMonth }
): Promise<HrReportPayload> {
  const now = new Date();
  const year = params.year ?? now.getUTCFullYear();
  const month = params.month ?? now.getUTCMonth() + 1;

  switch (key as HrReportKey) {
    case "headcount": {
      const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES } }).sort({ employeeCode: 1 }).lean<AnyDoc[]>();
      const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
      const rows = emps.map((e) => ({
        employeeCode: e.employeeCode,
        name: e.name,
        department: labels.get(String(e._id))?.department ?? "",
        designation: labels.get(String(e._id))?.designation ?? "",
        dateOfJoining: fmtDate(e.dateOfJoining),
        employmentType: e.employmentType,
        employmentStatus: e.employmentStatus,
        phone: e.phone ?? "",
        workEmail: e.workEmail ?? "",
        monthlyGross: structureGross(e).toFixed(2),
      }));
      return {
        title: "Employee Headcount",
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "designation", label: "Designation" },
          { key: "dateOfJoining", label: "Joined", type: "date" },
          { key: "employmentType", label: "Type" },
          { key: "employmentStatus", label: "Status" },
          { key: "phone", label: "Phone" },
          { key: "workEmail", label: "Email" },
          { key: "monthlyGross", label: "Monthly gross", type: "money" },
        ],
        rows,
        totals: sumColumns(rows, ["monthlyGross"]),
        summary: [{ label: "Active employees", value: String(rows.length), of: "count" }],
      };
    }

    case "attendance-summary": {
      const reg = await monthlyRegister(ctx, year, month);
      const rows = reg.rows.map((r) => ({
        employeeCode: r.employeeCode,
        name: r.name,
        department: r.department,
        present: r.summary.present,
        unmarked: r.summary.unmarked,
        absent: r.summary.absent,
        halfDays: r.summary.halfDays,
        paidLeave: r.summary.paidLeave,
        unpaidLeave: r.summary.unpaidLeave,
        holidays: r.summary.holidays,
        weeklyOffs: r.summary.weeklyOffs,
        lateDays: r.summary.lateDays,
        lopDays: r.summary.lopDays,
        payableDays: r.payableDays,
      }));
      return {
        title: `Attendance Summary ${monthLabel(month, year)}`,
        filterNote: "Working days with nothing recorded count as present.",
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "present", label: "Present", type: "number" },
          { key: "unmarked", label: "Unmarked", type: "number" },
          { key: "absent", label: "Absent", type: "number" },
          { key: "halfDays", label: "Half days", type: "number" },
          { key: "paidLeave", label: "Paid leave", type: "number" },
          { key: "unpaidLeave", label: "Unpaid leave", type: "number" },
          { key: "holidays", label: "Holidays", type: "number" },
          { key: "weeklyOffs", label: "Weekly offs", type: "number" },
          { key: "lateDays", label: "Late days", type: "number" },
          { key: "lopDays", label: "LOP days", type: "number" },
          { key: "payableDays", label: "Payable days", type: "number" },
        ],
        rows,
      };
    }

    case "yearly-attendance": {
      const p = reportPeriod(year, Boolean(params.financial));
      const { rows: list } = await yearAttendance(ctx, p.start, p.end);
      const rows = list.map((r) => ({
        employeeCode: r.employeeCode,
        name: r.name,
        department: r.department,
        daysEmployed: r.daysEmployed,
        weeklyOffs: r.weeklyOffs,
        holidays: r.holidays,
        workingDays: r.workingDays,
        present: r.present,
        halfDays: r.halfDays,
        onDuty: r.onDuty,
        unmarked: r.unmarked,
        paidLeave: r.paidLeave,
        unpaidLeave: r.unpaidLeave,
        absent: r.absent,
        lopDays: r.lopDays,
      }));
      return {
        title: `Yearly Attendance ${p.label}`,
        filterNote: "Working days = days employed − weekly offs − holidays. Half days count half in Present; working days with nothing marked are Unmarked (paid as present).",
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "daysEmployed", label: "Days employed", type: "number" },
          { key: "weeklyOffs", label: "Weekly offs", type: "number" },
          { key: "holidays", label: "Holidays", type: "number" },
          { key: "workingDays", label: "Working days", type: "number" },
          { key: "present", label: "Present", type: "number" },
          { key: "halfDays", label: "Half days", type: "number" },
          { key: "onDuty", label: "On duty", type: "number" },
          { key: "unmarked", label: "Unmarked", type: "number" },
          { key: "paidLeave", label: "Paid leave", type: "number" },
          { key: "unpaidLeave", label: "Unpaid leave", type: "number" },
          { key: "absent", label: "Absent", type: "number" },
          { key: "lopDays", label: "LOP days", type: "number" },
        ],
        rows,
        summary: [{ label: "Employees", value: String(rows.length), of: "count" }],
      };
    }

    case "weekoff-working": {
      const p = reportPeriod(year, Boolean(params.financial));
      const rows = await restDayWorking(ctx, p.start, p.end);
      return {
        title: `Week-off & Holiday Working ${p.label}`,
        filterNote: "Days marked present, half day or on duty that were the employee's own weekly off or holiday (from their shift and holiday calendar).",
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "weeklyOffsWorked", label: "Weekly offs worked", type: "number" },
          { key: "holidaysWorked", label: "Holidays worked", type: "number" },
          { key: "daysWorked", label: "Days worked", type: "number" },
          { key: "hoursWorked", label: "Hours", type: "number" },
          { key: "weeklyOffDates", label: "Weekly off dates" },
          { key: "holidayDates", label: "Holiday dates" },
        ],
        rows,
        summary: [
          { label: "Employees", value: String(rows.length), of: "count" },
          { label: "Days worked on rest days", value: String(rows.reduce((t, r) => t + r.daysWorked, 0)), of: "sum:daysWorked" },
        ],
      };
    }

    case "attendance-incentive": {
      const matrix = await IncentiveMatrix.findOne({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }).sort({ name: 1 }).lean<AnyDoc>();
      if (!matrix) {
        return { title: `Attendance Incentive ${year}`, filterNote: "No active incentive matrix. Create one under Settings → Incentive Matrix.", columns: [{ key: "note", label: "Note" }], rows: [] };
      }
      const res = await attendanceIncentive(ctx, { matrixId: String(matrix._id), year });
      const STATUS: Record<string, string> = { PAYABLE: "Payable", BELOW_SLAB: "Below the lowest slab", LEFT: "Left before payout" };
      const rows = res.rows.map((r) => ({
        employeeCode: r.employeeCode,
        name: r.name,
        department: r.department,
        workingDays: r.workingDays,
        eligibleDays: r.eligibleDays,
        percent: r.percent,
        incentiveDays: r.incentiveDays,
        dayRate: r.dayRate,
        amount: r.amount,
        posted: r.posted ?? "",
        status: STATUS[r.status],
      }));
      return {
        title: `Attendance Incentive ${res.period.label}`,
        filterNote: `${res.matrix.name}: ${res.matrix.slabs.map((s) => `${s.minValue}${res.matrix.basis === "PERCENT" ? "%" : " days"} → ${s.incentiveDays} days`).join(", ")}. Paid in ${res.payout.label} payroll.`,
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "workingDays", label: "Working days", type: "number" },
          { key: "eligibleDays", label: "Days counted", type: "number" },
          { key: "percent", label: "% of days employed", type: "number" },
          { key: "incentiveDays", label: "Incentive days", type: "number" },
          { key: "dayRate", label: "Day's salary", type: "money" },
          { key: "amount", label: "Incentive", type: "money" },
          { key: "posted", label: "In payroll", type: "money" },
          { key: "status", label: "Status" },
        ],
        rows,
        totals: sumColumns(rows, ["amount", "posted"]),
        summary: [
          { label: "Getting an incentive", value: String(res.totals.payable), of: "count:status=Payable" },
          { label: "Total incentive", value: res.totals.amount, of: "sum:amount" },
        ],
      };
    }

    case "leave-calendar":
      return leaveCalendarReport(ctx, year, month);

    case "leave-register": {
      const apps = await LeaveApplication.find({ businessId: ctx.businessId, fromDate: { $gte: new Date(Date.UTC(year, 0, 1)), $lte: new Date(Date.UTC(year, 11, 31)) } })
        .sort({ fromDate: 1 })
        .lean<AnyDoc[]>();
      const [labels, types] = await Promise.all([employeeLabels(ctx.businessId, apps.map((a) => a.employeeId)), LeaveType.find({ businessId: ctx.businessId }, { code: 1, name: 1 }).lean<AnyDoc[]>()]);
      const tmap = new Map(types.map((t) => [String(t._id), `${t.code} · ${t.name}`]));
      const rows = apps.map((a) => ({
        leaveNumber: a.leaveNumber,
        employeeCode: labels.get(String(a.employeeId))?.code ?? "",
        name: labels.get(String(a.employeeId))?.name ?? "",
        leaveType: tmap.get(String(a.leaveTypeId)) ?? "",
        fromDate: fmtDate(a.fromDate),
        toDate: fmtDate(a.toDate),
        days: a.days,
        status: a.status,
        reason: a.reason ?? "",
      }));
      return {
        title: `Leave Register ${year}`,
        columns: [
          { key: "leaveNumber", label: "Request" },
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "leaveType", label: "Leave type" },
          { key: "fromDate", label: "From", type: "date" },
          { key: "toDate", label: "To", type: "date" },
          { key: "days", label: "Days", type: "number" },
          { key: "status", label: "Status" },
          { key: "reason", label: "Reason" },
        ],
        rows,
      };
    }

    case "salary-register": {
      const range = reportRange(params.from, params.to, { year, month });
      const { runs, slips, missing } = await payrollInRange(ctx.businessId, range);
      const single = isSingleMonth(range);
      const rows = slips.map((s) => ({
        ...(single ? {} : { period: monthName(s) }),
        employeeCode: s.employee?.code ?? "",
        name: s.employee?.name ?? "",
        department: s.employee?.department ?? "",
        payableDays: s.payableDays,
        lopDays: s.lopDays,
        basic: money(lineAmount(s.earnings, "BASIC")),
        hra: money(lineAmount(s.earnings, "HRA")),
        allowances: money(lineAmount(s.earnings, "CONV").plus(lineAmount(s.earnings, "SPECIAL")).plus(lineAmount(s.earnings, "OTHER"))),
        gross: money(s.grossEarnings),
        reimbursements: money(s.reimbursements),
        pf: money(lineAmount(s.deductions, "PF")),
        esi: money(lineAmount(s.deductions, "ESI")),
        pt: money(lineAmount(s.deductions, "PT")),
        tds: money(lineAmount(s.deductions, "TDS")),
        loan: money(lineAmount(s.deductions, "LOAN")),
        deductions: money(s.totalDeductions),
        net: money(s.netPay),
      }));
      const moneyKeys = ["basic", "hra", "allowances", "gross", "reimbursements", "pf", "esi", "pt", "tds", "loan", "deductions", "net"];
      return {
        title: `Salary Register ${rangeLabel(range)}`,
        filterNote: runsNote(runs, missing),
        columns: [
          ...(single ? [] : [{ key: "period", label: "Month" }]),
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "payableDays", label: "Paid days", type: "number" },
          { key: "lopDays", label: "LOP", type: "number" },
          { key: "basic", label: "Basic", type: "money" },
          { key: "hra", label: "HRA", type: "money" },
          { key: "allowances", label: "Allowances", type: "money" },
          { key: "gross", label: "Gross", type: "money" },
          { key: "reimbursements", label: "Reimb.", type: "money" },
          { key: "pf", label: "PF", type: "money" },
          { key: "esi", label: "ESI", type: "money" },
          { key: "pt", label: "PT", type: "money" },
          { key: "tds", label: "TDS", type: "money" },
          { key: "loan", label: "Loan", type: "money" },
          { key: "deductions", label: "Deductions", type: "money" },
          { key: "net", label: "Net pay", type: "money" },
        ],
        rows,
        totals: sumColumns(rows, moneyKeys),
        summary: [
          single
            ? { label: "Employees", value: String(rows.length), of: "count" }
            : { label: "Employees", value: String(new Set(rows.map((r) => r.employeeCode)).size), of: "distinct:employeeCode" },
          ...(single ? [] : [{ label: "Months with payroll", value: String(new Set(runs.map((r) => `${r.year}-${r.month}`)).size), of: "distinct:period" }]),
          { label: "Net payable", value: money(runs.reduce((t, r) => t.plus(d(r.totalNet)), new Decimal(0))), of: "sum:net" },
          { label: "Employer contribution", value: money(runs.reduce((t, r) => t.plus(d(r.totalEmployerContribution)), new Decimal(0))) },
        ],
      };
    }

    case "form-16": {
      // FY starting April of `year`: Apr–Dec of year, Jan–Mar of year + 1.
      const p = reportPeriod(year, true);
      const runs = await PayrollRun.find({
        businessId: ctx.businessId,
        status: { $in: ["APPROVED", "PAID"] },
        $or: [{ year, month: { $gte: 4 } }, { year: year + 1, month: { $lte: 3 } }],
      }, { _id: 1 }).lean<AnyDoc[]>();
      const slips = runs.length
        ? await Payslip.find({ businessId: ctx.businessId, payrollRunId: { $in: runs.map((r) => r._id) } }).sort({ "employee.code": 1, year: 1, month: 1 }).lean<AnyDoc[]>()
        : [];
      const quarterOf = (m: number) => (m >= 4 && m <= 6 ? 0 : m >= 7 && m <= 9 ? 1 : m >= 10 ? 2 : 3);
      const zero = () => new Decimal(0);
      type Acc = { code: string; name: string; pan: string; department: string; designation: string; first: string; last: string; months: number; basic: Decimal; hra: Decimal; allowances: Decimal; gross: Decimal; pf: Decimal; pt: Decimal; tds: Decimal[] };
      const byEmp = new Map<string, Acc>();
      for (const s of slips) {
        const k = String(s.employeeId);
        const ym = `${s.year}-${String(s.month).padStart(2, "0")}`;
        let a = byEmp.get(k);
        if (!a) {
          a = { code: s.employee?.code ?? "", name: s.employee?.name ?? "", pan: "", department: "", designation: "", first: ym, last: ym, months: 0, basic: zero(), hra: zero(), allowances: zero(), gross: zero(), pf: zero(), pt: zero(), tds: [zero(), zero(), zero(), zero()] };
          byEmp.set(k, a);
        }
        // Latest snapshot wins for PAN, department and designation.
        a.pan = s.employee?.panNumber || a.pan;
        a.department = s.employee?.department || a.department;
        a.designation = s.employee?.designation || a.designation;
        a.last = ym;
        a.months += 1;
        const basic = lineAmount(s.earnings, "BASIC");
        const hra = lineAmount(s.earnings, "HRA");
        const gross = d(s.grossEarnings);
        a.basic = a.basic.plus(basic);
        a.hra = a.hra.plus(hra);
        a.allowances = a.allowances.plus(gross.minus(basic).minus(hra));
        a.gross = a.gross.plus(gross);
        a.pf = a.pf.plus(lineAmount(s.deductions, "PF"));
        a.pt = a.pt.plus(lineAmount(s.deductions, "PT"));
        const q = quarterOf(Number(s.month));
        a.tds[q] = a.tds[q].plus(lineAmount(s.deductions, "TDS"));
      }
      const label = (ym: string) => monthLabel(Number(ym.slice(5)), Number(ym.slice(0, 4)));
      // Standard deduction u/s 16(ia) under the new regime (default from FY 2024-25): ₹75,000, earlier ₹50,000; capped at gross.
      const stdCap = new Decimal(year >= 2024 ? 75000 : 50000);
      const rows = [...byEmp.values()].map((a) => {
        const std = Decimal.min(stdCap, a.gross);
        const taxable = Decimal.max(0, a.gross.minus(std).minus(a.pt));
        const tdsTotal = a.tds.reduce((t, x) => t.plus(x), zero());
        return {
          employeeCode: a.code,
          name: a.name,
          pan: a.pan || "PAN NOT AVAILABLE",
          panStatus: a.pan ? "Available" : "Missing",
          tdsStatus: tdsTotal.gt(0) ? "Deducted" : "Not deducted",
          department: a.department,
          designation: a.designation,
          period: `${label(a.first)} – ${label(a.last)}`,
          months: a.months,
          basic: money(a.basic),
          hra: money(a.hra),
          allowances: money(a.allowances),
          gross: money(a.gross),
          standardDeduction: money(std),
          professionalTax: money(a.pt),
          taxableSalary: money(taxable),
          pf80c: money(a.pf),
          tdsQ1: money(a.tds[0]),
          tdsQ2: money(a.tds[1]),
          tdsQ3: money(a.tds[2]),
          tdsQ4: money(a.tds[3]),
          tdsTotal: money(tdsTotal),
        };
      });
      const moneyKeys = ["basic", "hra", "allowances", "gross", "standardDeduction", "professionalTax", "taxableSalary", "pf80c", "tdsQ1", "tdsQ2", "tdsQ3", "tdsQ4", "tdsTotal"];
      const totals = sumColumns(rows, moneyKeys);
      return {
        title: `${year >= 2026 ? "Form 130" : "Form 16"} TDS Certificates ${p.label}`,
        filterNote:
          "From approved and paid payrolls only. Part A: TDS by quarter (Q1 Apr–Jun, Q2 Jul–Sep, Q3 Oct–Dec, Q4 Jan–Mar). Part B: gross salary, standard deduction u/s 16(ia) and professional tax u/s 16(iii). Employee PF is shown for 80C reference. From tax year 2026-27 the certificate is Form 130 under the Income-tax Rules, 2026. Register PDF prints each employee's certificate (Part A, the quarterly Part B and the Part C computation with their tax declaration: HRA exemption, deductions, other income).",
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "pan", label: "PAN" },
          { key: "department", label: "Department" },
          { key: "designation", label: "Designation" },
          { key: "period", label: "Period with employer" },
          { key: "months", label: "Months paid", type: "number" },
          { key: "basic", label: "Basic", type: "money" },
          { key: "hra", label: "HRA", type: "money" },
          { key: "allowances", label: "Other allowances", type: "money" },
          { key: "gross", label: "Gross salary", type: "money" },
          { key: "standardDeduction", label: "Std. deduction 16(ia)", type: "money" },
          { key: "professionalTax", label: "Prof. tax 16(iii)", type: "money" },
          { key: "taxableSalary", label: "Income under Salaries", type: "money" },
          { key: "pf80c", label: "Employee PF (80C)", type: "money" },
          { key: "tdsQ1", label: "TDS Q1", type: "money" },
          { key: "tdsQ2", label: "TDS Q2", type: "money" },
          { key: "tdsQ3", label: "TDS Q3", type: "money" },
          { key: "tdsQ4", label: "TDS Q4", type: "money" },
          { key: "tdsTotal", label: "Total TDS", type: "money" },
        ],
        rows,
        totals,
        summary: [
          { label: "Employees", value: String(rows.length), of: "count" },
          { label: "Gross salary", value: totals.gross, of: "sum:gross" },
          { label: "Total TDS", value: totals.tdsTotal, of: "sum:tdsTotal" },
          { label: "PAN missing", value: String(rows.filter((r) => r.panStatus === "Missing").length), of: "count:panStatus=Missing" },
        ],
        filters: [
          { key: "panStatus", label: "PAN", values: ["Available", "Missing"] },
          { key: "tdsStatus", label: "TDS", values: ["Deducted", "Not deducted"] },
        ],
      };
    }

    case "salary-breakdown":
      return salaryBreakdown(ctx, { range: reportRange(params.from, params.to, { year, month }), groupBy: params.groupBy === "STRUCTURE" ? "STRUCTURE" : "DEPARTMENT", detail: Boolean(params.detail) });

    case "form-10":
      return form10(ctx, year, month);

    case "form-12":
      return form12(ctx);

    case "form-15":
      return form15(ctx, year);

    case "form-16-leave-book":
      return form16LeaveBook(ctx, year, params.employeeId);

    case "pf-statement": {
      const r = await pfEcr(ctx, year, month);
      const c = r.challan;
      return {
        title: `PF Statement ${r.period}`,
        filterNote: `${r.run.runNumber} · ${r.run.status.toLowerCase()}. Columns follow the EPFO ECR upload, in whole rupees: EPS is 8.33% of wages up to the statutory ceiling (₹${r.ceiling} at the month's end), the employer's EPF share is the rest of the employer contribution. Challan figures are an estimate with the usual charges (administration 0.5%, at least ₹500; EDLI 0.5%); the portal's own challan is final.`,
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "uan", label: "UAN" },
          { key: "name", label: "Member name" },
          { key: "grossWages", label: "Gross wages", type: "money" },
          { key: "epfWages", label: "EPF wages", type: "money" },
          { key: "epsWages", label: "EPS wages", type: "money" },
          { key: "edliWages", label: "EDLI wages", type: "money" },
          { key: "eeShare", label: "EPF contribution (EE)", type: "money" },
          { key: "epsShare", label: "EPS contribution", type: "money" },
          { key: "erShare", label: "EPF diff (ER)", type: "money" },
          { key: "ncpDays", label: "NCP days", type: "number" },
          { key: "refund", label: "Refund of advances", type: "money" },
          { key: "problem", label: "To correct" },
        ],
        rows: r.rows.map((row) => ({ ...row })),
        totals: sumColumns(r.rows as unknown as Record<string, unknown>[], ["grossWages", "epfWages", "epsWages", "edliWages", "eeShare", "epsShare", "erShare"]),
        summary: [
          { label: "Members", value: String(r.rows.length), of: "count" },
          { label: "A/c 1 EPF", value: c.account1.toFixed(2) },
          { label: "A/c 10 EPS", value: c.account10.toFixed(2) },
          { label: "A/c 2 Administration", value: c.account2.toFixed(2) },
          { label: "A/c 21 EDLI", value: c.account21.toFixed(2) },
          { label: "Challan total (estimate)", value: c.total.toFixed(2) },
        ],
        issues: r.issues,
        ecr: { ready: r.ready, failing: r.failing },
      };
    }

    case "esi-statement": {
      const { slips, run } = await liveRun(ctx, year, month);
      return esicReturn(ctx, year, month, slips, `${run.runNumber} · ${run.status.toLowerCase()}.`);
    }

    case "pt-return": {
      const { slips, run } = await liveRun(ctx, year, month);
      return ptReturn(ctx, year, month, slips, `${run.runNumber} · ${run.status.toLowerCase()}.`);
    }

    case "pf-left-employees":
      return pfLeftEmployees(ctx, year, month);
    case "pf-form-2":
      return pfForm2(ctx);
    case "pf-form-5":
      return pfForm5(ctx, year, month);
    case "pf-form-10c":
      return pfForm10c(ctx, year, Boolean(params.financial));
    case "pf-form-19":
      return pfForm19(ctx, year, Boolean(params.financial));
    case "pf-ledger":
      return pfLedger(ctx, year, params.employeeId);
    case "pf-summary":
      return pfSummary(ctx, year);
    case "pf-loan-register":
      return pfLoanRegister(ctx, year, Boolean(params.financial));
    case "pf-loan-outstanding":
      return pfLoanOutstanding(ctx);
    case "pf-loan-deduction":
      return pfLoanDeduction(ctx, year, month);
    case "pf-loan-bank-statement":
      return pfLoanBankStatement(ctx, year, Boolean(params.financial));
    case "esic-register":
      return esicRegister(ctx);
    case "advance-register":
      return advanceRegister(ctx, year, Boolean(params.financial));
    case "bonus-register":
      return bonusRegister(ctx, year);
    case "wage-employee-register":
      return employeeRegister(ctx, year, month);
    case "wages-register":
      return wagesRegister(ctx, year, month);
    case "deduction-register":
      return deductionRegister(ctx, year, month);
    case "overtime-register":
      return overtimeRegister(ctx, year, month);
    case "damage-loss-register":
      return damageLossRegister(ctx, year, Boolean(params.financial));
    case "wage-code-check":
      return wageCodeCheck(ctx, year, month);
    case "fines-register":
      return finesRegister(ctx, year, month);
    case "muster-roll":
      return musterRoll(ctx, year, month);
    case "pf-form-6a":
      return pfForm6a(ctx, year);
    case "pf-kyc":
      return pfKyc(ctx);
    case "pf-coverage":
      return pfCoverage(ctx, year, month);
    case "esi-company-summary":
      return esiCompanySummary(ctx, year, Boolean(params.financial));
    case "esi-coverage":
      return esiCoverage(ctx, year, month);
    case "esi-form-5":
      return esiForm5(ctx, year);
    case "pt-summary":
      return ptSummary(ctx, year, Boolean(params.financial));
    case "employee-salary-summary":
      return employeeSalarySummary(ctx, year, Boolean(params.financial));
    case "department-summary":
      return departmentSummary(ctx, year, month);
    case "company-monthwise-summary":
      return companyMonthwiseSummary(ctx, year, Boolean(params.financial));
    case "gender-summary":
      return genderSummary(ctx, year, month);
    case "ot-monthwise-summary":
      return overtimeMonthwise(ctx, year, Boolean(params.financial));
    case "birthday-report":
      return birthdayReport(ctx, year, month);
    case "join-left-report":
      return joinLeftReport(ctx, year, Boolean(params.financial));
    case "increment-report":
      return incrementReport(ctx, year, Boolean(params.financial));
    case "ctc-report":
      return ctcReport(ctx);
    case "leave-balance-register":
      return leaveBalanceRegister(ctx, year);
    case "form-24q":
      return form24q(ctx, year);
    case "tax-calculation-sheet":
      return taxCalculationSheet(ctx, year, params.employeeId);
    case "tax-projection":
      return taxProjection(ctx, year);
    case "tax-declaration":
      return taxDeclarationReport(ctx, year);

    case "bank-transfer": {
      const { run, slips } = await liveRun(ctx, year, month);
      const rows = slips
        .filter((s) => (s.employee?.paymentMode ?? "BANK") === "BANK" && d(s.netPay).gt(0))
        .map((s) => ({
          employeeCode: s.employee?.code ?? "",
          name: s.employee?.name ?? "",
          bankName: s.employee?.bankName ?? "",
          accountNumber: s.employee?.bankAccountNumber ?? "",
          ifsc: s.employee?.ifscCode ?? "",
          amount: money(s.netPay),
          narration: `Salary ${monthLabel(month, year)}`,
        }));
      const other = slips.filter((s) => (s.employee?.paymentMode ?? "BANK") !== "BANK");
      return {
        title: `Bank Transfer ${monthLabel(month, year)}`,
        filterNote: `${run.runNumber}. ${other.length} employee(s) paid by cash or cheque are not listed.`,
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Beneficiary" },
          { key: "bankName", label: "Bank" },
          { key: "accountNumber", label: "Account number" },
          { key: "ifsc", label: "IFSC" },
          { key: "amount", label: "Amount", type: "money" },
          { key: "narration", label: "Narration" },
        ],
        rows,
        totals: sumColumns(rows, ["amount"]),
      };
    }

    case "loans-outstanding": {
      const loans = await EmployeeLoan.find({ businessId: ctx.businessId, status: "ACTIVE" }).sort({ issueDate: 1 }).lean<AnyDoc[]>();
      const labels = await employeeLabels(ctx.businessId, loans.map((l) => l.employeeId));
      const rows = loans.map((l) => ({
        loanNumber: l.loanNumber,
        employeeCode: labels.get(String(l.employeeId))?.code ?? "",
        name: labels.get(String(l.employeeId))?.name ?? "",
        loanType: l.loanType,
        issueDate: fmtDate(l.issueDate),
        amount: money(l.amount),
        emiAmount: money(l.emiAmount),
        repaid: money(l.repaidAmount),
        outstanding: d(l.amount).minus(d(l.repaidAmount)).toFixed(2),
      }));
      return {
        title: "Loans Outstanding",
        columns: [
          { key: "loanNumber", label: "Loan" },
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "loanType", label: "Type" },
          { key: "issueDate", label: "Issued", type: "date" },
          { key: "amount", label: "Amount", type: "money" },
          { key: "emiAmount", label: "Instalment", type: "money" },
          { key: "repaid", label: "Recovered", type: "money" },
          { key: "outstanding", label: "Outstanding", type: "money" },
        ],
        rows,
        totals: sumColumns(rows, ["amount", "repaid", "outstanding"]),
      };
    }

    case "asset-register": {
      const LABEL: Record<string, string> = { AVAILABLE: "Available", ALLOCATED: "With employee", UNDER_REPAIR: "Under repair", LOST: "Lost", RETIRED: "Retired" };
      const rows = (await assetRegister(ctx)).map((r) => ({ ...r, assetStatus: LABEL[r.assetStatus] ?? r.assetStatus }));
      const count = (st: string) => String(rows.filter((r) => r.assetStatus === LABEL[st]).length);
      return {
        title: "Asset Register",
        columns: [
          { key: "assetTag", label: "Tag" },
          { key: "name", label: "Asset" },
          { key: "category", label: "Category" },
          { key: "serialNumber", label: "Serial no." },
          { key: "purchaseDate", label: "Purchased", type: "date" },
          { key: "value", label: "Value", type: "money" },
          { key: "condition", label: "Condition" },
          { key: "assetStatus", label: "Status" },
          { key: "heldBy", label: "Held by" },
          { key: "department", label: "Department" },
          { key: "since", label: "Since", type: "date" },
        ],
        rows,
        totals: sumColumns(rows, ["value"]),
        summary: [
          { label: "Assets", value: String(rows.length), of: "count" },
          { label: "With employees", value: count("ALLOCATED"), of: "count:assetStatus=With employee" },
          { label: "Available", value: count("AVAILABLE"), of: "count:assetStatus=Available" },
          { label: "Under repair", value: count("UNDER_REPAIR"), of: "count:assetStatus=Under repair" },
          { label: "Lost", value: count("LOST"), of: "count:assetStatus=Lost" },
        ],
      };
    }

    case "assets-with-employees": {
      const { items } = await listAllocations(ctx, { status: "ALLOCATED", page: 1, pageSize: 1 }, { all: true });
      const rows = items.map((r) => ({
        assetTag: r.assetTag,
        assetName: r.assetName,
        category: r.category,
        serialNumber: r.serialNumber,
        employeeCode: r.employeeCode,
        employeeName: r.employeeName,
        department: r.department,
        allocatedOn: r.allocatedOn,
        expectedReturnDate: r.expectedReturnDate ?? "",
        daysHeld: r.daysHeld,
        overdue: r.overdue ? "Overdue" : "",
        value: r.value,
      }));
      return {
        title: "Assets with Employees",
        columns: [
          { key: "assetTag", label: "Tag" },
          { key: "assetName", label: "Asset" },
          { key: "category", label: "Category" },
          { key: "serialNumber", label: "Serial no." },
          { key: "employeeCode", label: "Emp. code" },
          { key: "employeeName", label: "Employee" },
          { key: "department", label: "Department" },
          { key: "allocatedOn", label: "Allocated", type: "date" },
          { key: "expectedReturnDate", label: "Expected back", type: "date" },
          { key: "daysHeld", label: "Days held", type: "number" },
          { key: "overdue", label: "Overdue" },
          { key: "value", label: "Value", type: "money" },
        ],
        rows,
        totals: sumColumns(rows, ["value"]),
        summary: [
          { label: "Assets out", value: String(rows.length), of: "count" },
          { label: "Overdue", value: String(rows.filter((r) => r.overdue).length), of: "count:overdue" },
        ],
      };
    }

    case "asset-movement": {
      const p = reportPeriod(year, Boolean(params.financial));
      const { items } = await listAllocations(ctx, { status: "", from: dayKey(p.start), to: dayKey(p.end), page: 1, pageSize: 1 }, { all: true });
      const OUTCOME: Record<string, string> = { RETURNED: "Returned", DAMAGED: "Returned damaged", LOST: "Lost" };
      const rows = items.map((r) => ({
        allocationNumber: r.allocationNumber,
        assetTag: r.assetTag,
        assetName: r.assetName,
        employeeCode: r.employeeCode,
        employeeName: r.employeeName,
        allocatedOn: r.allocatedOn,
        conditionAtIssue: r.conditionAtIssue,
        returnedOn: r.returnedOn ?? "",
        outcome: r.outcome ? OUTCOME[r.outcome] ?? r.outcome : "With employee",
        conditionAtReturn: r.conditionAtReturn ?? "",
        daysHeld: r.daysHeld,
        recoveryAmount: r.recoveryAmount,
      }));
      return {
        title: `Asset Allocation & Returns ${p.label}`,
        filterNote: "Allocations made or returned in the period.",
        columns: [
          { key: "allocationNumber", label: "Allocation" },
          { key: "assetTag", label: "Tag" },
          { key: "assetName", label: "Asset" },
          { key: "employeeCode", label: "Emp. code" },
          { key: "employeeName", label: "Employee" },
          { key: "allocatedOn", label: "Allocated", type: "date" },
          { key: "conditionAtIssue", label: "Condition given" },
          { key: "returnedOn", label: "Returned", type: "date" },
          { key: "outcome", label: "Outcome" },
          { key: "conditionAtReturn", label: "Condition back" },
          { key: "daysHeld", label: "Days held", type: "number" },
          { key: "recoveryAmount", label: "To recover", type: "money" },
        ],
        rows,
        totals: sumColumns(rows, ["recoveryAmount"]),
        summary: [
          { label: "Allocated", value: String(rows.filter((r) => r.allocatedOn >= dayKey(p.start) && r.allocatedOn <= dayKey(p.end)).length) },
          { label: "Returned", value: String(rows.filter((r) => r.returnedOn && r.returnedOn >= dayKey(p.start) && r.returnedOn <= dayKey(p.end)).length) },
          { label: "Lost", value: String(rows.filter((r) => r.outcome === "Lost").length), of: "count:outcome=Lost" },
        ],
      };
    }

    case "exits": {
      const emps = await Employee.find({ businessId: ctx.businessId, deletedAt: null, dateOfExit: { $gte: new Date(Date.UTC(year, 0, 1)), $lte: new Date(Date.UTC(year, 11, 31)) } })
        .sort({ dateOfExit: 1 })
        .lean<AnyDoc[]>();
      const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
      const headcount = await Employee.countDocuments({ businessId: ctx.businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES } });
      const rows = emps.map((e) => ({
        employeeCode: e.employeeCode,
        name: e.name,
        department: labels.get(String(e._id))?.department ?? "",
        dateOfJoining: fmtDate(e.dateOfJoining),
        dateOfExit: fmtDate(e.dateOfExit),
        employmentStatus: e.employmentStatus,
        exitReason: e.exitReason ?? "",
      }));
      const rate = headcount + rows.length > 0 ? ((rows.length / ((headcount + rows.length) || 1)) * 100).toFixed(1) : "0.0";
      return {
        title: `Exits ${year}`,
        columns: [
          { key: "employeeCode", label: "Emp. code" },
          { key: "name", label: "Name" },
          { key: "department", label: "Department" },
          { key: "dateOfJoining", label: "Joined", type: "date" },
          { key: "dateOfExit", label: "Last day", type: "date" },
          { key: "employmentStatus", label: "Status" },
          { key: "exitReason", label: "Reason" },
        ],
        rows,
        summary: [
          { label: "Exits", value: String(rows.length), of: "count" },
          { label: "Attrition (approx.)", value: `${rate}%` },
        ],
      };
    }

    default:
      throw AppError.notFound("Report not found");
  }
}
