import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("shift-rotation-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

describe("rotationIndex", () => {
  it("counts whole periods from the start date and wraps around", async () => {
    const { rotationIndex, toDay } = await import("@/lib/hr/calendar");
    const from = toDay("2026-12-01");
    const at = (d: string) => rotationIndex(from, 7, 3, toDay(d));
    expect(at("2026-12-01")).toBe(0);
    expect(at("2026-12-07")).toBe(0);
    expect(at("2026-12-08")).toBe(1);
    expect(at("2026-12-15")).toBe(2);
    expect(at("2026-12-22")).toBe(0);
    expect(rotationIndex(from, 1, 2, toDay("2026-12-02"))).toBe(1);
    expect(rotationIndex(from, 1, 2, toDay("2026-12-03"))).toBe(0);
  });
});

/** Shift Rotation: manual add, Excel import, and attendance following the rotated shift day by day. */
describe("Shift Rotation", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};

  const csv = (lines: string[]) => new File([lines.join("\r\n")], "rotation.csv", { type: "text/csv" });
  const preview = async (lines: string[]) => {
    const { parseImportFile, previewImport } = await import("@/lib/import/service");
    return previewImport("hr-shift-rotations", await parseImportFile(csv(lines)), ctx);
  };
  const commit = async (lines: string[]) => {
    const { parseImportFile, commitImport } = await import("@/lib/import/service");
    return commitImport("hr-shift-rotations", await parseImportFile(csv(lines)), ctx, { skipDuplicates: true });
  };
  const HEAD = "Employee Code,1st Shift,2nd Shift,3rd Shift,4th Shift,Change Every (Days),From Date,To Date,Notes";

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
      shift("Evening", "14:00", "22:00", { weeklyOff1: "MONDAY" }),
      shift("Night", "22:00", "06:00"),
      shift("Old", "08:00", "16:00", { status: "INACTIVE" }),
    ]);
    for (const s of shifts) ids[s.name] = s._id;
    const emps = await Employee.collection.insertMany([
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000001", name: "Asha Verma", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2025-01-01"), dateOfExit: null, shiftId: ids.General },
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000002", name: "Ravi Shah", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2025-01-01"), dateOfExit: null, shiftId: null },
    ]);
    ids.asha = emps.insertedIds[0];
    ids.ravi = emps.insertedIds[1];
  });

  it("is a master with its own permission, a screen and an import", async () => {
    const { getResource } = await import("@/lib/resources/registry");
    const { getImportDefinition } = await import("@/lib/import/registry");
    const def = getResource("hr-shift-rotations")!;
    expect(def.permissions.create).toBe("hr-shift-rotations.create");
    expect(getImportDefinition("hr-shift-rotations")!.fields.map((f) => f.header).join(",")).toBe(HEAD);
  });

  it("adds a rotation by hand and attendance follows it day by day", async () => {
    const { getResource } = await import("@/lib/resources/registry");
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const res = await createResourceRecord(getResource("hr-shift-rotations")!, ctx, {
      employeeId: String(ids.asha),
      shift1Id: String(ids.Morning),
      shift2Id: String(ids.Evening),
      shift3Id: "",
      shift4Id: String(ids.Night),
      rotateEveryDays: 7,
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
    });
    expect("doc" in res).toBe(true);

    const { loadCalendar, shiftFor, ruleOn, dayKind, toDay } = await import("@/lib/hr/calendar");
    const cal = await loadCalendar(businessId, toDay("2026-11-01"), toDay("2027-01-31"));
    const rule = shiftFor(cal, ids.General, null, ids.asha);
    const on = (d: string) => ruleOn(rule, toDay(d)).name;
    expect(on("2026-11-30")).toBe("General"); // before the rotation
    expect(on("2026-12-01")).toBe("Morning");
    expect(on("2026-12-08")).toBe("Evening");
    expect(on("2026-12-15")).toBe("Night"); // the blank 3rd slot is skipped
    expect(on("2026-12-22")).toBe("Morning");
    expect(on("2027-01-01")).toBe("General"); // after it ends
    // Weekly offs come from the day's shift: Evening is off on Monday 14 Dec, not Sunday 13 Dec.
    expect(dayKind(cal, rule, toDay("2026-12-13"))).toBe("WORKING");
    expect(dayKind(cal, rule, toDay("2026-12-14"))).toBe("WEEKLY_OFF");
    expect(dayKind(cal, rule, toDay("2026-12-06"))).toBe("WEEKLY_OFF");
    // Without the employee's id (contract labour) nothing rotates.
    expect(ruleOn(shiftFor(cal, ids.General), toDay("2026-12-08")).name).toBe("General");
  });

  it("works out late marks from the rotated shift's start time", async () => {
    const { saveDailySheet } = await import("@/lib/hr/attendance");
    await saveDailySheet(ctx, { date: "2026-12-08", rows: [{ employeeId: String(ids.asha), status: "PRESENT", checkIn: "14:20", checkOut: "22:00", notes: "" }] }, { approved: true });
    const { Attendance } = await import("@/models/hr");
    const rec = await Attendance.findOne({ businessId, employeeId: ids.asha }).lean<{ lateMinutes: number; workedMinutes: number }>();
    expect(rec!.lateMinutes).toBe(20); // Evening starts 14:00, not General's 09:30
    expect(rec!.workedMinutes).toBe(460);
  });

  it("refuses an inactive shift, an unknown employee and an end before the start", async () => {
    const { getResource } = await import("@/lib/resources/registry");
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const def = getResource("hr-shift-rotations")!;
    const base = { employeeId: String(ids.ravi), shift1Id: String(ids.Morning), rotateEveryDays: 7, fromDate: "2027-01-01" };
    await expect(createResourceRecord(def, ctx, { ...base, shift2Id: String(ids.Old) })).rejects.toThrow(/inactive/);
    await expect(createResourceRecord(def, ctx, { ...base, employeeId: String(new Types.ObjectId()) })).rejects.toThrow(/employee was not found/);
    await expect(createResourceRecord(def, ctx, { ...base, toDate: "2026-12-01" })).rejects.toThrow();
  });

  it("imports rotations from Excel, matching employees by code and shifts by name", async () => {
    const lines = [HEAD, "EMP-000002,Morning,Night,,,1,01-01-2027,,Alternating days", "Asha Verma,Morning,,,,7,2026-12-15,2026-12-20,"];
    const res = await preview(lines);
    expect(res.errorRows).toBe(0);
    expect(res.validRows).toBe(2);
    expect((await commit(lines)).imported).toBe(2);

    const { loadCalendar, shiftFor, ruleOn, toDay } = await import("@/lib/hr/calendar");
    const cal = await loadCalendar(businessId, toDay("2026-12-01"), toDay("2027-01-31"));
    const ravi = shiftFor(cal, null, null, ids.ravi);
    expect(ruleOn(ravi, toDay("2026-12-31")).name).toBe("General"); // the default shift until it starts
    expect(ruleOn(ravi, toDay("2027-01-01")).name).toBe("Morning");
    expect(ruleOn(ravi, toDay("2027-01-02")).name).toBe("Night");
    expect(ruleOn(ravi, toDay("2027-01-03")).name).toBe("Morning");
    // Asha's imported rotation starts later than the one added by hand, so it wins on the days it covers.
    const asha = shiftFor(cal, ids.General, null, ids.asha);
    expect(ruleOn(asha, toDay("2026-12-14")).name).toBe("Evening");
    expect(ruleOn(asha, toDay("2026-12-16")).name).toBe("Morning"); // the hand-added rotation would give Night
    expect(ruleOn(asha, toDay("2026-12-21")).name).toBe("Night"); // back on the hand-added one after the 20th
  });

  it("flags unknown shifts, inactive shifts and bad rows in the preview, and saves nothing", async () => {
    const lines = [HEAD, "EMP-000001,Dawn,,,,7,2027-02-01,,", "EMP-000001,Morning,Old,,,7,2027-02-01,,", "EMP-000001,Morning,,,,0,2027-02-01,,", "EMP-000001,Morning,,,,7,2027-02-10,2027-02-01,"];
    const res = await preview(lines);
    expect(res.errorRows).toBe(4);
    expect(res.rows[0].errors[0].column).toBe("1st Shift");
    expect(res.rows[1].errors[0].column).toBe("2nd Shift");
    expect(res.rows[2].errors[0].column).toBe("Change Every (Days)");
    expect(res.rows[3].errors[0].column).toBe("To Date");
    await expect(commit(lines)).rejects.toThrow(/Cannot import/);
  });

  it("stops a shift used by a rotation from being deleted", async () => {
    const { getResource } = await import("@/lib/resources/registry");
    const { deleteResourceRecord } = await import("@/lib/resources/handlers");
    await expect(deleteResourceRecord(getResource("hr-shifts")!, ctx, String(ids.Night))).rejects.toThrow(/shift rotation/);
  });
});
