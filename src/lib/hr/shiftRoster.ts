import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { Employee, Shift, ShiftRosterDay } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import { holdForApproval, approvalFingerprint } from "@/lib/approvals/service";
import { addDays, dayKey, dayKind, eachDay, employedDuringFilter, loadCalendar, ruleOn, shiftFor, toDay, type ShiftRule } from "./calendar";
import type { ApprovedRun } from "./attendance";
import { monthLocks, monthsOf, type MonthLocks } from "./payrollLocks";
import { employeeLabels, escapeRegex, objectId, pageQuery, type AnyDoc } from "./common";

/*
 * Day-wise Shift Roster (/hr/shifts/roster): for each employee and day, the
 * shift worked or WO (weekly off), and where they work. A roster day outranks
 * shift rotations and the employee's own shift (ruleOn() in calendar.ts), so
 * attendance, late marks, leave days and payroll all follow it. Days in a
 * month whose payroll is approved or paid can't be changed.
 */

/** The longest span the grid shows at once. */
export const ROSTER_MAX_DAYS = 31;

const dateString = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

export const rosterQuerySchema = z.object({
  from: dateString,
  days: z.coerce.number().int().min(1).max(ROSTER_MAX_DAYS).default(7),
  query: z.string().trim().max(100).optional(),
  departmentId: z.string().trim().regex(/^([a-f\d]{24})?$/i).optional(),
  ...pageQuery,
});

const rosterChange = z
  .object({
    employeeId: objectId,
    date: dateString,
    /** null = the usual shift (rotation or the employee's own). */
    shiftId: objectId.nullable().default(null),
    weeklyOff: z.boolean().default(false),
    workLocation: z.string().trim().max(100).default(""),
  })
  .refine((c) => !(c.weeklyOff && c.shiftId), { message: "A day is either a weekly off or a shift, not both", path: ["shiftId"] });

export const rosterSaveSchema = z.object({
  changes: z.array(rosterChange).min(1, "Nothing to save").max(10000),
});

export type RosterChange = z.infer<typeof rosterChange>;

const timing = (s: { startTime: string; endTime: string }) => `${s.startTime}–${s.endTime}`;

/** What a day would be without the roster: the rotation's or own shift, and whether it's off. */
function usualDay(rule: ShiftRule, cal: Awaited<ReturnType<typeof loadCalendar>>, d: Date) {
  const plain: ShiftRule = { ...rule, roster: undefined };
  const kind = dayKind(cal, plain, d);
  const s = ruleOn(plain, d);
  return { shiftId: s.id || null, shiftName: s.name, timing: timing(s), weeklyOff: kind === "WEEKLY_OFF", rotation: Boolean(rule.rotations?.some((r) => r.from <= d && (!r.to || d <= r.to))) };
}

