import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import Decimal from "decimal.js";
import type { AuthContext } from "@/lib/auth/context";
import { summarizeMonth } from "@/lib/hr/attendance";
import { eachDay, monthRange, toDay, movedWeeklyOffs, shiftFor, type HrCalendar, type ShiftRule } from "@/lib/hr/calendar";
import { otDaysFor, monthOtDays, overtimeDayPay } from "@/lib/hr/overtime";
import { readAttendanceGrid } from "@/lib/hr/attendanceImport";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

/*
 * Attendance sheet and OT rules: the Day1…Day31 month grid upload, blank = absent, W moving the
 * week's weekly off, no weekly-off pay for a month absent throughout, and OT days by the OT day
 * matrix — paid as overtime or credited as leave.
 */

const shift: ShiftRule = { id: "s", name: "General", startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 9, weeklyOffs: ["SUNDAY"] };
const cal: HrCalendar = { holidays: new Map(), shifts: new Map([["s", shift]]), defaultShift: shift };
// November 2026: the 1st is a Sunday; Sundays 1, 8, 15, 22, 29.
const NOV = eachDay(monthRange(2026, 11).start, monthRange(2026, 11).end);
const emp = { dateOfJoining: toDay("2020-01-01"), shiftId: "s" };

describe("Weekly offs moved by the sheet", () => {
  it("a W on a working day makes that week's usual weekly off a working day", () => {
    // Saturday the 7th marked W: Sunday the 8th (same Monday–Sunday week) is no longer an off.
    const records = new Map([["2026-11-07", { status: "WEEKLY_OFF" }]]);
    expect([...movedWeeklyOffs(cal, shiftFor(cal, "s"), NOV, records)]).toEqual(["2026-11-08"]);
    // Nothing moved: nothing changes.
    expect(movedWeeklyOffs(cal, shiftFor(cal, "s"), NOV, new Map()).size).toBe(0);
    // A W on the usual off itself is not a move.
    expect(movedWeeklyOffs(cal, shiftFor(cal, "s"), NOV, new Map([["2026-11-08", { status: "WEEKLY_OFF" }]])).size).toBe(0);
  });

  it("the moved Sunday left blank is an unmarked working day, not a paid weekly off", () => {
    const { codes, summary } = summarizeMonth(emp, cal, NOV, new Map([["2026-11-07", { status: "WEEKLY_OFF" }]]));
    expect(codes[6]).toBe("WO"); // the 7th
    expect(codes[7]).toBe("-"); // the 8th
    expect(summary.weeklyOffs).toBe(5); // 1, 7, 15, 22, 29
    expect(summary.unmarked).toBe(25);
  });
});

describe("No weekly-off pay for a month absent throughout", () => {
  // Absent on every working day of November (25 of them), Sundays unmarked.
  const absent = new Map(NOV.filter((d) => d.getUTCDay() !== 0).map((d) => [d.toISOString().slice(0, 10), { status: "ABSENT" }]));

  it("is off by default: weekly offs stay paid", () => {
    const { summary } = summarizeMonth(emp, cal, NOV, absent);
    expect(summary).toMatchObject({ absent: 25, weeklyOffs: 5, lopDays: 25, unpaidWeeklyOffs: 0 });
  });

  it("when on, the weekly offs become loss of pay too", () => {
    const { summary } = summarizeMonth(emp, cal, NOV, absent, 0, { weeklyOffUnpaidIfAbsent: true });
    expect(summary).toMatchObject({ lopDays: 30, unpaidWeeklyOffs: 5 });
  });

  it("one day present, on paid leave or left unmarked keeps the weekly offs paid", () => {
    const rules = { weeklyOffUnpaidIfAbsent: true };
    for (const status of [{ status: "PRESENT" }, { status: "LEAVE", leaveApplicationId: "l", leaveIsPaid: true }, { status: "HALF_DAY" }]) {
      const one = new Map(absent);
      one.set("2026-11-02", status);
      expect(summarizeMonth(emp, cal, NOV, one, 0, rules).summary.unpaidWeeklyOffs).toBe(0);
    }
    const unmarked = new Map(absent);
    unmarked.delete("2026-11-02");
    expect(summarizeMonth(emp, cal, NOV, unmarked, 0, rules).summary.unpaidWeeklyOffs).toBe(0);
  });
});

