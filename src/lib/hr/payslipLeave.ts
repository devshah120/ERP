import type { Types } from "mongoose";
import { Attendance, Employee, LeaveApplication, LeaveType } from "@/models/hr";
import { balancesFor } from "./leave";
import { monthRange } from "./calendar";
import type { AnyDoc } from "./common";

/*
 * The "Leave details" table of a payslip: for each of the employee's leave
 * types, what was left at the start of the month, what was credited in it, what
 * was taken and what is left. Only leave types: weekly offs and holidays are not
 * leave (approved leave is written on working days only), and the payslip's
 * attendance line already counts them.
 *
 * Leave is granted by the calendar year, so the year's days (and what was
 * carried forward) arrive in January, or in the joining month for someone who
 * joined during the year. Days taken are counted from the attendance rows that
 * approved leave writes, so a leave running over two months is split correctly.
 */

export interface PayslipLeaveLine {
  code: string;
  name: string;
  /** null = not applicable (unpaid leave and withdrawn types have no balance). */
  opening: number | null;
  credited: number | null;
  availed: number;
  balance: number | null;
}

export interface PayslipLeaveSubject {
  employeeId: unknown;
}

/** Leave details for each employee's payslip of one month, by employee id. */
export async function payslipLeaveDetails(businessId: Types.ObjectId, year: number, month: number, subjects: PayslipLeaveSubject[]): Promise<Map<string, PayslipLeaveLine[]>> {
  const out = new Map<string, PayslipLeaveLine[]>();
  if (subjects.length === 0) return out;
  const ids = subjects.map((s) => s.employeeId as Types.ObjectId);
  const { start, end } = monthRange(year, month);
  const yearStart = new Date(Date.UTC(year, 0, 1));

  const [balances, rows, emps] = await Promise.all([
    balancesFor(businessId, ids, year),
    Attendance.find({ businessId, employeeId: { $in: ids }, date: { $gte: yearStart, $lte: end }, leaveApplicationId: { $ne: null } }, { employeeId: 1, date: 1, status: 1, leaveApplicationId: 1 }).lean<AnyDoc[]>(),
    Employee.find({ businessId, _id: { $in: ids } }, { dateOfJoining: 1 }).lean<AnyDoc[]>(),
  ]);
  const apps = await LeaveApplication.find({ businessId, _id: { $in: rows.map((r) => r.leaveApplicationId) } }, { leaveTypeId: 1 }).lean<AnyDoc[]>();
  const typeOf = new Map(apps.map((a) => [String(a._id), String(a.leaveTypeId)]));
  // Balances cover active leave types only; leave already taken under one made inactive since must still show.
  const retired = await LeaveType.find({ businessId, _id: { $in: [...new Set(typeOf.values())] }, $or: [{ deletedAt: { $ne: null } }, { status: { $ne: "ACTIVE" } }] }, { code: 1, name: 1 }).lean<AnyDoc[]>();
  const joinedOn = new Map(emps.map((e) => [String(e._id), e.dateOfJoining as Date | undefined]));

  // Days taken per employee and leave type: earlier in the year, and in this month.
  const before = new Map<string, number>();
  const during = new Map<string, number>();
  for (const r of rows) {
    const type = typeOf.get(String(r.leaveApplicationId));
    if (!type) continue;
    const key = `${r.employeeId}:${type}`;
    const bucket = r.date < start ? before : during;
    bucket.set(key, (bucket.get(key) ?? 0) + (r.status === "HALF_DAY" ? 0.5 : 1));
  }

  for (const s of subjects) {
    const id = String(s.employeeId);
    const joined = joinedOn.get(id);
    const firstMonth = joined && joined.getUTCFullYear() === year ? joined.getUTCMonth() + 1 : 1;
    const lines: PayslipLeaveLine[] = [];
    for (const b of balances.get(id) ?? []) {
      const taken = during.get(`${id}:${b.leaveTypeId}`) ?? 0;
      const takenBefore = before.get(`${id}:${b.leaveTypeId}`) ?? 0;
      if (!b.isPaid) {
        // Unpaid leave has no balance; it is listed only when taken.
        if (taken > 0) lines.push({ code: b.code, name: b.name, opening: null, credited: null, availed: taken, balance: null });
        continue;
      }
      if (b.allocated + b.carriedForward === 0 && taken === 0 && takenBefore === 0) continue;
      const grantedNow = month === firstMonth;
      const granted = month >= firstMonth;
      const opening = grantedNow ? b.carriedForward : granted ? b.allocated + b.carriedForward - takenBefore : 0;
      const credited = grantedNow ? b.allocated : 0;
      lines.push({ code: b.code, name: b.name, opening, credited, availed: taken, balance: opening + credited - taken });
    }
    for (const t of retired) {
      const taken = during.get(`${id}:${t._id}`) ?? 0;
      if (taken > 0) lines.push({ code: t.code, name: t.name, opening: null, credited: null, availed: taken, balance: null });
    }
    out.set(id, lines);
  }
  return out;
}