/** The grid: employees on the rolls in the span, each day's usual shift and its roster entry. */
export async function shiftRoster(ctx: AuthContext, params: z.infer<typeof rosterQuerySchema>) {
  const start = toDay(params.from);
  const end = addDays(start, params.days - 1);
  const days = eachDay(start, end);

  const filter: Record<string, unknown> = employedDuringFilter(ctx.businessId, start, end);
  if (params.departmentId) filter.departmentId = new Types.ObjectId(params.departmentId);
  if (params.query) {
    const rx = { $regex: escapeRegex(params.query), $options: "i" };
    filter.$and = [{ $or: [{ name: rx }, { employeeCode: rx }, { workLocation: rx }] }];
  }

  const [emps, total, shifts, cal, locations, locks] = await Promise.all([
    Employee.find(filter, { employeeCode: 1, name: 1, shiftId: 1, holidayCalendarId: 1, workLocation: 1, dateOfJoining: 1, dateOfExit: 1 })
      .sort({ employeeCode: 1 })
      .skip((params.page - 1) * params.pageSize)
      .limit(params.pageSize)
      .lean<AnyDoc[]>(),
    Employee.countDocuments(filter),
    Shift.find({ businessId: ctx.businessId, deletedAt: null }, { name: 1, startTime: 1, endTime: 1, status: 1, isDefault: 1 }).sort({ name: 1 }).lean<AnyDoc[]>(),
    loadCalendar(ctx.businessId, start, end),
    Employee.distinct("workLocation", { businessId: ctx.businessId, deletedAt: null }),
    locksByMonth(ctx.businessId, days),
  ]);
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  // Employees whose payroll for a month is approved (department-wise payroll locks some only).
  const cellLocked = (empId: unknown, d: Date) => Boolean(locks.get(monthOf(d))?.isLocked(empId));
  const rosterLocations = await ShiftRosterDay.distinct("workLocation", { businessId: ctx.businessId });

  return {
    from: dayKey(start),
    to: dayKey(end),
    days: days.map((d) => ({ date: dayKey(d), weekday: d.getUTCDay(), locked: wholeMonthLocked(locks.get(monthOf(d))) })),
    shifts: shifts.map((s) => ({ id: String(s._id), name: s.name as string, timing: timing(s), active: s.status === "ACTIVE", isDefault: Boolean(s.isDefault) })),
    locations: [...new Set([...locations, ...rosterLocations].map((l) => String(l ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    total,
    rows: emps.map((e) => {
      const rule = shiftFor(cal, e.shiftId, e.holidayCalendarId, e._id);
      const set = cal.roster?.get(String(e._id));
      const joined = toDay(e.dateOfJoining);
      const exited = e.dateOfExit ? toDay(e.dateOfExit) : null;
      return {
        id: String(e._id),
        code: e.employeeCode as string,
        name: e.name as string,
        department: labels.get(String(e._id))?.department ?? "",
        location: (e.workLocation as string) ?? "",
        cells: days.map((d) => {
          const key = dayKey(d);
          const r = set?.get(key);
          return {
            date: key,
            employed: d >= joined && (!exited || d <= exited),
            locked: cellLocked(e._id, d),
            holiday: (rule.holidays ?? cal.holidays).get(key) ?? null,
            usual: usualDay(rule, cal, d),
            roster: r ? { shiftId: r.shiftId, weeklyOff: r.weeklyOff, workLocation: r.workLocation } : null,
          };
        }),
      };
    }),
  };
}

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`;

/** The payroll locks of the days' months, by "2026-12" style key. */
async function locksByMonth(businessId: Types.ObjectId, days: Date[]): Promise<Map<string, MonthLocks>> {
  const all = await Promise.all(monthsOf(days).map((m) => monthLocks(businessId, m.year, m.month)));
  return new Map(all.map((l) => [`${l.year}-${l.month}`, l]));
}

/** Months locked for everyone: an approved run for all departments and no draft run left. */
function wholeMonthLocked(locks: MonthLocks | undefined): boolean {
  return Boolean(locks?.wholeRun) && !locks!.runs.some((r) => r.status === "DRAFT");
}

/**
 * Saves changed roster days. A change with no shift, no weekly off and no
 * location puts the day back on the usual shift (its row is removed). The
 * employee must be on the rolls that day, the shift live and active, and the
 * month's payroll not yet approved.
 */
export async function saveShiftRoster(ctx: AuthContext, input: z.infer<typeof rosterSaveSchema>, opts: ApprovedRun = {}) {
  const changes = input.changes.map((c) => ({ ...c, day: toDay(c.date) }));
  const seen = new Set<string>();
  for (const c of changes) {
    const k = `${c.employeeId}:${c.date}`;
    if (seen.has(k)) throw AppError.badRequest("A day is listed twice for the same employee", "DUPLICATE_DAY");
    seen.add(k);
  }

  const empIds = [...new Set(changes.map((c) => c.employeeId))].map((id) => new Types.ObjectId(id));
  const shiftIds = [...new Set(changes.map((c) => c.shiftId).filter((v): v is string => Boolean(v)))].map((id) => new Types.ObjectId(id));
  const [emps, shifts] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, _id: { $in: empIds }, deletedAt: null }, { employeeCode: 1, name: 1, dateOfJoining: 1, dateOfExit: 1 }).lean<AnyDoc[]>(),
    Shift.find({ businessId: ctx.businessId, _id: { $in: shiftIds }, deletedAt: null }, { name: 1, status: 1 }).lean<AnyDoc[]>(),
  ]);
  const empById = new Map(emps.map((e) => [String(e._id), e]));
  const shiftById = new Map(shifts.map((s) => [String(s._id), s]));
  for (const c of changes) {
    const emp = empById.get(c.employeeId);
    if (!emp) throw AppError.badRequest("Some of these employees were not found; reload the page", "NOT_FOUND");
    const joined = toDay(emp.dateOfJoining);
    const exited = emp.dateOfExit ? toDay(emp.dateOfExit) : null;
    if (c.day < joined || (exited && c.day > exited)) throw AppError.badRequest(`${emp.employeeCode} ${emp.name} was not on the rolls on ${c.date}`, "EMPLOYEE_NOT_EMPLOYED");
    if (c.shiftId) {
      const s = shiftById.get(c.shiftId);
      if (!s) throw AppError.badRequest("That shift was not found; reload the page", "SHIFT_NOT_FOUND");
      if (s.status !== "ACTIVE") throw AppError.badRequest(`The shift "${s.name}" is inactive`, "SHIFT_INACTIVE");
    }
  }
  // Locked per employee and month: payroll can be approved department by department.
  const locks = await locksByMonth(ctx.businessId, changes.map((c) => c.day));
  const hit = changes.find((c) => locks.get(monthOf(c.day))?.isLocked(c.employeeId));
  if (hit) {
    const emp = empById.get(hit.employeeId);
    throw AppError.badRequest(`Payroll for ${monthOf(hit.day)} is already approved for ${emp?.employeeCode ?? ""} ${emp?.name ?? ""}, so their roster for that month is locked.`, "PAYROLL_LOCKED");
  }

  const sorted = changes.map((c) => c.day).sort((a, b) => a.getTime() - b.getTime());
  const span = `${dayKey(sorted[0])} to ${dayKey(sorted[sorted.length - 1])}`;
  if (!opts.approved) {
    const who = emps.slice(0, 10).map((e) => `${e.employeeCode} ${e.name}`).join(", ") + (emps.length > 10 ? ` and ${emps.length - 10} more` : "");
    const offs = changes.filter((c) => c.weeklyOff).length;
    const onShift = changes.filter((c) => c.shiftId).length;
    const held = await holdForApproval(ctx, {
      document: "hr-shift-roster",
      targetKey: `shift-roster:${approvalFingerprint(changes.map((c) => `${c.employeeId}:${c.date}`).sort())}`,
      summary: `Shift roster: ${changes.length} day(s) for ${emps.length} employee(s), ${span}`,
      details: [
        { label: "Days", value: span },
        { label: "Employees", value: who },
        { label: "On a chosen shift", value: String(onShift) },
        { label: "Weekly off", value: String(offs) },
        { label: "Back to usual shift", value: String(changes.length - onShift - offs) },
      ],
      employeeId: emps.length === 1 ? emps[0]._id : null,
      payload: input,
    });
    if (held) return held;
  }

  const ops = changes.map((c) => {
    const key = { businessId: ctx.businessId, employeeId: new Types.ObjectId(c.employeeId), date: c.day };
    if (!c.shiftId && !c.weeklyOff && !c.workLocation) return { deleteOne: { filter: key } };
    return {
      updateOne: {
        filter: key,
        update: {
          $set: { shiftId: c.shiftId ? new Types.ObjectId(c.shiftId) : null, weeklyOff: c.weeklyOff, workLocation: c.workLocation, updatedBy: ctx.userId },
          $setOnInsert: { createdBy: ctx.userId },
        },
        upsert: true,
      },
    };
  });
  await ShiftRosterDay.bulkWrite(ops, { ordered: true });
  const cleared = ops.filter((o) => "deleteOne" in o).length;

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.shift-roster",
    documentType: "ShiftRosterDay",
    newValue: { days: span, employees: emps.length, saved: changes.length - cleared, cleared },
    reason: "Day-wise shift roster saved",
  });
  return { saved: changes.length - cleared, cleared };
}

/** Roster days that use a shift (they stop it being deleted). */
export function rosterDaysUsingShift(businessId: Types.ObjectId, shiftId: unknown) {
  return ShiftRosterDay.countDocuments({ businessId, shiftId });
}