describe("OT day matrix", () => {
  const slabs = [
    { minHours: 4, otDays: 0.5 },
    { minHours: 8, otDays: 1 },
  ];
  it("gives a day the highest slab its overtime reaches", () => {
    expect(otDaysFor(0, slabs)).toBe(0);
    expect(otDaysFor(239, slabs)).toBe(0);
    expect(otDaysFor(240, slabs)).toBe(0.5);
    expect(otDaysFor(479, slabs)).toBe(0.5);
    expect(otDaysFor(600, slabs)).toBe(1);
  });
  it("adds the days up; without a matrix, hours ÷ shift hours to the half day below", () => {
    expect(monthOtDays([300, 480, 60, 0], 840, 540, slabs)).toBe(1.5);
    expect(monthOtDays([300, 480, 60, 0], 840, 540, null)).toBe(1.5); // 840 / 540 = 1.55… → 1.5
    expect(monthOtDays([200], 200, 540, null)).toBe(0);
  });
  it("a matrix read on the month's total reads the month's overtime once", () => {
    const monthly = [
      { minHours: 5, otDays: 1 },
      { minHours: 10, otDays: 2 },
      { minHours: 15, otDays: 3 },
      { minHours: 20, otDays: 4 },
    ];
    const hourADay = Array.from({ length: 20 }, () => 60); // 1 h a day: no day reaches 5 h
    expect(monthOtDays(hourADay, 1200, 300, monthly, "DAY")).toBe(0);
    expect(monthOtDays(hourADay, 1200, 300, monthly, "MONTH")).toBe(4);
    expect(monthOtDays(hourADay, 1199, 300, monthly, "MONTH")).toBe(3);
    expect(monthOtDays([], 0, 300, monthly, "MONTH")).toBe(0);
  });
  it("prices OT days × day rate × multiplier, to the paisa", () => {
    expect(overtimeDayPay(1, new Decimal(30000).dividedBy(31), new Decimal(2)).toFixed(2)).toBe("1935.48");
  });
});

