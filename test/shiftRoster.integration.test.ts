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

/** Shift Rotation (day-wise): a day's shift / weekly off / location replaces the employee's own shift. */
describe("Shift Rotation (day-wise)", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};

  beforeAll(async () => {
    const { Employee, Shift } = await import("@/models/hr");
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
  });

  it("saves days and attendance follows them over the own shift", async () => {
    const { saveShiftRoster } = await import("@/lib/hr/shiftRoster");
    const asha = String(ids.asha);
    const res = await saveShiftRoster(ctx, {
      changes: [
        { employeeId: asha, date: "2026-12-02", shiftId: String(ids.Evening), weeklyOff: false, workLocation: "Pune" }, // own shift is General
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
    expect(on("2026-12-01")).toBe("General"); // nothing set: own shift
    expect(on("2026-12-02")).toBe("Evening");
    expect(kind("2026-12-03")).toBe("WEEKLY_OFF");
    expect(on("2026-12-04")).toBe("General"); // location only keeps the own shift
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
    expect(cell("2026-12-02").usual).toMatchObject({ shiftName: "General", weeklyOff: false });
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

/** The migration that turned the old pattern rotations (shift 1–4 every N days) into day-wise Shift Rotation days. */
describe("Shift rotations → day-wise migration", () => {
  const businessId = new Types.ObjectId();
  const ids: Record<string, Types.ObjectId> = {};
  const migration = "migrations/20261213-shift-rotations-to-day-wise.mjs";

  async function migrate() {
    const { spawnSync } = await import("node:child_process");
    const run = spawnSync(process.execPath, [migration], { env: { ...process.env, MONGODB_URI: process.env.MONGODB_URI }, encoding: "utf8", timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
  }

  beforeAll(async () => {
    const db = mongoose.connection;
    const shift = (name: string, weeklyOff1: string, extra: Record<string, unknown> = {}) => ({
      _id: (ids[name] = new Types.ObjectId()),
      businessId,
      deletedAt: null,
      status: "ACTIVE",
      name,
      startTime: "09:00",
      endTime: "17:00",
      graceMinutes: 0,
      fullDayHours: 8,
      halfDayHours: 4,
      weeklyOff1,
      weeklyOff2: "",
      isDefault: false,
      ...extra,
    });
    await db.collection("shifts").insertMany([
      shift("General", "SUNDAY", { isDefault: true }),
      shift("Morning", "SUNDAY"),
      shift("Evening", "SATURDAY"),
      shift("Gone", "SUNDAY", { deletedAt: new Date() }),
    ]);
    const emp = (code: string, joined: string, exit: string | null) => ({
      _id: (ids[code] = new Types.ObjectId()),
      businessId,
      deletedAt: null,
      status: "ACTIVE",
      employeeCode: code,
      name: code,
      employmentStatus: "CONFIRMED",
      dateOfJoining: new Date(joined),
      dateOfExit: exit ? new Date(exit) : null,
      shiftId: ids.General,
    });
    await db.collection("employees").insertMany([emp("BINA", "2026-11-01", null), emp("CHETAN", "2026-12-01", "2027-01-10")]);
    const rotation = (employee: string, shifts: (Types.ObjectId | null)[], every: number, from: string, to: string | null, extra: Record<string, unknown> = {}) => ({
      businessId,
      deletedAt: null,
      status: "ACTIVE",
      employeeId: ids[employee],
      shift1Id: shifts[0] ?? null,
      shift2Id: shifts[1] ?? null,
      shift3Id: shifts[2] ?? null,
      shift4Id: shifts[3] ?? null,
      rotateEveryDays: every,
      fromDate: new Date(from),
      toDate: to ? new Date(to) : null,
      createdAt: new Date(),
      ...extra,
    });
    await db.collection("shiftrotations").insertMany([
      // Weekly Morning → (deleted shift, skipped) → Evening through December.
      rotation("BINA", [ids.Morning, ids.Gone, ids.Evening], 7, "2026-12-01", "2026-12-31"),
      // Starts later, so it wins 20–25 December.
      rotation("BINA", [ids.Evening], 1, "2026-12-20", "2026-12-25"),
      // Inactive: never applied, so no days.
      rotation("BINA", [ids.General], 1, "2026-12-01", null, { status: "INACTIVE" }),
      // Open-ended, from before joining: written from joining to exit.
      rotation("CHETAN", [ids.Morning], 7, "2026-11-15", null),
    ]);
    await db.collection("shiftrosterdays").insertMany([
      { businessId, employeeId: ids.BINA, date: new Date("2026-12-02"), shiftId: ids.General, weeklyOff: false, workLocation: "" },
      { businessId, employeeId: ids.BINA, date: new Date("2026-12-03"), shiftId: null, weeklyOff: false, workLocation: "Pune" },
    ]);
    await db.collection("approvalschemes").insertOne({ businessId, document: "hr-shift-rotation", approvalRequired: true, stages: [] });
    await db.collection("approvalrequests").insertOne({ businessId, document: "hr-shift-rotation", kind: "action", status: "PENDING", recordId: new Types.ObjectId(), currentApproverUserIds: [new Types.ObjectId()] });
  });

  it("writes each rotation out as days with the same shift and weekly offs", async () => {
    await migrate();
    const days = mongoose.connection.collection("shiftrosterdays");
    const bina = new Map((await days.find({ businessId, employeeId: ids.BINA }).toArray()).map((d) => [d.date.toISOString().slice(0, 10), d]));
    const on = (d: string) => {
      const row = bina.get(d)!;
      return row.weeklyOff ? "WO" : Object.keys(ids).find((k) => ids[k].equals(row.shiftId));
    };
    expect(bina.size).toBe(31);
    expect(on("2026-12-01")).toBe("Morning");
    expect(on("2026-12-02")).toBe("General"); // already set: kept
    expect(on("2026-12-03")).toBe("Morning");
    expect(bina.get("2026-12-03")!.workLocation).toBe("Pune"); // location kept
    expect(on("2026-12-06")).toBe("WO"); // Morning's Sunday off
    expect(on("2026-12-12")).toBe("WO"); // Evening's Saturday off
    expect(on("2026-12-13")).toBe("Evening"); // Evening works Sundays
    expect(on("2026-12-20")).toBe("Evening"); // the later rotation wins
    expect(on("2026-12-26")).toBe("WO");

    const chetan = await days.find({ businessId, employeeId: ids.CHETAN }).sort({ date: 1 }).toArray();
    expect(chetan).toHaveLength(41); // 1 December 2026 to 10 January 2027
    expect(chetan[0].date.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(chetan[chetan.length - 1].date.toISOString().slice(0, 10)).toBe("2027-01-10");

    expect(await mongoose.connection.collection("shiftrotations").countDocuments({ businessId, deletedAt: null })).toBe(0);
    expect(await mongoose.connection.collection("approvalschemes").findOne({ businessId })).toMatchObject({ document: "hr-shift-roster" });
    expect(await mongoose.connection.collection("approvalrequests").findOne({ businessId, document: "hr-shift-rotation" })).toMatchObject({ status: "CANCELLED", currentApproverUserIds: [] });

    // Attendance reads them like any day set on the grid.
    const { loadCalendar, shiftFor, ruleOn, dayKind, toDay } = await import("@/lib/hr/calendar");
    const cal = await loadCalendar(businessId, toDay("2026-12-01"), toDay("2026-12-31"));
    const rule = shiftFor(cal, ids.General, null, ids.BINA);
    expect(ruleOn(rule, toDay("2026-12-13")).name).toBe("Evening");
    expect(dayKind(cal, rule, toDay("2026-12-13"))).toBe("WORKING");
    expect(dayKind(cal, rule, toDay("2026-12-12"))).toBe("WEEKLY_OFF");
  });

  it("changes nothing when run again", async () => {
    const days = mongoose.connection.collection("shiftrosterdays");
    const before = await days.countDocuments({ businessId });
    await migrate();
    expect(await days.countDocuments({ businessId })).toBe(before);
  });
});
