import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";
import type { ParsedSheet } from "@/lib/import/service";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("leave-balance-upload-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Leave Balance Upload Sheet: download, change in Excel, check, upload. */
describe("Leave balance upload sheet", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  let pl: Types.ObjectId;
  let asha: Types.ObjectId;
  let ravi: Types.ObjectId;

  const sheet = (headers: string[], rows: string[][]): ParsedSheet => ({
    headers,
    rows: rows.map((cells, i) => ({ rowNumber: i + 2, cells: Object.fromEntries(headers.map((h, j) => [h, cells[j] ?? ""])) })),
  });

  it("sets up a leave type credited through a grade's leave group and three employees", async () => {
    const { Employee, LeaveType, HrGrade, LeaveGroup, GradeLeaveGroup, LeaveAllocation } = await import("@/models/hr");
    const live = { businessId, deletedAt: null, status: "ACTIVE" };
    const add = async (model: { collection: { insertOne: (d: object) => Promise<{ insertedId: unknown }> } }, doc: object) => (await model.collection.insertOne(doc)).insertedId as Types.ObjectId;
    pl = await add(LeaveType as never, { ...live, code: "PL", name: "Privilege leave", isPaid: true, prorateForJoiners: false });
    const grade = await add(HrGrade as never, { ...live, code: "G1", name: "Staff" });
    const group = await add(LeaveGroup as never, { ...live, code: "LG1", name: "Staff", leaveTypes: [{ leaveTypeId: pl, annualQuota: 12 }] });
    await add(GradeLeaveGroup as never, { ...live, gradeId: grade, leaveGroupId: group });
    asha = await add(Employee as never, { ...live, employeeCode: "E1", name: "Asha", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2020-01-01"), gradeId: grade });
    ravi = await add(Employee as never, { ...live, employeeCode: "E2", name: "Ravi", employmentStatus: "CONFIRMED", dateOfJoining: new Date("2020-01-01"), gradeId: grade });
    await add(Employee as never, { ...live, employeeCode: "E3", name: "Left", employmentStatus: "RESIGNED", gradeId: grade });
    await add(LeaveAllocation as never, { businessId, employeeId: ravi, leaveTypeId: pl, year: 2032, allocated: 10, carriedForward: 1, notes: "agreed" });
  });

  it("downloads every employee on the rolls with their current figures, and an unchanged sheet changes nothing", async () => {
    const { leaveBalanceTemplate, importLeaveBalances } = await import("@/lib/hr/leaveBalanceUpload");
    const { parseImportFile } = await import("@/lib/import/service");
    const buf = await leaveBalanceTemplate(ctx, 2032);
    const parsed = await parseImportFile(new File([new Uint8Array(buf)], "Leave-balances-2032.xlsx"));
    expect(parsed.headers).toEqual(["Employee Code", "Employee Name", "PL Granted", "PL Carried"]);
    expect(parsed.rows.map((r) => [r.cells["Employee Code"], r.cells["PL Granted"], r.cells["PL Carried"]])).toEqual([
      ["E1", "12", "0"],
      ["E2", "10", "1"],
    ]);
    const r = await importLeaveBalances(ctx, parsed, 2032, true);
    expect(r.errors).toEqual([]);
    expect(r.changes).toEqual([]);
    expect(r.committed).toBe(false);
  });

  it("checks without saving, then saves only the figures that changed", async () => {
    const { importLeaveBalances } = await import("@/lib/hr/leaveBalanceUpload");
    const { LeaveAllocation } = await import("@/models/hr");
    // Asha: carry-forward only (the grant stays the group's quota); Ravi: a new grant, blank carry left alone.
    const s = sheet(["Employee Code", "Employee Name", "PL Granted", "PL Carried"], [
      ["e1", "Asha", "12", "4.5"],
      ["E2", "Ravi", "15", ""],
    ]);
    const check = await importLeaveBalances(ctx, s, 2032, false);
    expect(check.errors).toEqual([]);
    expect(check.committed).toBe(false);
    expect(check.changes).toEqual([
      { employeeCode: "E1", name: "Asha", code: "PL", grantedBefore: 12, grantedAfter: 12, carriedBefore: 0, carriedAfter: 4.5, used: 0, availableAfter: 16.5 },
      { employeeCode: "E2", name: "Ravi", code: "PL", grantedBefore: 10, grantedAfter: 15, carriedBefore: 1, carriedAfter: 1, used: 0, availableAfter: 16 },
    ]);
    expect(await LeaveAllocation.countDocuments({ businessId, employeeId: asha })).toBe(0);

    const saved = await importLeaveBalances(ctx, s, 2032, true);
    expect(saved.committed).toBe(true);
    const a = await LeaveAllocation.findOne({ businessId, employeeId: asha, leaveTypeId: pl, year: 2032 }).lean<{ allocated: number | null; carriedForward: number }>();
    expect(a).toMatchObject({ allocated: null, carriedForward: 4.5 });
    const b = await LeaveAllocation.findOne({ businessId, employeeId: ravi, leaveTypeId: pl, year: 2032 }).lean<{ allocated: number | null; carriedForward: number; notes: string }>();
    expect(b).toMatchObject({ allocated: 15, carriedForward: 1, notes: "agreed" });
  });

  it("lists every problem and saves nothing while any remain", async () => {
    const { importLeaveBalances } = await import("@/lib/hr/leaveBalanceUpload");
    const s = sheet(["Employee Code", "PL Granted", "XX Granted", "Remarks"], [
      ["E1", "1.3"],
      ["E9", "5"],
      ["E3", "5"],
      ["E2", "abc"],
      ["E2", "5"],
      ["", "5"],
    ]);
    const r = await importLeaveBalances(ctx, s, 2032, true);
    expect(r.committed).toBe(false);
    expect(r.errors.map((e) => `${e.row}: ${e.message}`)).toEqual([
      '1: "XX" (column "XX Granted") is not an active leave type code.',
      '1: Column "Remarks" is not "<leave type code> Granted" or "<leave type code> Carried".',
      "2: PL Granted: 1.3: use whole or half days.",
      "3: No employee with code E9.",
      "4: E3 is not on the rolls (left or not yet confirmed as joined).",
      '5: PL Granted: "abc" is not a number of days.',
      "6: E2 appears more than once.",
      "7: Employee Code is blank.",
    ]);
  });
});
