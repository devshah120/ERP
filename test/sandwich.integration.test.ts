import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";
import { summarizeMonth } from "@/lib/hr/attendance";
import { eachDay, monthRange, toDay, type HrCalendar, type ShiftRule } from "@/lib/hr/calendar";
import { offRuns, sandwichedLeaveDays } from "@/lib/hr/sandwich";
import { paidOffDays, offTermsOf, type LabourOffDay } from "@/lib/hr/labourSandwich";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

/*
 * The sandwich rule: weekly offs / holidays inside a leave request count as leave, between two absences
 * they are loss of pay (employees), and a contractor's paid weekly offs are withheld when the days
 * around them were not worked (contract labour).
 */

const shift: ShiftRule = { id: "s", name: "General", startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 9, weeklyOffs: ["SUNDAY"] };
// November 2026: the 1st is a Sunday; Sundays 1, 8, 15, 22, 29. A holiday on Monday the 16th.
const cal: HrCalendar = { holidays: new Map([["2026-11-16", "Bhai Dooj"]]), shifts: new Map([["s", shift]]), defaultShift: shift };
const NOV = eachDay(monthRange(2026, 11).start, monthRange(2026, 11).end);
const emp = { dateOfJoining: toDay("2020-01-01"), shiftId: "s" };
const BOTH = { sandwich: { weeklyOffs: true, holidays: true } };
const absent = (...days: string[]) => new Map(days.map((d) => [d, { status: "ABSENT" }]));

