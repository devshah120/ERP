import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import Decimal from "decimal.js";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("labour-structure-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

describe("Contractor salary structure (real replica set)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  let contractorId: string;
  let structureId: string;
  let runId: string;

  it("sets up a contractor with a month of attendance and a structure with an added head", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Contractor, ContractWorker, ContractAttendance } = await import("@/models/contractLabour");
    const { SalaryStructure, SalaryHead } = await import("@/models/hr");
    const products = ["HRMS"] as Any;
    const res = await provisionWorkspace({
      legalName: "Structure Mills Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@labour-structure.test",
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

    await SalaryHead.create({ businessId, code: "DA", name: "Dearness allowance", pfApplicable: true });
    structureId = String(
      (
        await SalaryStructure.create({
          businessId,
          code: "LAB",
          name: "Labour",
          roundingDecimals: 2,
          lines: [
            { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 60 },
            { component: "DA", calcType: "BALANCE", value: 0 },
          ],
        })
      )._id
    );
    contractorId = String((await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500" }))._id);
    const workers = await ContractWorker.insertMany([
      { businessId, workerCode: "W-1", name: "Asha", contractorIds: [contractorId] },
      { businessId, workerCode: "W-2", name: "Bala", contractorIds: [contractorId] },
    ]);
    await ContractAttendance.insertMany(
      workers.flatMap((w, k) =>
        Array.from({ length: 10 + k * 5 }, (_, i) => ({ businessId, workerId: w._id, contractorId, date: new Date(Date.UTC(2026, 9, i + 1)), status: "PRESENT" }))
      )
    );
  });

  it("lists contractors and assigns the structure in bulk", async () => {
    const { contractorStructures, contractorStructureListSchema, assignContractorStructure } = await import("@/lib/hr/contractorStructures");
    const before = await contractorStructures(ctx, contractorStructureListSchema.parse({}));
    expect(before.withoutStructure).toBe(1);
    expect(before.structures[0]).toMatchObject({ code: "LAB", count: 0, lines: "Basic 60% of gross · Dearness allowance balance" });

    expect(await assignContractorStructure(ctx, { ids: [contractorId], salaryStructureId: structureId })).toEqual({ updated: 1, structure: "Labour" });
    const after = await contractorStructures(ctx, contractorStructureListSchema.parse({ structure: structureId }));
    expect(after.items.map((i) => i.salaryStructureId)).toEqual([structureId]);
  });

  it("splits each worker's wages into the heads on the draft", async () => {
    const { generateLabourPayroll, getLabourRun } = await import("@/lib/hr/labourPayroll");
    const gen = await generateLabourPayroll(ctx, { year: 2026, month: 10 });
    runId = gen.created[0].id;
    const view = await getLabourRun(ctx, runId);
    expect(view.run.salaryStructure).toEqual({ code: "LAB", name: "Labour" });
    expect(view.run.heads).toEqual([
      { code: "BASIC", name: "Basic", total: "7500.00" },
      { code: "DA", name: "Dearness allowance", total: "5000.00" },
    ]);
    const asha = view.slips.find((s) => s.workerCode === "W-1")!;
    expect(asha.wages).toBe("5000.00");
    expect(asha.heads).toEqual({ BASIC: "3000.00", DA: "2000.00" });
    for (const s of view.slips) expect(Object.values(s.heads).reduce((t, v) => t.plus(v), new Decimal(0)).toFixed(2)).toBe(s.wages);
    expect(view.structureChanged).toBe(false);
  });

  it("shows the draft out of date when the structure changes, refuses approval, and recalculates", async () => {
    const { SalaryStructure } = await import("@/models/hr");
    const { labourPayrollMonth, approveLabourRun, recomputeLabourRun, getLabourRun } = await import("@/lib/hr/labourPayroll");
    await SalaryStructure.updateOne({ _id: structureId }, { $set: { "lines.0.value": 50 } });

    const month = await labourPayrollMonth(ctx, 2026, 10);
    expect(month.rows[0]).toMatchObject({ structureChanged: true });
    expect(month.toGenerate).toBe(1);
    await expect(approveLabourRun(ctx, runId)).rejects.toMatchObject({ code: "LABOUR_PAYROLL_STALE" });

    await recomputeLabourRun(ctx, runId);
    const view = await getLabourRun(ctx, runId);
    expect(view.structureChanged).toBe(false);
    expect(view.slips.find((s) => s.workerCode === "W-1")!.heads).toEqual({ BASIC: "2500.00", DA: "2500.00" });
  });

  it("prints the heads on the wage sheet", async () => {
    const { labourRunForPrint } = await import("@/lib/hr/labourPayroll");
    const { renderWageSheetPdf } = await import("@/lib/hr/labourWagesPdf");
    const pdf = await renderWageSheetPdf(await labourRunForPrint(ctx, runId));
    expect(pdf.byteLength).toBeGreaterThan(1000);
  });

  it("refuses to delete a structure contractors are on", async () => {
    const { DELETE_RULES } = await import("@/lib/recover/dependencies");
    const { SalaryStructure } = await import("@/models/hr");
    const doc = await SalaryStructure.findById(structureId).lean<Any>();
    const blockers = await DELETE_RULES["hr-salary-structures"].check(businessId, doc, { cascade: false } as Any);
    expect(blockers).toEqual([expect.objectContaining({ label: "contractor(s) using it", count: 1 })]);
  });

  it("takes contractors off a structure", async () => {
    const { assignContractorStructure } = await import("@/lib/hr/contractorStructures");
    const { labourPayrollMonth } = await import("@/lib/hr/labourPayroll");
    expect(await assignContractorStructure(ctx, { ids: [contractorId], salaryStructureId: null })).toEqual({ updated: 1, structure: null });
    expect((await labourPayrollMonth(ctx, 2026, 10)).rows[0]).toMatchObject({ structureChanged: true });
  });
});
