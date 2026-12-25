import Decimal from "decimal.js";
import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import {
  Employee,
  Attendance,
  LeaveApplication,
  LeaveType,
  ExpenseClaim,
  Payslip,
  HrDepartment,
  EMPLOYMENT_TYPES,
  GENDERS_HR,
} from "@/models/hr";
import { Branch } from "@/models/Branch";
import type { AuthContext } from "@/lib/auth/context";
import { toDay, dayKey, addDays } from "./calendar";
import { monthLabel } from "./payroll";
import type { AnyDoc } from "./common";

/**
 * The HR dashboard's graphical view: attendance, headcount, joiners and
 * exits, leave, departments, gender, employment type, payroll cost and
 * claims over a date range. Every figure is read from one set of employees
 * (the filters, and the user's own branches when they are branch-restricted),
 * so the charts agree with each other. Ranges up to 62 days are shown by day,
 * longer ones by month; payroll is always by month.
 */

const dateKey = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-mm-dd");
const id = z.string().trim().refine((v) => v === "" || Types.ObjectId.isValid(v), "Unknown record");

export const chartFiltersSchema = z
  .object({
    from: dateKey,
    to: dateKey,
    departmentId: id.optional().default(""),
    branchId: id.optional().default(""),
    employmentType: z.enum(["", ...EMPLOYMENT_TYPES]).optional().default(""),
    gender: z.enum(["", ...GENDERS_HR, "NOT_SET"]).optional().default(""),
  })
  .refine((f) => f.from <= f.to, { message: "The start date is after the end date", path: ["to"] });

export type ChartFilters = z.infer<typeof chartFiltersSchema>;

/** Longest range the charts accept (two years and a day). */
export const MAX_RANGE_DAYS = 731;
/** Ranges up to this many days are drawn day by day. */
export const DAILY_UP_TO = 62;

const d = (v: unknown) => new Decimal(v ? String(v) : "0");

export interface Bucket {
  key: string; // yyyy-mm-dd or yyyy-mm
  label: string;
  start: Date;
  end: Date;
}

/** The day or month buckets a range is drawn in. Pure. */
export function bucketsFor(from: Date, to: Date): { grain: "day" | "month"; buckets: Bucket[] } {
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (days <= DAILY_UP_TO) {
    const buckets: Bucket[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) {
      buckets.push({
        key: dayKey(day),
        label: `${day.getUTCDate()} ${monthLabel(day.getUTCMonth() + 1, day.getUTCFullYear()).slice(0, 3)}`,
        start: day,
        end: day,
      });
    }
    return { grain: "day", buckets };
  }
  const buckets: Bucket[] = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth() + 1;
  while (y < to.getUTCFullYear() || (y === to.getUTCFullYear() && m <= to.getUTCMonth() + 1)) {
    const first = new Date(Date.UTC(y, m - 1, 1));
    const last = new Date(Date.UTC(y, m, 0));
    buckets.push({
      key: `${y}-${String(m).padStart(2, "0")}`,
      label: `${monthLabel(m, y).slice(0, 3)} ${String(y).slice(2)}`,
      // The range cuts the first and last months.
      start: first < from ? from : first,
      end: last > to ? to : last,
    });
    m += 1;
    if (m === 13) {
      m = 1;
      y += 1;
    }
  }
  return { grain: "month", buckets };
}

/** Index of the bucket holding a day, or -1. */
function bucketIndex(buckets: Bucket[], day: Date): number {
  const t = day.getTime();
  for (let i = 0; i < buckets.length; i++) if (t >= buckets[i].start.getTime() && t <= buckets[i].end.getTime()) return i;
  return -1;
}

/** Was the employee on the rolls on this day? */
function onRolls(e: AnyDoc, day: Date): boolean {
  if (!e.dateOfJoining || toDay(e.dateOfJoining) > day) return false;
  return !e.dateOfExit || toDay(e.dateOfExit) >= day;
}