describe("Sandwich rule: the pure rules", () => {
  it("finds runs of off days and the day on either side", () => {
    expect(offRuns(["ABSENT", "OFF", "OFF", "ABSENT", "OTHER", "OFF"])).toEqual([
      { from: 1, to: 2, before: "ABSENT", after: "ABSENT" },
      { from: 5, to: 5, before: "OTHER", after: null },
    ]);
  });

  it("leave: only the off days between the request's first and last working day", () => {
    const k = (kind: "WORKING" | "WEEKLY_OFF" | "HOLIDAY") => ({ kind });
    // Fri, Sat (off), Sun (off), Mon → the two off days.
    expect(sandwichedLeaveDays([k("WORKING"), k("WEEKLY_OFF"), k("WEEKLY_OFF"), k("WORKING")], { weeklyOffs: true, holidays: true })).toHaveLength(2);
    // Starting or ending on an off day adds nothing; holidays left out of the rule stay out.
    expect(sandwichedLeaveDays([k("WEEKLY_OFF"), k("WORKING"), k("WORKING"), k("WEEKLY_OFF")], { weeklyOffs: true, holidays: true })).toHaveLength(0);
    expect(sandwichedLeaveDays([k("WORKING"), k("HOLIDAY"), k("WEEKLY_OFF"), k("WORKING")], { weeklyOffs: true, holidays: false })).toHaveLength(1);
  });

  it("absence: a weekly off between two absences is loss of pay, marked SW", () => {
    const { codes, summary } = summarizeMonth(emp, cal, NOV, absent("2026-11-07", "2026-11-09"), 0, BOTH);
    expect(codes[7]).toBe("SW");
    expect(summary).toMatchObject({ absent: 2, sandwichDays: 1, lopDays: 3, weeklyOffs: 5 });
    // Off without the rule, or with an absence on one side only.
    expect(summarizeMonth(emp, cal, NOV, absent("2026-11-07", "2026-11-09")).summary.lopDays).toBe(2);
    expect(summarizeMonth(emp, cal, NOV, absent("2026-11-07"), 0, BOTH).summary.sandwichDays).toBe(0);
    // Unpaid leave counts like an absence; a holiday next to the weekly off is sandwiched too (Sat 14 … Tue 17).
    const run = new Map<string, { status: string; leaveIsPaid?: boolean; leaveApplicationId?: unknown }>([
      ["2026-11-14", { status: "LEAVE", leaveIsPaid: false, leaveApplicationId: "x" }],
      ["2026-11-17", { status: "ABSENT" }],
    ]);
    expect(summarizeMonth(emp, cal, NOV, run, 0, BOTH).summary.sandwichDays).toBe(2);
    expect(summarizeMonth(emp, cal, NOV, run, 0, { sandwich: { weeklyOffs: true, holidays: false } }).summary.sandwichDays).toBe(1);
    // Present, paid leave or unmarked on a side keeps the off days paid.
    const paidSide = new Map([["2026-11-07", { status: "ABSENT" }], ["2026-11-09", { status: "LEAVE", leaveIsPaid: true, leaveApplicationId: "x" }]]);
    expect(summarizeMonth(emp, cal, NOV, paidSide, 0, BOTH).summary.sandwichDays).toBe(0);
  });

  it("looks back into the month before for a run at the start, never ahead past the month's end", () => {
    // Sunday 1 Nov: absent on Saturday 31 Oct (loaded with the week before) and Monday 2 Nov.
    const withLead = absent("2026-10-31", "2026-11-02");
    expect(summarizeMonth(emp, cal, NOV, withLead, 0, BOTH).summary.sandwichDays).toBe(1);
    expect(summarizeMonth(emp, cal, NOV, absent("2026-11-02"), 0, BOTH).summary.sandwichDays).toBe(0);
    // Sunday 29, absent on 28 and 30: both inside the month.
    expect(summarizeMonth(emp, cal, NOV, absent("2026-11-28", "2026-11-30"), 0, BOTH).summary.sandwichDays).toBe(1);
  });

  it("contract labour: paid weekly offs, withheld by the contractor's sandwich rule", () => {
    const day = (kind: LabourOffDay["kind"], status?: string): LabourOffDay => ({ kind, onRolls: true, future: false, record: status ? { status, contractorId: "c" } : null });
    // Mon present, Sat absent, Sun off, Mon absent, Tue present, Sun off (end).
    const days = [day("WORKING", "PRESENT"), day("WORKING", "ABSENT"), day("WEEKLY_OFF"), day("WORKING", "ABSENT"), day("WORKING", "PRESENT"), day("WEEKLY_OFF")];
    const terms = (rule: string) => () => offTermsOf({ weeklyOffPaid: true, sandwichRule: rule });
    expect([...paidOffDays(days, 0, terms("NONE"), "c").keys()]).toEqual([2, 5]);
    expect([...paidOffDays(days, 0, terms("BOTH_SIDES"), "c").keys()]).toEqual([5]);
    // The last Sunday: worked the day before, nothing after it in the month, so paid under either rule.
    expect([...paidOffDays(days, 0, terms("EITHER_SIDE"), "c").keys()]).toEqual([5]);
    // Not paid at all by a contractor that doesn't pay weekly offs, nor to a worker who worked no day.
    expect(paidOffDays(days, 0, () => offTermsOf({}), "c").size).toBe(0);
    expect(paidOffDays([day("WORKING", "ABSENT"), day("WEEKLY_OFF")], 0, terms("NONE"), "c").size).toBe(0);
  });
});

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("sandwich-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

describe("Sandwich rule in a workspace", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};

  const settings = async (changes: Record<string, unknown>) => {
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
  };

  beforeAll(async () => {
    const { Employee, Shift, LeaveType } = await import("@/models/hr");
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    ids.shift = (await Shift.create({ businessId, name: "General", startTime: "09:30", endTime: "18:30", fullDayHours: 9, halfDayHours: 4, weeklyOff1: "SUNDAY", isDefault: true }))._id;
    ids.emp = (await Employee.create({ businessId, employeeCode: "E1", name: "Asha", dateOfJoining: new Date("2020-01-01"), employmentStatus: "CONFIRMED", shiftId: ids.shift, basic: "30000" }))._id;
    ids.cl = (await LeaveType.create({ businessId, code: "CL", name: "Casual Leave", allowNegative: true }))._id;
    ids.sl = (await LeaveType.create({ businessId, code: "SL", name: "Sick Leave", allowNegative: true }))._id;
    ids.con = (await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500", shiftId: ids.shift }))._id;
    ids.worker = (await ContractWorker.create({ businessId, workerCode: "W1", name: "Suresh", phone: "9898012345", contractorIds: [ids.con], status: "ACTIVE", dateOfJoining: new Date("2020-01-01") }))._id;
  });

  it("leave from Saturday to Monday takes the Sunday too, for the leave types chosen, and gives it back on cancel", async () => {
    const { applyLeave, approveLeave, cancelLeave, previewLeave } = await import("@/lib/hr/leave");
    const { Attendance } = await import("@/models/hr");
    const range = { employeeId: String(ids.emp), fromDate: "2026-11-07", toDate: "2026-11-09", halfDay: false };

    expect(await previewLeave(ctx, { ...range, leaveTypeId: String(ids.cl) })).toEqual({ days: 2, sandwichDays: 0 });
    await settings({ sandwichLeave: true, sandwichLeaveTypes: [String(ids.cl)] });
    expect(await previewLeave(ctx, { ...range, leaveTypeId: String(ids.cl) })).toEqual({ days: 3, sandwichDays: 1 });
    expect(await previewLeave(ctx, { ...range, leaveTypeId: String(ids.sl) })).toEqual({ days: 2, sandwichDays: 0 });

    const filed = await applyLeave(ctx, { ...range, leaveTypeId: String(ids.cl), reason: "" }, { self: false });
    expect(filed).toMatchObject({ days: 3, sandwichDays: 1 });
    // Approval marks the days the request was charged for, even after the setting is turned off.
    await settings({ sandwichLeave: false });
    await approveLeave(ctx, filed.id, "");
    const rows = await Attendance.find({ businessId, employeeId: ids.emp }).sort({ date: 1 }).lean<{ date: Date; status: string; leaveSandwich: boolean }[]>();
    expect(rows.map((r) => [r.date.toISOString().slice(0, 10), r.status, r.leaveSandwich])).toEqual([
      ["2026-11-07", "LEAVE", false],
      ["2026-11-08", "LEAVE", true],
      ["2026-11-09", "LEAVE", false],
    ]);

    // Cancelled with freed days marked Absent: the Sunday goes back to blank, not to Absent.
    await settings({ leaveCancelDayStatus: "ABSENT" });
    await cancelLeave(ctx, filed.id, { self: false, approved: true });
    const after = await Attendance.find({ businessId, employeeId: ids.emp }).sort({ date: 1 }).lean<{ date: Date; status: string }[]>();
    expect(after.map((r) => [r.date.toISOString().slice(0, 10), r.status])).toEqual([
      ["2026-11-07", "ABSENT"],
      ["2026-11-09", "ABSENT"],
    ]);
  });

  it("the register counts the Sunday between those absences as loss of pay once the rule is on", async () => {
    const { monthlyRegister } = await import("@/lib/hr/attendance");
    const row = async () => (await monthlyRegister(ctx, 2026, 11)).rows.find((r) => r.employeeId === String(ids.emp))!;
    expect((await row()).summary.sandwichDays).toBe(0);
    await settings({ sandwichAbsent: true });
    const r = await row();
    expect(r.summary).toMatchObject({ sandwichDays: 1, lopDays: 3 });
    expect(r.codes[7]).toBe("SW");
  });

  it("contract labour: paid weekly offs go into the wages, less those the sandwich rule withholds", async () => {
    const { ContractAttendance, Contractor } = await import("@/models/contractLabour");
    const { overtimeReport } = await import("@/lib/hr/contractLabour");
    const { labourRegister } = await import("@/lib/hr/labourMonth");
    const mark = (date: string, status: string) => ({ businessId, workerId: ids.worker, contractorId: ids.con, date: toDay(date), status });
    // Present Mon 2 – Fri 6, absent Sat 7 and Mon 9, present Tue 10 – Sat 14; nothing else marked.
    const present = ["02", "03", "04", "05", "06", "10", "11", "12", "13", "14"].map((d) => mark(`2026-11-${d}`, "PRESENT"));
    await ContractAttendance.insertMany([...present, mark("2026-11-07", "ABSENT"), mark("2026-11-09", "ABSENT")]);
    const wages = async () => (await overtimeReport(ctx, 2026, 11)).rows.find((r) => r.workerId === String(ids.worker))!;

    expect(await wages()).toMatchObject({ paidOffDays: 0, payableDays: "10", wages: "5000.00" });

    // Paying weekly offs: Sun 1 (absent / unmarked around it), 8, 15, 22 and 29 all count with no sandwich rule…
    await Contractor.updateOne({ _id: ids.con }, { weeklyOffPaid: true });
    expect(await wages()).toMatchObject({ paidOffDays: 5, payableDays: "15", wages: "7500.00" });
    // …with BOTH_SIDES, Sundays missed on both sides are withheld: 8 (absent Sat 7 and Mon 9), 22 and 29 (unmarked
    // both sides). Paid: 1 (present Mon 2) and 15 (present Sat 14).
    await Contractor.updateOne({ _id: ids.con }, { sandwichRule: "BOTH_SIDES" });
    expect(await wages()).toMatchObject({ paidOffDays: 2, payableDays: "12", wages: "6000.00" });
    // EITHER_SIDE: Sunday 1 (unmarked Saturday before it) is withheld too; Sunday 15 has unmarked Monday 16 after it.
    await Contractor.updateOne({ _id: ids.con }, { sandwichRule: "EITHER_SIDE" });
    expect(await wages()).toMatchObject({ paidOffDays: 0, payableDays: "10" });

    // The register counts the same days as the wages.
    await Contractor.updateOne({ _id: ids.con }, { sandwichRule: "BOTH_SIDES" });
    const reg = (await labourRegister(ctx, 2026, 11)).rows.find((r) => r.workerId === String(ids.worker))!;
    expect(reg.summary).toMatchObject({ paidOffDays: 2, payableDays: 12 });
  });
});
