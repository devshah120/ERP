import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("labour-import-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const HEADERS = ["Worker Code", "Worker Name", "Contractor Code", "Date", "Status", "In", "Out", "Note"];
const sheet = (rows: Record<string, string>[]) => ({ headers: HEADERS, rows: rows.map((cells, i) => ({ rowNumber: i + 2, cells })) });

describe("Labour attendance import (real replica set)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  const con: Record<string, string> = {};
  const worker: Record<string, string> = {};

  it("sets up two contractors and their workers", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    const products = ["HRMS"] as Any;
    const res = await provisionWorkspace({
      legalName: "Import Mills Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@labour-import.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products,
      plan: "STARTER",
      maxEmployees: 50,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    });
    businessId = new Types.ObjectId(res.businessId);
    const owner = await User.findOne({ businessId }).lean<Any>();
    ctx = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products };
    con.ram = String((await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500" }))._id);
    con.shyam = String((await Contractor.create({ businessId, contractorCode: "CON-2", name: "Shyam Labour", defaultDailyWage: "400" }))._id);
    worker.a = String((await ContractWorker.create({ businessId, workerCode: "W-A", name: "Asha", contractorIds: [con.ram] }))._id);
    worker.b = String((await ContractWorker.create({ businessId, workerCode: "W-B", name: "Bala", contractorIds: [con.ram, con.shyam] }))._id);
  });

  it("checks a daily file row by row and saves nothing on preview", async () => {
    const { previewLabourAttendanceImport } = await import("@/lib/hr/labourAttendanceImport");
    const { ContractAttendance } = await import("@/models/contractLabour");
    const target = { kind: "daily" as const, date: "2026-10-05", year: 2026, month: 10 };
    const res = await previewLabourAttendanceImport(
      ctx,
      target,
      sheet([
        { "Worker Code": "W-A", Date: "2026-10-05", Status: "P", In: "09:30", Out: "20:30" },
        { "Worker Code": "W-B", "Contractor Code": "CON-2", Date: "05-10-2026", Status: "A" },
        { "Worker Code": "W-A", "Contractor Code": "CON-2", Date: "2026-10-06", Status: "P" },
        { "Worker Code": "W-X", Date: "2026-10-05", Status: "OD" },
      ])
    );
    expect(res.validRows).toBe(2);
    expect(res.errorRows).toBe(2);
    expect(res.rows[2].errors.map((e) => e.column)).toEqual(["Date"]);
    expect(res.rows[3].errors.map((e) => e.column)).toEqual(["Worker Code"]);
    expect(await ContractAttendance.countDocuments({ businessId })).toBe(0);
  });

  it("refuses a contractor the worker does not work for", async () => {
    const { previewLabourAttendanceImport } = await import("@/lib/hr/labourAttendanceImport");
    const res = await previewLabourAttendanceImport(
      ctx,
      { kind: "daily", date: "2026-10-05", year: 2026, month: 10 },
      sheet([{ "Worker Code": "W-A", "Contractor Code": "CON-2", Date: "2026-10-05", Status: "P" }])
    );
    expect(res.rows[0].errors[0]).toMatchObject({ column: "Contractor Code" });
  });

  it("saves a monthly file per worker, works out overtime, and skips unchanged rows next time", async () => {
    const { commitLabourAttendanceImport, previewLabourAttendanceImport } = await import("@/lib/hr/labourAttendanceImport");
    const { ContractAttendance } = await import("@/models/contractLabour");
    const target = { kind: "monthly" as const, year: 2026, month: 10 };
    const file = sheet([
      { "Worker Code": "W-A", Date: "2026-10-01", Status: "P", In: "09:30", Out: "20:30" },
      { "Worker Code": "W-A", Date: "2026-10-02", Status: "HD" },
      { "Worker Code": "W-B", "Contractor Code": "Shyam Labour", Date: "2026-10-01", Status: "P" },
      { "Worker Code": "W-B", Date: "2026-10-02" },
    ]);
    const out = await commitLabourAttendanceImport(ctx, target, file);
    expect(out).toMatchObject({ workers: 2, days: 3, held: 0 });

    const rows = await ContractAttendance.find({ businessId }).sort({ workerId: 1, date: 1 }).lean<Any[]>();
    const a1 = rows.find((r) => String(r.workerId) === worker.a && r.date.getUTCDate() === 1);
    expect(a1).toMatchObject({ status: "PRESENT", checkIn: "09:30", checkOut: "20:30" });
    expect(a1.overtimeMinutes).toBeGreaterThan(0);
    expect(String(rows.find((r) => String(r.workerId) === worker.b)!.contractorId)).toBe(con.shyam);
    expect(rows).toHaveLength(3); // the blank row is left as it is

    const again = await previewLabourAttendanceImport(ctx, target, file);
    expect(again).toMatchObject({ duplicateRows: 3, validRows: 1, errorRows: 0 }); // the blank row: left as it is
  });

  it("takes the Overtime typed in for a day given with a Status and no In / Out", async () => {
    const { commitLabourAttendanceImport, previewLabourAttendanceImport, parseOvertime } = await import("@/lib/hr/labourAttendanceImport");
    const { ContractAttendance } = await import("@/models/contractLabour");
    expect([parseOvertime("2:30"), parseOvertime("2h 30m"), parseOvertime("150m"), parseOvertime("2.5"), parseOvertime("2h")]).toEqual([150, 150, 150, 150, 120]);
    expect(parseOvertime("")).toBe("");
    expect(parseOvertime("lots")).toBeNull();

    const target = { kind: "monthly" as const, year: 2026, month: 10 };
    const file = {
      headers: [...HEADERS, "Overtime"],
      rows: ([
        { "Worker Code": "W-A", Date: "2026-10-03", Status: "P", Overtime: "2:30" },
        { "Worker Code": "W-A", Date: "2026-10-05", Status: "HD", Overtime: "1.5" },
        { "Worker Code": "W-A", Date: "2026-10-06", Status: "A", Overtime: "2" },
        { "Worker Code": "W-A", Date: "2026-10-07", Overtime: "2" },
        { "Worker Code": "W-A", Date: "2026-10-08", Status: "P", Overtime: "two" },
      ] as Record<string, string>[]).map((cells, i) => ({ rowNumber: i + 2, cells })),
    };
    const preview = await previewLabourAttendanceImport(ctx, target, file);
    expect(preview.rows.map((r) => r.errors.map((e) => e.column))).toEqual([[], [], ["Overtime"], ["Status"], ["Overtime"]]);
    expect(preview.rows[0].summary).toContain("OT 2h 30m");

    const ok = { ...file, rows: file.rows.slice(0, 2) };
    expect(await commitLabourAttendanceImport(ctx, target, ok)).toMatchObject({ workers: 1, days: 2 });
    const day = (d: number) => ContractAttendance.findOne({ businessId, workerId: worker.a, date: new Date(`2026-10-0${d}T00:00:00Z`) }).lean<Any>();
    expect(await day(3)).toMatchObject({ status: "PRESENT", checkIn: "", overtimeMinutes: 150, overtimeManual: true });
    expect(await day(5)).toMatchObject({ status: "HALF_DAY", overtimeMinutes: 90, overtimeManual: true });
    expect(await previewLabourAttendanceImport(ctx, target, ok)).toMatchObject({ duplicateRows: 2 });
  });

  it("builds a template that leaves unmarked working days blank", async () => {
    const { labourAttendanceImportTemplate } = await import("@/lib/hr/labourAttendanceImport");
    const t = await labourAttendanceImportTemplate(ctx, { kind: "monthly", year: 2026, month: 10, contractorId: con.shyam }, "csv");
    const lines = t.buffer.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Worker Code,Worker Name,Contractor Code,Date,Status,In,Out,Worked,Overtime,Note");
    expect(lines.every((l, i) => i === 0 || l.startsWith("W-B,"))).toBe(true); // only the contractor's workers
    // Dates in the template read DD-MM-YYYY.
    expect(lines).toContain("W-B,Bala,CON-2,01-10-2026,P,,,,,");
    expect(lines.find((l) => l.includes(",07-10-2026,"))).toBe("W-B,Bala,CON-2,07-10-2026,,,,,,");
  });
});
