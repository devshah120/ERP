import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("shift-roster-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Day-wise Shift Roster: a day's shift / weekly off / location outranks rotations and the employee's own shift. */
describe("Day-wise Shift Roster", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};

  beforeAll(async () => {
    const { Employee, Shift, ShiftRotation } = await import("@/models/hr");
    const shift = (name: string, startTime: string, endTime: string, extra: Record<string, unknown> = {}) => ({
      businessId,
      deletedAt: null,
      status: "ACTIVE",
      name,
      startTime,
      endTime,
      graceMinutes: 0,
      fullDayHours: 8,
      halfDayHours: 4,
      weeklyOff1: "SUNDAY",
      weeklyOff2: "",
      isDefault: false,
      ...extra,
    });
    const shifts = await Shift.insertMany([
      shift("General", "09:30", "18:30", { isDefault: true }),
      shift("Morning", "06:00", "14:00"),
      shift("Evening", "14:00", "22:00"),
      shift("Old", "08:00", "16:00", { status: "INACTIVE" }),
    ]);
    for (const s of shifts) ids[s.name] = s._id;
    const emps = await Employee.collection.insertMany([
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000001", name: "Asha Verma", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2025-01-01"), dateOfExit: null, shiftId: ids.General, workLocation: "Mumbai" },
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000002", name: "Ravi Shah", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2026-12-10"), dateOfExit: null, shiftId: null },
    ]);
    ids.asha = emps.insertedIds[0];
    ids.ravi = emps.insertedIds[1];
    // Asha rotates Morning ↔ Evening weekly through December.
    await ShiftRotation.collection.insertOne({
      businessId,
      deletedAt: null,
      status: "ACTIVE",
      employeeId: ids.asha,
      shift1Id: ids.Morning,
      shift2Id: ids.Evening,
      shift3Id: null,
      shift4Id: null,
      rotateEveryDays: 7,
      fromDate: new Date("2026-12-01"),
      toDate: new Date("2026-12-31"),
      createdAt: new Date(),
    });
  });

  it("saves days and attendance follows them over the rotation and the own shift", async () => {
    const { saveShiftRoster } = await import("@/lib/hr/shiftRoster");
    const asha = String(ids.asha);
    const res = await saveShiftRoster(ctx, {
      changes: [
        { employeeId: asha, date: "2026-12-02", shiftId: String(ids.Evening), weeklyOff: false, workLocation: "Pune" }, // rotation says Morning
        { employeeId: asha, date: "2026-12-03", shiftId: null, weeklyOff: true, workLocation: "" }, // a Thursday off
        { employeeId: asha, date: "2026-12-06", shiftId: String(ids.General), weeklyOff: false, workLocation: "" }, // works on Sunday
        { employeeId: asha, date: "2026-12-04", shiftId: null, weeklyOff: false, workLocation: "Delhi" }, // location only
      ],
    });
    expect(res).toEqual({ saved: 4, cleared: 0 });

    const { loadCalendar, shiftFor, ruleOn, dayKind, toDay } = await import("@/lib/hr/calendar");
    const cal = await loadCalendar(businessId, toDay("2026-12-01"), toDay("2026-12-31"));
    const rule = shiftFor(cal, ids.General, null, ids.asha);
    const on = (d: string) => ruleOn(rule, toDay(d)).name;
    const kind = (d: string) => dayKind(cal, rule, toDay(d));
    expect(on("2026-12-01")).toBe("Morning"); // rotation, no roster day
    expect(on("2026-12-02")).toBe("Evening"); // roster beats rotation
    expect(kind("2026-12-03")).toBe("WEEKLY_OFF");
    expect(on("2026-12-04")).toBe("Morning"); // location only keeps the usual shift
    expect(kind("2026-12-04")).toBe("WORKING");
    expect(on("2026-12-06")).toBe("General");
    expect(kind("2026-12-06")).toBe("WORKING"); // Sunday, but rostered to work
    expect(kind("2026-12-13")).toBe("WEEKLY_OFF"); // other Sundays unchanged
    // Without the employee's id (contract labour) there is no roster.
    expect(dayKind(cal, shiftFor(cal, ids.General), toDay("2026-12-03"))).toBe("WORKING");
  });

  it("works out late marks from the rostered shift", async () => {
    const { saveDailySheet } = await import("@/lib/hr/attendance");
    await saveDailySheet(ctx, { date: "2026-12-02", rows: [{ employeeId: String(ids.asha), status: "PRESENT", checkIn: "14:15", checkOut: "22:00", notes: "" }] }, { approved: true });
    const { Attendance } = await import("@/models/hr");
    const rec = await Attendance.findOne({ businessId, employeeId: ids.asha }).lean<{ lateMinutes: number }>();
    expect(rec!.lateMinutes).toBe(15); // Evening starts 14:00
  });

  it("shows the grid with each day's usual shift and roster entry", async () => {
    const { shiftRoster } = await import("@/lib/hr/shiftRoster");
    const grid = await shiftRoster(ctx, { from: "2026-12-01", days: 7, page: 1, pageSize: 25 });
    expect(grid.days).toHaveLength(7);
    expect(grid.locations).toEqual(expect.arrayContaining(["Mumbai", "Pune", "Delhi"]));
    const asha = grid.rows.find((r) => r.code === "EMP-000001")!;
    const cell = (d: string) => asha.cells.find((c) => c.date === d)!;
    expect(cell("2026-12-02").usual).toMatchObject({ shiftName: "Morning", rotation: true, weeklyOff: false });
    expect(cell("2026-12-02").roster).toEqual({ shiftId: String(ids.Evening), weeklyOff: false, workLocation: "Pune" });
    expect(cell("2026-12-06").usual.weeklyOff).toBe(true);
    expect(cell("2026-12-05").roster).toBeNull();
    // Ravi joined on the 10th: the week before is outside his employment and he is not listed.
    expect(grid.rows.some((r) => r.code === "EMP-000002")).toBe(false);
    const later = await shiftRoster(ctx, { from: "2026-12-07", days: 7, page: 1, pageSize: 25 });
    const ravi = later.rows.find((r) => r.code === "EMP-000002")!;
    expect(ravi.cells.find((c) => c.date === "2026-12-09")!.employed).toBe(false);
    expect(ravi.cells.find((c) => c.date === "2026-12-10")!.employed).toBe(true);
  });

  it("puts a day back on the usual shift by clearing it", async () => {
    const { saveShiftRoster } = await import("@/lib/hr/shiftRoster");
    const res = await saveShiftRoster(ctx, { changes: [{ employeeId: String(ids.asha), date: "2026-12-04", shiftId: null, weeklyOff: false, workLocation: "" }] });
    expect(res).toEqual({ saved: 0, cleared: 1 });
    const { ShiftRosterDay } = await import("@/models/hr");
    expect(await ShiftRosterDay.countDocuments({ businessId, employeeId: ids.asha })).toBe(3);
  });

  it("refuses an inactive shift, a day off the rolls, a day both off and on a shift, and a locked month", async () => {
    const { saveShiftRoster, rosterSaveSchema } = await import("@/lib/hr/shiftRoster");
    const asha = String(ids.asha);
    await expect(saveShiftRoster(ctx, { changes: [{ employeeId: asha, date: "2026-12-09", shiftId: String(ids.Old), weeklyOff: false, workLocation: "" }] })).rejects.toMatchObject({ code: "SHIFT_INACTIVE" });
    await expect(saveShiftRoster(ctx, { changes: [{ employeeId: String(ids.ravi), date: "2026-12-09", shiftId: String(ids.General), weeklyOff: false, workLocation: "" }] })).rejects.toMatchObject({ code: "EMPLOYEE_NOT_EMPLOYED" });
    expect(rosterSaveSchema.safeParse({ changes: [{ employeeId: asha, date: "2026-12-09", shiftId: String(ids.General), weeklyOff: true }] }).success).toBe(false);
    await expect(
      saveShiftRoster(ctx, {
        changes: [
          { employeeId: asha, date: "2026-12-09", shiftId: null, weeklyOff: true, workLocation: "" },
          { employeeId: asha, date: "2026-12-09", shiftId: null, weeklyOff: false, workLocation: "" },
        ],
      })
    ).rejects.toMatchObject({ code: "DUPLICATE_DAY" });

    const { PayrollRun } = await import("@/models/hr");
    await PayrollRun.collection.insertOne({ businessId, year: 2026, month: 11, status: "APPROVED" });
    await expect(saveShiftRoster(ctx, { changes: [{ employeeId: asha, date: "2026-11-20", shiftId: null, weeklyOff: true, workLocation: "" }] })).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    const { shiftRoster } = await import("@/lib/hr/shiftRoster");
    const grid = await shiftRoster(ctx, { from: "2026-11-29", days: 4, page: 1, pageSize: 25 });
    expect(grid.days.map((d) => d.locked)).toEqual([true, true, false, false]);
  });

  it("stops a shift used on the roster from being deleted", async () => {
    const { rosterDaysUsingShift } = await import("@/lib/hr/shiftRoster");
    expect(await rosterDaysUsingShift(businessId, ids.Evening)).toBe(1);
    expect(await rosterDaysUsingShift(businessId, ids.Morning)).toBe(0);
  });
});
