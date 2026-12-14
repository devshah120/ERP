import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("attendance-month-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const csvFile = (lines: string[]) => new File([`﻿${lines.join("\r\n")}\r\n`], "attendance.csv", { type: "text/csv" });
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

describe("Monthly attendance: month grid import sheet and month reset", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let empA: Types.ObjectId;
  let empB: Types.ObjectId;
  // The last finished month, so a month import is allowed.
  let year: number;
  let month: number;
  let daysInMonth: number;
  const key = (d: number) => `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

  const count = async (employeeId?: Types.ObjectId) => {
    const { Attendance } = await import("@/models/hr");
    const { monthRange } = await import("@/lib/hr/calendar");
    const { start, end } = monthRange(year, month);
    return Attendance.countDocuments({ businessId, date: { $gte: start, $lte: end }, ...(employeeId ? { employeeId } : {}) });
  };

  it("sets up a workspace with two employees", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee } = await import("@/models/hr");
    const { todayIn } = await import("@/lib/hr/calendar");

    const res = await provisionWorkspace({
      legalName: "Vertical Sheet Ltd",
      ownerName: "Owner",
      email: "owner@vertical.test",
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
    const payload = verifyAccessToken((await login({ email: "owner@vertical.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = {
      userId: new Types.ObjectId(payload.sub),
      businessId,
      roleId: new Types.ObjectId(payload.roleId),
      permissions: payload.permissions,
      branchIds: [],
      warehouseIds: [],
      products: payload.products,
    } as AuthContext;
    empA = (await Employee.create({ businessId, employeeCode: "EMP-V-1", name: "Asha Vertical", dateOfJoining: new Date("2020-01-01") }))._id;
    empB = (await Employee.create({ businessId, employeeCode: "EMP-V-2", name: "Bharat Vertical", dateOfJoining: new Date("2020-01-01") }))._id;

    const today = todayIn("Asia/Kolkata");
    const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;
    daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  });

  it("builds the monthly template as a month grid: one row per employee, Day1 … Day31 across", async () => {
    const { attendanceImportTemplate } = await import("@/lib/hr/attendanceImport");
    const t = await attendanceImportTemplate(ctx, { kind: "monthly", year, month }, "csv");
    const lines = t.buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");

    const days = Array.from({ length: 31 }, (_, i) => `Day${i + 1}`);
    expect(lines[0]).toBe(["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...days].join(","));
    const rowA = lines.find((l) => l.startsWith("EMP-V-1,"))!.split(",");
    const rowB = lines.find((l) => l.startsWith("EMP-V-2,"))!.split(",");
    expect(lines).toHaveLength(3);
    expect(rowA.slice(0, 4)).toEqual(["EMP-V-1", "Asha Vertical", String(month), String(year)]);
    expect(rowB).toHaveLength(35);
    // Every day of the month is filled; the days past its end are blank.
    expect(rowA.slice(4, 4 + daysInMonth).every((c) => ["P", "W", "HO"].includes(c))).toBe(true);
    expect(rowA.slice(4 + daysInMonth).every((c) => c === "")).toBe(true);
  });

  it("imports the filled-in grid, every day under the right employee", async () => {
    const { attendanceImportTemplate, readAttendanceGrid, previewAttendanceImport, commitAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const target = { kind: "monthly" as const, year, month };
    const t = await attendanceImportTemplate(ctx, target, "csv");
    const lines = t.buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    // Bharat was absent on the 2nd and on a half day on the 3rd.
    const at = lines.findIndex((l) => l.startsWith("EMP-V-2,"));
    const cells = lines[at].split(",");
    cells[4 + 1] = "A";
    cells[4 + 2] = "HD";
    lines[at] = cells.join(",");

    const sheet = readAttendanceGrid(await parseImportGrid(csvFile(lines)), { year, month });
    expect(sheet.rows).toHaveLength(daysInMonth * 2);
    expect(sheet.rows.every((r) => ["EMP-V-1", "EMP-V-2"].includes(r.cells["Employee Code"]))).toBe(true);

    const preview = await previewAttendanceImport(ctx, target, sheet);
    expect(preview).toMatchObject({ errorRows: 0, validRows: daysInMonth * 2, missingHeaders: [] });

    const res = await commitAttendanceImport(ctx, target, sheet);
    expect(res).toMatchObject({ employees: 2, days: daysInMonth * 2, pendingApproval: false });

    const { Attendance } = await import("@/models/hr");
    const { toDay } = await import("@/lib/hr/calendar");
    expect((await Attendance.findOne({ businessId, employeeId: empB, date: toDay(key(2)) }).lean<{ status: string }>())!.status).toBe("ABSENT");
    expect((await Attendance.findOne({ businessId, employeeId: empB, date: toDay(key(3)) }).lean<{ status: string }>())!.status).toBe("HALF_DAY");
  });

  it("still reads the vertical layout, and a grid upload keeps a day's saved In / Out", async () => {
    const { attendanceImportTemplate, readAttendanceGrid, commitAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const { Attendance } = await import("@/models/hr");
    const { toDay } = await import("@/lib/hr/calendar");
    const target = { kind: "monthly" as const, year, month };
    const vertical = readAttendanceGrid(
      await parseImportGrid(csvFile(["Employee Code,EMP-V-2,Employee Name,Bharat Vertical", "Date,Day,Status,In,Out,Worked,Late,Note", `${dmy(key(4))},,P,09:30,18:45,,,typed`]))
    );
    expect(await commitAttendanceImport(ctx, target, vertical)).toMatchObject({ days: 1 });

    // The grid has only a status: the 4th turned into a half day keeps its times and note.
    const lines = (await attendanceImportTemplate(ctx, target, "csv")).buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    const at = lines.findIndex((l) => l.startsWith("EMP-V-2,"));
    const cells = lines[at].split(",");
    expect(cells[4 + 3]).toBe("P");
    cells[4 + 3] = "HD";
    lines[at] = cells.join(",");
    await commitAttendanceImport(ctx, target, readAttendanceGrid(await parseImportGrid(csvFile(lines)), { year, month }));
    expect(await Attendance.findOne({ businessId, employeeId: empB, date: toDay(key(4)) }).lean()).toMatchObject({ status: "HALF_DAY", checkIn: "09:30", checkOut: "18:45", notes: "typed" });
  });

  it("still reads the older flat layout (one row per employee per day)", async () => {
    const { readAttendanceGrid, previewAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const sheet = readAttendanceGrid(
      await parseImportGrid(csvFile(["Employee Code,Employee Name,Date,Status,In,Out,Worked,Late,Note", `EMP-V-1,Asha,${key(4)},HD,,,,,`, `EMP-V-2,Bharat,${dmy(key(4))},P,,,,,`]))
    );
    expect(sheet.rows.map((r) => r.cells["Employee Code"])).toEqual(["EMP-V-1", "EMP-V-2"]);
    const preview = await previewAttendanceImport(ctx, { kind: "monthly", year, month }, sheet);
    expect(preview.errorRows).toBe(0);
    expect(preview.rows.map((r) => r.values.Date)).toEqual([dmy(key(4)), dmy(key(4))]);
  });

  it("builds an In & Out grid for the month and imports typed punches, the status worked out from them", async () => {
    const { attendanceImportTemplate, readAttendanceGrid, previewAttendanceImport, commitAttendanceImport } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await import("@/lib/import/service");
    const { Attendance } = await import("@/models/hr");
    const { toDay } = await import("@/lib/hr/calendar");
    const target = { kind: "monthly" as const, year, month, layout: "punches" as const };
    const t = await attendanceImportTemplate(ctx, target, "csv");
    expect(t.filename).toContain("in-out");
    const lines = t.buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    const dayCols = Array.from({ length: 31 }, (_, i) => [`Day${i + 1} In`, `Day${i + 1} Out`]).flat();
    expect(lines[0]).toBe(["EmpCode", "EmployeeName", "AttMonth", "AttYear", ...dayCols].join(","));
    expect(lines).toHaveLength(3);
    const inAt = (d: number) => 4 + (d - 1) * 2;
    const rowOf = (code: string) => lines.findIndex((l) => l.startsWith(`${code},`));

    // The 4th was made a half day by hand despite 09:30–18:45: its code in In, Out blank (the times are kept).
    const b = lines[rowOf("EMP-V-2")].split(",");
    expect(b[inAt(4)]).toMatch(/^HD/);
    expect(b[inAt(4) + 1]).toBe("");
    // Days past the month's end are blank.
    expect(b.slice(inAt(daysInMonth + 1)).every((c) => c === "")).toBe(true);

    // Asha's plain P days (saved without times): type punches over two of them.
    const a = lines[rowOf("EMP-V-1")].split(",");
    const pDays = Array.from({ length: daysInMonth }, (_, i) => i + 1).filter((d) => d > 4 && a[inAt(d)] === "P");
    expect(pDays.length).toBeGreaterThan(2);
    const [full, half, absent] = pDays;
    [a[inAt(full)], a[inAt(full) + 1]] = ["09:00", "18:30"];
    [a[inAt(half)], a[inAt(half) + 1]] = ["09:00", "13:30"];
    a[inAt(absent)] = "A";
    lines[rowOf("EMP-V-1")] = a.join(",");

    const sheet = readAttendanceGrid(await parseImportGrid(csvFile(lines)), { year, month });
    expect(sheet.rows).toHaveLength(daysInMonth * 2);
    const preview = await previewAttendanceImport(ctx, target, sheet);
    expect(preview.rows.flatMap((r) => r.errors)).toEqual([]);
    await commitAttendanceImport(ctx, target, sheet);

    const saved = async (d: number) => Attendance.findOne({ businessId, employeeId: empA, date: toDay(key(d)) }).lean<Record<string, unknown>>();
    expect(await saved(full)).toMatchObject({ status: "PRESENT", checkIn: "09:00", checkOut: "18:30" });
    // 4½ hours: a half day, present in the 1st half.
    expect(await saved(half)).toMatchObject({ status: "HALF_DAY", presentHalf: "FIRST", checkIn: "09:00", checkOut: "13:30" });
    expect(await saved(absent)).toMatchObject({ status: "ABSENT" });
    // Untouched days changed nothing: the hand-made half day keeps its times.
    expect(await Attendance.findOne({ businessId, employeeId: empB, date: toDay(key(4)) }).lean()).toMatchObject({ status: "HALF_DAY", checkIn: "09:30", checkOut: "18:45" });

    // Downloaded again, the typed days show their times; uploading it unchanged saves nothing.
    const again = (await attendanceImportTemplate(ctx, target, "csv")).buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    const a2 = again[again.findIndex((l) => l.startsWith("EMP-V-1,"))].split(",");
    expect([a2[inAt(full)], a2[inAt(full) + 1]]).toEqual(["09:00", "18:30"]);
    const unchanged = await previewAttendanceImport(ctx, target, readAttendanceGrid(await parseImportGrid(csvFile(again)), { year, month }));
    expect(unchanged.errorRows).toBe(0);
    expect(unchanged.rows.every((r) => !r.summary || !r.summary.startsWith("Replaces"))).toBe(true);
  });

  it("counts, then resets one employee's month, keeping approved leave", async () => {
    const { Attendance, AuditLog } = await import("@/models").then((m) => ({ Attendance: m.Attendance, AuditLog: m.AuditLog }));
    const { toDay } = await import("@/lib/hr/calendar");
    const { resetMonthAttendance, resetMonthSchema } = await import("@/lib/hr/attendance");
    // The 5th is on approved leave.
    await Attendance.updateOne({ businessId, employeeId: empA, date: toDay(key(5)) }, { $set: { status: "LEAVE", leaveApplicationId: new Types.ObjectId() } });

    const input = resetMonthSchema.parse({ year, month, scope: "EMPLOYEE", employeeId: String(empA), reason: "Wrong file imported" });
    const counted = await resetMonthAttendance(ctx, input, { dryRun: true });
    expect(counted).toEqual({ deleted: daysInMonth - 1, employees: 1, keptLeave: 1 });
    expect(await count(empA)).toBe(daysInMonth); // a count writes nothing

    const done = await resetMonthAttendance(ctx, input);
    expect(done).toMatchObject({ deleted: daysInMonth - 1, employees: 1 });
    expect(await count(empA)).toBe(1); // only the leave day
    expect(await count(empB)).toBe(daysInMonth); // the other employee is untouched

    const log = await AuditLog.findOne({ businessId, module: "hr.attendance", action: "DELETE" }).lean<{ reason: string; oldValue: { days: unknown[] } }>();
    expect(log!.reason).toBe("Wrong file imported");
    expect(log!.oldValue.days).toHaveLength(daysInMonth - 1);
  });

  it("needs a reason and an employee for a one-employee reset", async () => {
    const { resetMonthSchema } = await import("@/lib/hr/attendance");
    expect(resetMonthSchema.safeParse({ year, month, scope: "ALL", reason: "" }).success).toBe(false);
    expect(resetMonthSchema.safeParse({ year, month, scope: "EMPLOYEE", reason: "Re-import" }).success).toBe(false);
  });

  it("refuses a month whose payroll is approved, and resets everyone's otherwise", async () => {
    const { PayrollRun } = await import("@/models/hr");
    const { monthRange } = await import("@/lib/hr/calendar");
    const { resetMonthAttendance, resetMonthSchema } = await import("@/lib/hr/attendance");
    const all = resetMonthSchema.parse({ year, month, scope: "ALL", reason: "Start the month again" });
    const { start, end } = monthRange(year, month);
    const run = await PayrollRun.create({ businessId, runNumber: "PR-TEST-1", year, month, periodStart: start, periodEnd: end, status: "APPROVED" });
    await expect(resetMonthAttendance(ctx, all)).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    expect(await count(empB)).toBe(daysInMonth);

    await PayrollRun.updateOne({ _id: run._id }, { $set: { status: "CANCELLED" } });
    const done = await resetMonthAttendance(ctx, all);
    expect(done).toMatchObject({ deleted: daysInMonth, employees: 1, keptLeave: 1 });
    expect(await count()).toBe(1);
  });
});
