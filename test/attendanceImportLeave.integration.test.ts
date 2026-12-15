import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("attendance-import-leave-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const csvFile = (lines: string[]) => new File([`﻿${lines.join("\r\n")}\r\n`], "attendance.csv", { type: "text/csv" });

describe("Attendance upload: L becomes a leave request", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let empA: Types.ObjectId;
  let empB: Types.ObjectId;
  let year: number;
  let month: number;
  const key = (d: number) => `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  /** The month template as CSV lines, and the day numbers it suggests as working (P) and weekly off (W). */
  let lines: string[];
  let working: number[];
  let weeklyOff: number;

  it("sets up a workspace, two employees and their leave", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee, LeaveType, LeaveAllocation } = await import("@/models/hr");
    const { todayIn } = await import("@/lib/hr/calendar");

    const res = await provisionWorkspace({
      legalName: "Leave Upload Ltd",
      ownerName: "Owner",
      email: "owner@leaveupload.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products: ["HRMS"],
      plan: "STARTER",
      maxEmployees: 10,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    });
    businessId = new Types.ObjectId(res.businessId);
    const payload = verifyAccessToken((await login({ email: "owner@leaveupload.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = {
      userId: new Types.ObjectId(payload.sub),
      businessId,
      roleId: new Types.ObjectId(payload.roleId),
      permissions: payload.permissions,
      branchIds: [],
      warehouseIds: [],
      products: payload.products,
    } as AuthContext;
    empA = (await Employee.create({ businessId, employeeCode: "EMP-L-1", name: "Asha Leave", dateOfJoining: new Date("2020-01-01") }))._id;
    empB = (await Employee.create({ businessId, employeeCode: "EMP-L-2", name: "Bharat Leave", dateOfJoining: new Date("2020-01-01") }))._id;

    const today = todayIn("Asia/Kolkata");
    const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;

    // The usual leave types (seeded with HRMS, else added here); Asha has 2 days of Casual Leave, Bharat none.
    if ((await LeaveType.countDocuments({ businessId })) === 0) {
      await LeaveType.create([
        { businessId, code: "CL", name: "Casual Leave", isPaid: true },
        { businessId, code: "LOP", name: "Loss of Pay", isPaid: false, allowNegative: true },
      ]);
    }
    const cl = await LeaveType.findOne({ businessId, code: "CL" }).lean<{ _id: Types.ObjectId }>();
    await LeaveAllocation.create({ businessId, employeeId: empA, leaveTypeId: cl!._id, year, allocated: 2 });

    const { attendanceImportTemplate } = await import("@/lib/hr/attendanceImport");
    lines = (await attendanceImportTemplate(ctx, { kind: "monthly", year, month }, "csv")).buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    const row = lines.find((l) => l.startsWith("EMP-L-1,"))!.split(",");
    working = row.slice(4).flatMap((c, i) => (c === "P" ? [i + 1] : []));
    weeklyOff = row.slice(4).findIndex((c) => c === "W") + 1;
    expect(working.length).toBeGreaterThan(5);
    expect(weeklyOff).toBeGreaterThan(0);
  });

  const sheetWith = async (edits: Record<string, Record<number, string>>) => {
    const { readAttendanceGrid } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const out = lines.map((l) => {
      const cells = l.split(",");
      const e = edits[cells[0]];
      if (e) for (const [d, v] of Object.entries(e)) cells[4 + Number(d) - 1] = v;
      return cells.join(",");
    });
    return readAttendanceGrid(await parseImportGrid(csvFile(out)), { year, month });
  };

  it("refuses L on a weekly off, CL with no balance, and an unknown leave code", async () => {
    const { previewAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const target = { kind: "monthly" as const, year, month };
    const preview = await previewAttendanceImport(ctx, target, await sheetWith({ "EMP-L-1": { [weeklyOff]: "L" }, "EMP-L-2": { [working[0]]: "CL", [working[1]]: "XYZ" } }));
    const messages = preview.rows.flatMap((r) => r.errors.map((e) => e.message));
    expect(messages.some((m) => /weekly off/.test(m))).toBe(true);
    expect(messages.some((m) => /Not enough Casual Leave/.test(m))).toBe(true);
    // XYZ is neither a status nor a leave type.
    expect(messages.some((m) => /Use P, A, HD/.test(m))).toBe(true);
  });

  it("files CL as approved Casual Leave (consecutive days in one request) and L as loss of pay", async () => {
    const { previewAttendanceImport, commitAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { Attendance, LeaveApplication } = await import("@/models/hr");
    const { toDay } = await import("@/lib/hr/calendar");
    const target = { kind: "monthly" as const, year, month };
    // Two working days in a row of CL for Asha (weekly offs between them allowed), one L (loss of pay) for Bharat.
    const [d1, d2] = [working[2], working[3]];
    const sheet = await sheetWith({ "EMP-L-1": { [d1]: "CL", [d2]: "CL" }, "EMP-L-2": { [working[4]]: "L" } });

    const preview = await previewAttendanceImport(ctx, target, sheet);
    expect(preview.errorRows).toBe(0);
    expect(preview.rows.filter((r) => /CL Casual Leave · leave request approved on import/.test(r.summary ?? ""))).toHaveLength(2);
    expect(preview.rows.filter((r) => /LOP Loss of Pay · leave request approved on import/.test(r.summary ?? ""))).toHaveLength(1);

    const res = await commitAttendanceImport(ctx, target, sheet);
    expect(res.message).toMatch(/2 leave request\(s\) approved/);

    const appsA = await LeaveApplication.find({ businessId, employeeId: empA }).lean<{ status: string; days: number; fromDate: Date; toDate: Date }[]>();
    expect(appsA).toHaveLength(1);
    expect(appsA[0]).toMatchObject({ status: "APPROVED", days: 2, fromDate: toDay(key(d1)), toDate: toDay(key(d2)) });
    const dayA = await Attendance.findOne({ businessId, employeeId: empA, date: toDay(key(d1)) }).lean<{ status: string; leaveApplicationId: unknown; leaveIsPaid: boolean }>();
    expect(dayA).toMatchObject({ status: "LEAVE", leaveIsPaid: true });
    expect(dayA!.leaveApplicationId).toBeTruthy();
    const dayB = await Attendance.findOne({ businessId, employeeId: empB, date: toDay(key(working[4])) }).lean<{ status: string; leaveIsPaid: boolean }>();
    expect(dayB).toMatchObject({ status: "LEAVE", leaveIsPaid: false });

    // Uploading the same sheet again leaves the leave days as they are.
    const again = await previewAttendanceImport(ctx, target, sheet);
    expect(again.errorRows).toBe(0);
    expect(again.rows.filter((r) => r.summary === "On approved leave — left as it is")).toHaveLength(3);
    await commitAttendanceImport(ctx, target, sheet);
    expect(await LeaveApplication.countDocuments({ businessId })).toBe(2);
  });

  it("refuses more L days than the balance has", async () => {
    const { previewAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const target = { kind: "monthly" as const, year, month };
    // Asha's 2 CL days are used up; CL by code is refused.
    const preview = await previewAttendanceImport(ctx, target, await sheetWith({ "EMP-L-1": { [working[5]]: "CL" } }));
    expect(preview.rows.flatMap((r) => r.errors.map((e) => e.message)).some((m) => /Not enough Casual Leave/.test(m))).toBe(true);
  });

  it("counts the sandwiched weekly off against the balance in the preview, as filing does", async () => {
    const { previewAttendanceImport, commitAttendanceImport, readAttendanceGrid } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const { Employee, LeaveType, LeaveAllocation, LeaveApplication } = await import("@/models/hr");
    const target = { kind: "monthly" as const, year, month };
    const setPolicy = async (changes: Record<string, unknown>) => {
      const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
      await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
    };

    // Chirag has 2 CL and takes the working days either side of a weekly off.
    const empC = (await Employee.create({ businessId, employeeCode: "EMP-L-3", name: "Chirag Leave", dateOfJoining: new Date("2020-01-01") }))._id;
    const cl = await LeaveType.findOne({ businessId, code: "CL" }).lean<{ _id: Types.ObjectId }>();
    const lop = await LeaveType.findOne({ businessId, code: "LOP" }).lean<{ _id: Types.ObjectId }>();
    await LeaveAllocation.create({ businessId, employeeId: empC, leaveTypeId: cl!._id, year, allocated: 2 });
    const template = lines.find((l) => l.startsWith("EMP-L-1,"))!.split(",");
    const days = template.slice(4);
    const pair = working.slice(0, -1).map((a, i) => [a, working[i + 1]] as const).find(([a, b]) => b - a > 1 && days.slice(a, b - 1).every((c) => c === "W"));
    expect(pair).toBeTruthy();
    const [before, after] = pair!;
    const row = ["EMP-L-3", "Chirag Leave", ...template.slice(2)];
    row[4 + before - 1] = "CL";
    row[4 + after - 1] = "CL";
    const sheet = readAttendanceGrid(await parseImportGrid(csvFile([lines[0], row.join(",")])), { year, month });
    const messages = async () => (await previewAttendanceImport(ctx, target, sheet)).rows.flatMap((r) => r.errors.map((e) => e.message));

    try {
      // Sandwich rule on for every leave type: the weekly off is a third CL day, more than the 2 he has.
      await setPolicy({ sandwichLeave: true, sandwichLeaveTypes: [], sandwichWeeklyOffs: true });
      expect((await messages()).some((m) => /Not enough Casual Leave .*sandwich rule/.test(m))).toBe(true);
      await expect(commitAttendanceImport(ctx, target, sheet)).rejects.toThrow(/Cannot import/);

      // On for LOP only: the 2 typed days fit, and the import files 2 days of CL.
      await setPolicy({ sandwichLeaveTypes: [String(lop!._id)] });
      expect(await messages()).toEqual([]);
      await commitAttendanceImport(ctx, target, sheet);
      const apps = await LeaveApplication.find({ businessId, employeeId: empC }).lean<{ days: number; sandwichDays: number }[]>();
      expect(apps).toHaveLength(1);
      expect(apps[0]).toMatchObject({ days: 2, sandwichDays: 0 });
    } finally {
      await setPolicy({ sandwichLeave: false, sandwichLeaveTypes: [] });
    }
  });
});
