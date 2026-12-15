import { LeaveApplication, LeaveType } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import { toDay, dayKey, dayKind, eachDay, monthRange, loadCalendar, shiftFor, holidaysFor, weekdayName, employeesDuring } from "./calendar";
import { employeeLabels, type AnyDoc } from "./common";
import { monthLabel } from "./payroll";
import type { HrReportPayload } from "./reportCatalog";
import { dayColumn, leaveCellText, NO_DEPARTMENT, type LeaveCalendarMonth, type LeaveDay } from "./leaveCalendarView";

/**
 * Who is on leave on which day of a month, per employee. Approved and pending
 * requests count, on the employee's own working days only (the days a leave
 * request uses up), so weekly offs and holidays inside a leave stay blank.
 */
async function leaveMonth(ctx: AuthContext, year: number, month: number) {
  const { businessId } = ctx;
  const { start, end } = monthRange(year, month);
  const days = eachDay(start, end);
  const emps = await employeesDuring(businessId, start, end);
  const [cal, labels, apps, types] = await Promise.all([
    loadCalendar(businessId, start, end),
    employeeLabels(businessId, emps.map((e) => e._id)),
    LeaveApplication.find(
      { businessId, employeeId: { $in: emps.map((e) => e._id) }, status: { $in: ["APPROVED", "PENDING"] }, fromDate: { $lte: end }, toDate: { $gte: start } },
      { employeeId: 1, leaveTypeId: 1, fromDate: 1, toDate: 1, halfDay: 1, leaveHalf: 1, status: 1, leaveNumber: 1 }
    ).lean<AnyDoc[]>(),
    LeaveType.find({ businessId }, { code: 1, name: 1 }).lean<AnyDoc[]>(),
  ]);
  const typeOf = new Map(types.map((t) => [String(t._id), t]));
  const appsOf = new Map<string, AnyDoc[]>();
  for (const a of apps) {
    const k = String(a.employeeId);
    appsOf.set(k, [...(appsOf.get(k) ?? []), a]);
  }

  const rows = emps.map((e) => {
    const shift = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id);
    const joined = toDay(e.dateOfJoining);
    const exited = e.dateOfExit ? toDay(e.dateOfExit) : null;
    const own = appsOf.get(String(e._id)) ?? [];
    const leave: Record<string, LeaveDay> = {};
    const rest: Record<string, "H" | "WO"> = {};
    for (const d of days) {
      if (d < joined || (exited && d > exited)) continue;
      const kind = dayKind(cal, shift, d);
      if (kind !== "WORKING") {
        rest[dayKey(d)] = kind === "HOLIDAY" ? "H" : "WO";
        continue;
      }
      const a = own.find((x) => toDay(x.fromDate) <= d && toDay(x.toDate) >= d);
      if (!a) continue;
      const type = typeOf.get(String(a.leaveTypeId));
      leave[dayKey(d)] = { code: type?.code ?? "Leave", name: type?.name ?? "Leave", half: Boolean(a.halfDay), halfOff: a.halfDay ? ((a.leaveHalf as "FIRST" | "SECOND" | "") ?? "") : "", pending: a.status === "PENDING", leaveNumber: a.leaveNumber };
    }
    const label = labels.get(String(e._id));
    return { employeeId: String(e._id), employeeCode: e.employeeCode as string, name: e.name as string, department: label?.department ?? "", leave, rest };
  });
  return { days, cal, rows };
}

const sumDays = (leave: Record<string, LeaveDay>, pending: boolean) => Object.values(leave).reduce((t, l) => t + (l.pending === pending ? (l.half ? 0.5 : 1) : 0), 0);

/** The HR dashboard's calendar: the month's days and everyone with leave in it. */
export async function leaveCalendarMonth(ctx: AuthContext, year: number, month: number): Promise<LeaveCalendarMonth> {
  const { days, cal, rows } = await leaveMonth(ctx, year, month);
  // Shading follows the default shift and holiday calendar; each person's leave follows their own.
  const holidays = holidaysFor(cal);
  return {
    year,
    month,
    days: days.map((d) => ({ date: dayKey(d), holiday: holidays.get(dayKey(d)) ?? null, weeklyOff: cal.defaultShift.weeklyOffs.includes(weekdayName(d)) })),
    departments: [...new Set(rows.map((r) => r.department || NO_DEPARTMENT))].sort((a, b) => a.localeCompare(b)),
    people: rows
      .filter((r) => Object.keys(r.leave).length > 0)
      .map((r) => ({ employeeId: r.employeeId, name: r.name, department: r.department || NO_DEPARTMENT, leave: r.leave })),
  };
}

/** The Leave calendar report: one row per employee, one column per day, department by department. */
export async function leaveCalendarReport(ctx: AuthContext, year: number, month: number): Promise<HrReportPayload> {
  const { days, rows: list } = await leaveMonth(ctx, year, month);
  const rows = list
    .map((r) => {
      const leaveDays = sumDays(r.leave, false);
      const pendingDays = sumDays(r.leave, true);
      return {
        employeeId: r.employeeId,
        employeeCode: r.employeeCode,
        name: r.name,
        department: r.department || NO_DEPARTMENT,
        ...Object.fromEntries(days.map((d) => [dayColumn(dayKey(d)), r.leave[dayKey(d)] ? leaveCellText(r.leave[dayKey(d)]) : r.rest[dayKey(d)] ?? ""])),
        leaveDays,
        pendingDays,
        hasLeave: leaveDays + pendingDays > 0 ? "Yes" : "No",
        /** For the screen's badges and counts; not a column, so not exported. */
        leave: r.leave,
      };
    })
    .sort((a, b) => a.department.localeCompare(b.department) || a.employeeCode.localeCompare(b.employeeCode));
  return {
    title: `Leave Calendar ${monthLabel(month, year)}`,
    filterNote: "Each day shows the leave type's code; ½ = half day, ? = waiting for approval, H = holiday, WO = weekly off.",
    columns: [
      { key: "employeeCode", label: "Emp. code" },
      { key: "name", label: "Name" },
      { key: "department", label: "Department" },
      ...days.map((d) => ({ key: dayColumn(dayKey(d)), label: String(d.getUTCDate()) })),
      { key: "leaveDays", label: "Leave days", type: "number" },
      { key: "pendingDays", label: "Pending days", type: "number" },
    ],
    rows,
    totals: { leaveDays: String(rows.reduce((t, r) => t + r.leaveDays, 0)), pendingDays: String(rows.reduce((t, r) => t + r.pendingDays, 0)) },
    filters: [{ key: "hasLeave", label: "On leave this month" }],
    summary: [
      { label: "Employees", value: String(rows.length), of: "count" },
      { label: "People with leave", value: String(rows.filter((r) => r.hasLeave === "Yes").length), of: "count:hasLeave=Yes" },
      { label: "Leave days", value: String(rows.reduce((t, r) => t + r.leaveDays, 0)), of: "sum:leaveDays" },
      { label: "Pending days", value: String(rows.reduce((t, r) => t + r.pendingDays, 0)), of: "sum:pendingDays" },
    ],
  };
}
