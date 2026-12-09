import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { Employee, Shift, ShiftRotation, ROTATION_SHIFT_FIELDS } from "@/models/hr";
import { toDay } from "./calendar";

/*
 * Shift Rotation (master `hr-shift-rotations`, added on the form or by Excel
 * import): an employee works shift 1, shift 2, … in turn, changing every N
 * days from the start date. Attendance reads it through loadCalendar() →
 * shiftFor(…, employeeId) → ruleOn(rule, day) in calendar.ts.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDoc = any;

const isId = (v: unknown) => v !== null && v !== undefined && v !== "" && Types.ObjectId.isValid(String(v));

/**
 * Checks a rotation before it is saved (form, and every row of an import's
 * preview): the employee and every chosen shift belong to this workspace and
 * are live, the shifts are active, and the end date is not before the start.
 */
export async function assertRotation(businessId: Types.ObjectId, input: Record<string, unknown>): Promise<void> {
  const issues: { path: string[]; message: string }[] = [];

  if (!isId(input.employeeId)) issues.push({ path: ["employeeId"], message: "Choose the employee" });
  else {
    const emp = await Employee.findOne({ _id: input.employeeId, businessId, deletedAt: null }, { _id: 1 }).lean<AnyDoc>();
    if (!emp) issues.push({ path: ["employeeId"], message: "That employee was not found" });
  }

  const slots = ROTATION_SHIFT_FIELDS.filter((f) => isId(input[f]));
  if (!isId(input.shift1Id)) issues.push({ path: ["shift1Id"], message: "Choose the first shift" });
  if (slots.length > 0) {
    const ids = [...new Set(slots.map((f) => String(input[f])))];
    const shifts = await Shift.find({ _id: { $in: ids }, businessId, deletedAt: null }, { name: 1, status: 1 }).lean<AnyDoc[]>();
    const byId = new Map(shifts.map((s) => [String(s._id), s]));
    for (const f of slots) {
      const s = byId.get(String(input[f]));
      if (!s) issues.push({ path: [f], message: "That shift was not found" });
      else if (s.status !== "ACTIVE") issues.push({ path: [f], message: `The shift "${s.name}" is inactive` });
    }
  }

  if (input.fromDate && input.toDate) {
    const from = toDay(input.fromDate instanceof Date ? input.fromDate : String(input.fromDate));
    const to = toDay(input.toDate instanceof Date ? input.toDate : String(input.toDate));
    if (to < from) issues.push({ path: ["toDate"], message: "The end date is before the start date" });
  }

  if (issues.length > 0) throw AppError.badRequest(issues[0].message, "VALIDATION_ERROR", issues);
}

/** Live rotations that use a shift in any slot (they stop it being deleted). */
export function rotationsUsingShift(businessId: Types.ObjectId, shiftId: unknown) {
  return ShiftRotation.countDocuments({ businessId, deletedAt: null, $or: ROTATION_SHIFT_FIELDS.map((f) => ({ [f]: shiftId })) });
}