describe("Reading a Day1…Day31 month grid", () => {
  const grid = (lines: string[][]) => ({ rows: lines.map((cells, i) => ({ rowNumber: i + 1, cells })) });
  const head = ["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...Array.from({ length: 31 }, (_, i) => `Day${i + 1}`)];

  it("turns each row into one line per day of the row's month", () => {
    const sheet = readAttendanceGrid(grid([head, ["96", "Hiren Kalyani", "11", "2026", "", "", "", "", "W", "W", ...Array(25).fill("P")]]));
    expect(sheet.headers).toEqual(["Employee Code", "Date", "Status"]);
    expect(sheet.rows).toHaveLength(30); // Day31 is not in November
    expect(sheet.rows[4].cells).toMatchObject({ "Employee Code": "96", Date: "05-11-2026", Status: "W" });
    expect(sheet.rows[0].cells.Status).toBe("");
  });

  it("uses the month being imported when the sheet has no AttMonth / AttYear", () => {
    const sheet = readAttendanceGrid(grid([["Emp Code", "Name", ...Array.from({ length: 31 }, (_, i) => String(i + 1))], ["E1", "A", "P"]]), { year: 2026, month: 2 });
    expect(sheet.rows).toHaveLength(28);
    expect(sheet.rows[0].cells.Date).toBe("01-02-2026");
  });
});

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("attendance-ot-rules-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const csvFile = (lines: string[]) => new File([`﻿${lines.join("\r\n")}\r\n`], "attendance.csv", { type: "text/csv" });

describe("Uploading the month grid, and OT taken as leave", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  const ids: Record<string, Types.ObjectId> = {};
  // The last finished month, so a month import is allowed.
  let year: number;
  let month: number;
  let days: Date[];

  const settings = async (changes: Record<string, unknown>) => {
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
  };

  it("sets up a workspace", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee } = await import("@/models/hr");
    const { todayIn } = await import("@/lib/hr/calendar");
    const res = await provisionWorkspace({
      legalName: "Grid Sheet Ltd",
      ownerName: "Owner",
      email: "owner@grid.test",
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
    const payload = verifyAccessToken((await login({ email: "owner@grid.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = { userId: new Types.ObjectId(payload.sub), businessId, roleId: new Types.ObjectId(payload.roleId), permissions: payload.permissions, branchIds: [], warehouseIds: [], products: payload.products } as AuthContext;
    const base = { businessId, dateOfJoining: new Date("2020-01-01"), employmentStatus: "CONFIRMED", basic: "30000", hra: "0", conveyance: "0", specialAllowance: "0", otherAllowance: "0" };
    ids.hiren = (await Employee.create({ ...base, employeeCode: "96", name: "Hiren Kalyani" }))._id;
    ids.test = (await Employee.create({ ...base, employeeCode: "TESTING", name: "Test Test" }))._id;

    const today = todayIn("Asia/Kolkata");
    const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;
    days = eachDay(monthRange(year, month).start, monthRange(year, month).end);
  });

  it("imports the grid: W is a weekly off, a blank day is absent when the setting says so", async () => {
    const { previewAttendanceImport, commitAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const { Attendance } = await import("@/models/hr");
    await settings({ importBlankAsAbsent: true, weeklyOffUnpaidIfAbsentMonth: true });

    // Hiren: present, W on Sundays, except the first full week's off moved to its Saturday and that Sunday left blank.
    const sat = days.find((d) => d.getUTCDay() === 6 && d.getUTCDate() + 1 <= days.length)!;
    const sun = days[sat.getUTCDate()]; // the next day
    const hiren = days.map((d) => (d === sat ? "W" : d === sun ? "" : d.getUTCDay() === 0 ? "W" : "P"));
    // Test: W on Sundays, every other day blank (absent the whole month).
    const test = days.map((d) => (d.getUTCDay() === 0 ? "W" : ""));
    const head = ["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...Array.from({ length: 31 }, (_, i) => `Day${i + 1}`)];
    const row = (code: string, name: string, cells: string[]) => [code, name, String(month), String(year), ...cells].join(",");
    const sheet = readAttendanceGrid(await parseImportGrid(csvFile([head.join(","), row("96", "Hiren Kalyani", hiren), row("testing", "Test Test", test)])), { year, month });
    expect(sheet.rows).toHaveLength(days.length * 2);

    const target = { kind: "monthly" as const, year, month };
    const preview = await previewAttendanceImport(ctx, target, sheet);
    expect(preview).toMatchObject({ errorRows: 0, missingHeaders: [] });
    expect(preview.rows.find((r) => String(r.values.Employee ?? "").startsWith("96") && String(r.summary).includes("(blank)"))).toBeTruthy();

    const res = await commitAttendanceImport(ctx, target, sheet);
    expect(res).toMatchObject({ employees: 2, days: days.length * 2, pendingApproval: false });
    const status = async (employeeId: Types.ObjectId, d: Date) => (await Attendance.findOne({ businessId, employeeId, date: d }).lean<{ status: string }>())?.status;
    expect(await status(ids.hiren, sat)).toBe("WEEKLY_OFF");
    expect(await status(ids.hiren, sun)).toBe("ABSENT");
    expect(await status(ids.test, days.find((d) => d.getUTCDay() === 1)!)).toBe("ABSENT"); // "testing" matched case-insensitively
  });

  it("the register: no weekly-off pay for the month absent throughout, while the setting is on", async () => {
    const { monthlyRegister } = await import("@/lib/hr/attendance");
    const sundays = days.filter((d) => d.getUTCDay() === 0).length;
    let reg = await monthlyRegister(ctx, year, month);
    const test = reg.rows.find((r) => r.employeeCode === "TESTING")!;
    expect(test.summary).toMatchObject({ weeklyOffs: sundays, unpaidWeeklyOffs: sundays });
    expect(test.payableDays).toBe(0);
    expect(reg.rows.find((r) => r.employeeCode === "96")!.payableDays).toBe(days.length - 1); // the blank Sunday

    await settings({ weeklyOffUnpaidIfAbsentMonth: false });
    reg = await monthlyRegister(ctx, year, month);
    expect(reg.rows.find((r) => r.employeeCode === "TESTING")!.payableDays).toBe(sundays);
  });

  it("a blank day is left as it is when the setting is off", async () => {
    const { previewAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    await settings({ importBlankAsAbsent: false });
    const head = ["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...Array.from({ length: 31 }, (_, i) => `Day${i + 1}`)];
    const sheet = readAttendanceGrid(await parseImportGrid(csvFile([head.join(","), ["96", "Hiren", String(month), String(year)].join(",")])), { year, month });
    const preview = await previewAttendanceImport(ctx, { kind: "monthly", year, month }, sheet);
    expect(preview.errorRows).toBe(0);
    expect(preview.rows.every((r) => r.summary === "Blank — left as it is")).toBe(true);
  });

  it("reports an unknown employee once, not for every day", async () => {
    const { previewAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const head = ["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...Array.from({ length: 31 }, (_, i) => `Day${i + 1}`)];
    const sheet = readAttendanceGrid(await parseImportGrid(csvFile([head.join(","), ["NOBODY", "X", String(month), String(year), "P", "P"].join(",")])), { year, month });
    const preview = await previewAttendanceImport(ctx, { kind: "monthly", year, month }, sheet);
    expect(preview.errorRows).toBe(1);
  });

  describe("OT days", () => {
    const YEAR = 2031;
    const MONTH = 3; // 2 March 2031 is a Sunday.
    const attend = async (employeeId: Types.ObjectId, day: string, workedMinutes: number) => {
      const { Attendance } = await import("@/models/hr");
      await Attendance.updateOne({ businessId, employeeId, date: toDay(day) }, { $set: { status: "PRESENT", workedMinutes, source: "MANUAL" } }, { upsert: true });
    };

    it("sets up an OT setting, a matrix crediting Comp Off, and two employees", async () => {
      const { Employee, OvertimeSetting, OtDayMatrix, LeaveType } = await import("@/models/hr");
      const settingId = (await OvertimeSetting.create({ businessId, name: "Double OT", rateMultiplier: "2" }))._id;
      const leaveTypeId = (await LeaveType.create({ businessId, code: "COFF", name: "Comp Off" }))._id;
      ids.coff = leaveTypeId;
      const matrixId = (
        await OtDayMatrix.create({
          businessId,
          code: "OTM-1",
          name: "Half and full",
          slabs: [
            { minHours: 4, otDays: 0.5 },
            { minHours: 8, otDays: 1 },
          ],
          leaveTypeId,
        })
      )._id;
      const base = { businessId, dateOfJoining: new Date("2020-01-01"), employmentStatus: "CONFIRMED", basic: "30000", hra: "0", conveyance: "0", specialAllowance: "0", otherAllowance: "0", otApplicable: true, otSettingId: settingId, otMatrixId: matrixId };
      ids.leave = (await Employee.create({ ...base, employeeCode: "OT-L", name: "Takes Leave", otApplicableAs: "LEAVE" }))._id;
      ids.pay = (await Employee.create({ ...base, employeeCode: "OT-P", name: "Takes Pay", otApplicableAs: "OVERTIME" }))._id;

      // A 9-hour shift: 5 h over → ½ day, 8 h over → 1 day, 1 h over → none.
      await attend(ids.leave, "2031-03-03", 540 + 300);
      await attend(ids.leave, "2031-03-04", 540 + 480);
      await attend(ids.leave, "2031-03-05", 540 + 60);
      await attend(ids.pay, "2031-03-03", 540 + 480);
    });

    it("Leave: OT days are not paid, and are credited to the matrix's leave type", async () => {
      const { overtimeCalculation, postOtLeave } = await import("@/lib/hr/overtime");
      const { balancesFor } = await import("@/lib/hr/leave");
      const r = await overtimeCalculation(ctx, { year: YEAR, month: MONTH });
      const leave = r.rows.find((x) => x.employeeCode === "OT-L")!;
      expect(leave).toMatchObject({ status: "AS_LEAVE", otDays: 1.5, amount: "0.00", leaveType: "Comp Off", credited: null });
      expect(r.totals).toMatchObject({ leaveEmployees: 1, leaveDays: 1.5 });

      expect(await postOtLeave(ctx, { year: YEAR, month: MONTH })).toMatchObject({ credited: 1, days: 1.5 });
      // Again: replaced, not added.
      await postOtLeave(ctx, { year: YEAR, month: MONTH });
      const coff = (await balancesFor(businessId, [ids.leave], YEAR)).get(String(ids.leave))!.find((b) => b.code === "COFF")!;
      expect(coff).toMatchObject({ otCredit: 1.5, available: 1.5 });
    });

    it("Overtime with a matrix: paid by OT days × day rate × multiplier", async () => {
      const { overtimeCalculation } = await import("@/lib/hr/overtime");
      const pay = (await overtimeCalculation(ctx, { year: YEAR, month: MONTH })).rows.find((x) => x.employeeCode === "OT-P")!;
      expect(pay).toMatchObject({ status: "PAYABLE", otDays: 1, paidBy: "DAYS", amount: "1935.48" });
    });

    it("the register shows the OT days, split by how they are taken", async () => {
      const { monthlyRegister } = await import("@/lib/hr/attendance");
      const reg = await monthlyRegister(ctx, YEAR, MONTH);
      expect(reg.rows.find((r) => r.employeeCode === "OT-L")!.overtime).toMatchObject({ as: "LEAVE", otDays: 1.5 });
      expect(reg.rows.find((r) => r.employeeCode === "OT-P")!.overtime).toMatchObject({ as: "OVERTIME", otDays: 1 });
      expect(reg.rows.find((r) => r.employeeCode === "96")!.overtime).toBeNull();
    });
  });
});