const TYPE_LABEL: Record<string, string> = {
  FULL_TIME: "Full time",
  PART_TIME: "Part time",
  CONTRACT: "Contract",
  INTERN: "Intern",
  CONSULTANT: "Consultant",
};
const GENDER_LABEL: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other", "": "Not set" };

/** Top `limit` groups by count; the rest fold into "Other". */
function topGroups(counts: Map<string, number>, limit: number): { name: string; count: number }[] {
  const sorted = [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit - 1).reduce((t, g) => t + g.count, 0);
  return [...sorted.slice(0, limit - 1), { name: "Other", count: rest }];
}

export async function hrDashboardCharts(ctx: AuthContext, filters: ChartFilters) {
  const from = toDay(filters.from);
  const to = toDay(filters.to);
  const span = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (span > MAX_RANGE_DAYS) throw AppError.badRequest("Choose a range of two years or less", "RANGE_TOO_LONG");

  const { grain, buckets } = bucketsFor(from, to);
  const businessId = ctx.businessId;

  // Who the charts are about: anyone on the rolls at some point in the range.
  const empQuery: Record<string, unknown> = {
    businessId,
    deletedAt: null,
    dateOfJoining: { $lte: to },
    $or: [{ dateOfExit: null }, { dateOfExit: { $gte: from } }],
  };
  if (filters.departmentId) empQuery.departmentId = new Types.ObjectId(filters.departmentId);
  if (filters.employmentType) empQuery.employmentType = filters.employmentType;
  if (filters.gender) empQuery.gender = filters.gender === "NOT_SET" ? "" : filters.gender;
  const restricted = !ctx.permissions.includes("*") && ctx.branchIds.length > 0;
  const allowedBranches = restricted ? ctx.branchIds.map(String) : null;
  if (filters.branchId) {
    if (allowedBranches && !allowedBranches.includes(filters.branchId)) throw AppError.forbidden("That branch is outside your access", "BRANCH_FORBIDDEN");
    empQuery.branchId = new Types.ObjectId(filters.branchId);
  } else if (allowedBranches) {
    empQuery.branchId = { $in: allowedBranches.map((b) => new Types.ObjectId(b)) };
  }

  const [emps, departments, branches, leaveTypes] = await Promise.all([
    Employee.find(empQuery, { departmentId: 1, branchId: 1, gender: 1, employmentType: 1, dateOfJoining: 1, dateOfExit: 1 }).lean<AnyDoc[]>(),
    HrDepartment.find({ businessId, deletedAt: null }, { name: 1 }).sort({ name: 1 }).lean<AnyDoc[]>(),
    Branch.find({ businessId, deletedAt: null, ...(allowedBranches ? { _id: { $in: allowedBranches.map((b) => new Types.ObjectId(b)) } } : {}) }, { name: 1 })
      .sort({ name: 1 })
      .lean<AnyDoc[]>(),
    LeaveType.find({ businessId }, { name: 1, code: 1 }).lean<AnyDoc[]>(),
  ]);
  const ids = emps.map((e) => e._id);
  const deptName = new Map(departments.map((x) => [String(x._id), x.name as string]));
  const typeName = new Map(leaveTypes.map((t) => [String(t._id), (t.name as string) || (t.code as string)]));

  const monthKeys = [...new Set(buckets.map((b) => b.key.slice(0, 7)))];
  const months = monthKeys.map((k) => ({ year: Number(k.slice(0, 4)), month: Number(k.slice(5, 7)) }));

  const [attendanceRows, leaves, claims, payslips] = await Promise.all([
    ids.length
      ? Attendance.aggregate<{ _id: { day: Date; status: string }; n: number }>([
          { $match: { businessId, employeeId: { $in: ids }, date: { $gte: from, $lte: to }, status: { $in: ["PRESENT", "ON_DUTY", "HALF_DAY", "LEAVE", "ABSENT"] } } },
          { $group: { _id: { day: "$date", status: "$status" }, n: { $sum: 1 } } },
        ])
      : [],
    ids.length
      ? LeaveApplication.find(
          { businessId, employeeId: { $in: ids }, status: { $in: ["APPROVED", "PENDING"] }, fromDate: { $lte: to }, toDate: { $gte: from } },
          { leaveTypeId: 1, fromDate: 1, toDate: 1, days: 1, status: 1 }
        ).lean<AnyDoc[]>()
      : [],
    ids.length
      ? ExpenseClaim.find({ businessId, employeeId: { $in: ids }, claimDate: { $gte: from, $lte: to }, status: { $ne: "CANCELLED" } }, { claimDate: 1, amount: 1, status: 1 }).lean<
          AnyDoc[]
        >()
      : [],
    ids.length && months.length
      ? Payslip.find(
          { businessId, employeeId: { $in: ids }, status: { $in: ["DRAFT", "APPROVED", "PAID"] }, $or: months.map((m) => ({ year: m.year, month: m.month })) },
          { year: 1, month: 1, grossEarnings: 1, netPay: 1 }
        ).lean<AnyDoc[]>()
      : [],
  ]);

  /* ---- attendance by day / month ---- */
  const zeros = () => buckets.map(() => 0);
  const attendance = { present: zeros(), halfDay: zeros(), leave: zeros(), absent: zeros() };
  for (const row of attendanceRows) {
    const i = bucketIndex(buckets, toDay(row._id.day));
    if (i < 0) continue;
    const s = row._id.status;
    if (s === "PRESENT" || s === "ON_DUTY") attendance.present[i] += row.n;
    else if (s === "HALF_DAY") attendance.halfDay[i] += row.n;
    else if (s === "LEAVE") attendance.leave[i] += row.n;
    else if (s === "ABSENT") attendance.absent[i] += row.n;
  }
  const sumOf = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
  const marked = sumOf(attendance.present) + sumOf(attendance.halfDay) + sumOf(attendance.leave) + sumOf(attendance.absent);
  const attendanceRate = marked ? new Decimal(sumOf(attendance.present)).plus(new Decimal(sumOf(attendance.halfDay)).div(2)).div(marked).times(100).toDecimalPlaces(1).toNumber() : null;

  /* ---- headcount, joiners and exits ---- */
  const headcount = buckets.map((b) => emps.filter((e) => onRolls(e, b.end)).length);
  const joiners = zeros();
  const exits = zeros();
  for (const e of emps) {
    const j = e.dateOfJoining ? bucketIndex(buckets, toDay(e.dateOfJoining)) : -1;
    if (j >= 0) joiners[j] += 1;
    const x = e.dateOfExit ? bucketIndex(buckets, toDay(e.dateOfExit)) : -1;
    if (x >= 0) exits[x] += 1;
  }

  /* ---- leave days by type (the part of each request inside the range) ---- */
  const leaveByType = new Map<string, { approved: number; pending: number }>();
  let approvedLeaveDays = 0;
  for (const l of leaves) {
    const lf = toDay(l.fromDate);
    const lt = toDay(l.toDate);
    const whole = Math.round((lt.getTime() - lf.getTime()) / 86_400_000) + 1;
    const inside = Math.round(((lt < to ? lt : to).getTime() - (lf > from ? lf : from).getTime()) / 86_400_000) + 1;
    // Days inside the range, never more than the request's own (half days, sandwich rule…).
    const days = inside >= whole ? Number(l.days) || 0 : Math.min(Number(l.days) || 0, inside);
    const name = typeName.get(String(l.leaveTypeId)) ?? "Other";
    const g = leaveByType.get(name) ?? { approved: 0, pending: 0 };
    if (l.status === "APPROVED") {
      g.approved += days;
      approvedLeaveDays += days;
    } else g.pending += days;
    leaveByType.set(name, g);
  }

  /* ---- who is on the rolls at the end of the range ---- */
  const atEnd = emps.filter((e) => onRolls(e, to));
  const byDept = new Map<string, number>();
  const byGender = new Map<string, number>();
  const byType = new Map<string, number>();
  for (const e of atEnd) {
    const dn = e.departmentId ? deptName.get(String(e.departmentId)) ?? "Unassigned" : "Unassigned";
    byDept.set(dn, (byDept.get(dn) ?? 0) + 1);
    const gn = GENDER_LABEL[e.gender ?? ""] ?? "Not set";
    byGender.set(gn, (byGender.get(gn) ?? 0) + 1);
    const tn = TYPE_LABEL[e.employmentType ?? "FULL_TIME"] ?? e.employmentType;
    byType.set(tn, (byType.get(tn) ?? 0) + 1);
  }

  /* ---- payroll cost by month (live payslips of these employees) ---- */
  const payroll = months.map((m) => ({ key: `${m.year}-${String(m.month).padStart(2, "0")}`, label: `${monthLabel(m.month, m.year).slice(0, 3)} ${String(m.year).slice(2)}`, gross: new Decimal(0), net: new Decimal(0), employees: 0 }));
  const payIndex = new Map(payroll.map((p, i) => [p.key, i]));
  for (const p of payslips) {
    const i = payIndex.get(`${p.year}-${String(p.month).padStart(2, "0")}`);
    if (i === undefined) continue;
    payroll[i].gross = payroll[i].gross.plus(d(p.grossEarnings));
    payroll[i].net = payroll[i].net.plus(d(p.netPay));
    payroll[i].employees += 1;
  }
  const payrollGross = payroll.reduce((t, p) => t.plus(p.gross), new Decimal(0));

  /* ---- claims by day / month ---- */
  const claimSums = { approved: buckets.map(() => new Decimal(0)), pending: buckets.map(() => new Decimal(0)), rejected: buckets.map(() => new Decimal(0)) };
  for (const c of claims) {
    const i = bucketIndex(buckets, toDay(c.claimDate));
    if (i < 0) continue;
    const group = c.status === "PENDING" ? "pending" : c.status === "REJECTED" ? "rejected" : "approved";
    claimSums[group][i] = claimSums[group][i].plus(d(c.amount));
  }
  const money = (xs: Decimal[]) => xs.map((x) => x.toFixed(2));
  const claimsApproved = claimSums.approved.reduce((t, x) => t.plus(x), new Decimal(0));

  return {
    range: { from: dayKey(from), to: dayKey(to), days: span },
    grain,
    buckets: buckets.map((b) => ({ key: b.key, label: b.label })),
    kpis: {
      headcount: atEnd.length,
      joiners: sumOf(joiners),
      exits: sumOf(exits),
      attendanceRate,
      markedDays: marked,
      approvedLeaveDays,
      payrollGross: payrollGross.toFixed(2),
      claimsApproved: claimsApproved.toFixed(2),
    },
    attendance,
    headcount,
    joiners,
    exits,
    leaveByType: [...leaveByType.entries()]
      .map(([name, g]) => ({ name, approved: g.approved, pending: g.pending }))
      .sort((a, b) => b.approved + b.pending - (a.approved + a.pending) || a.name.localeCompare(b.name)),
    departments: topGroups(byDept, 10),
    gender: topGroups(byGender, 4),
    employmentTypes: topGroups(byType, 5),
    payroll: payroll.map((p) => ({ key: p.key, label: p.label, gross: p.gross.toFixed(2), net: p.net.toFixed(2), employees: p.employees })),
    claims: { approved: money(claimSums.approved), pending: money(claimSums.pending), rejected: money(claimSums.rejected) },
    options: {
      departments: departments.map((x) => ({ id: String(x._id), name: x.name as string })),
      branches: branches.map((x) => ({ id: String(x._id), name: x.name as string })),
    },
  };
}

export type HrDashboardCharts = Awaited<ReturnType<typeof hrDashboardCharts>>;
