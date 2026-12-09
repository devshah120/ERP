import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("salary-heads-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

describe("Salary heads added by the workspace", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let headId = "";
  let structureId = "";
  let employeeId = "";

  const resource = async (key: string) => {
    const { getResource } = await import("@/lib/resources/registry");
    const def = getResource(key);
    if (!def) throw new Error(`no resource ${key}`);
    return def;
  };
  const create = async (key: string, body: Record<string, unknown>) => {
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const res = await createResourceRecord(await resource(key), ctx, body);
    if (!("doc" in res)) throw new Error("held for approval");
    return res.doc as Doc;
  };
  const money = (v: unknown) => Number(String(v)).toFixed(2);
  const amounts = (rows: Doc[] | undefined) => (rows ?? []).map((r) => [r.code, money(r.amount)]);

  it("sets up a workspace", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const res = await provisionWorkspace({
      legalName: "Salary Heads Ltd",
      ownerName: "Owner",
      email: "owner@heads.test",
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
    const payload = verifyAccessToken((await login({ email: "owner@heads.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = { userId: new Types.ObjectId(payload.sub), businessId, roleId: new Types.ObjectId(payload.roleId), permissions: payload.permissions, branchIds: [], warehouseIds: [], products: payload.products } as AuthContext;
  });

  it("adds a head, refusing codes taken by built-in heads, payslip lines and pay components", async () => {
    const head = await create("hr-salary-heads", { code: "da", name: "Dearness allowance", pfApplicable: true });
    headId = head.id;
    expect(head.code).toBe("DA");
    await expect(create("hr-salary-heads", { code: "BASIC", name: "Another basic" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(create("hr-salary-heads", { code: "PF", name: "Not PF" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await create("hr-pay-components", { code: "FESTIVE", name: "Festival bonus", kind: "EARNING" });
    await expect(create("hr-salary-heads", { code: "FESTIVE", name: "Festival head" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(create("hr-pay-components", { code: "DA", name: "DA component", kind: "EARNING" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("lets a structure split into the added head, but not into an unknown one", async () => {
    const lines = [
      { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 40 },
      { component: "DA", calcType: "PERCENT_OF_BASIC", value: 10 },
      { component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 },
      { component: "SPECIAL", calcType: "BALANCE", value: 0 },
    ];
    structureId = (await create("hr-salary-structures", { name: "Staff with DA", lines })).id;
    await expect(create("hr-salary-structures", { name: "Unknown head", lines: [...lines, { component: "XYZ", calcType: "FIXED", value: 100 }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("splits an employee's salary into it, and pays it with PF on basic + DA", async () => {
    const { HrDepartment, Designation, HrGrade, Shift, Payslip } = await import("@/models/hr");
    const { createRun } = await import("@/lib/hr/payroll");
    const ref = async (m: Doc, extra: Record<string, unknown> = {}) => String(((await m.findOne({ businessId }).lean()) ?? (await m.create({ businessId, name: "Test", ...extra })))._id);
    const emp = await create("hr-employees", {
      name: "Deepa Rao",
      employeeCode: "EMP-DA1",
      phone: "9820000001",
      dateOfJoining: "2030-01-01",
      probationEndDate: "2030-06-30",
      confirmationDate: "2030-07-01",
      employmentStatus: "CONFIRMED",
      departmentId: await ref(HrDepartment),
      designationId: await ref(Designation),
      gradeId: await ref(HrGrade),
      shiftId: await ref(Shift, { startTime: "09:00", endTime: "18:00" }),
      workLocation: "Head office",
      salaryStructureId: structureId,
      salaryAmount: "30000",
      esiApplicable: false,
    });
    employeeId = emp.id;
    expect(money(emp.basic)).toBe("12000.00");
    expect(money(emp.hra)).toBe("4800.00");
    expect(money(emp.specialAllowance)).toBe("12000.00");
    expect(amounts(emp.extraHeads)).toEqual([["DA", "1200.00"]]);

    // A mid-month revision of DA alone: March pays it day by day (15 days at 1,200, 16 at 2,000).
    const { recordChange } = await import("@/lib/hr/history");
    await recordChange(ctx, employeeId, { changeType: "SALARY_REVISION", effectiveDate: "2031-03-16", reason: "DA revision", changes: { extraHeads: [{ code: "DA", amount: "2000" }] } });

    await createRun(ctx, { month: 3, year: 2031, notes: "" });
    const slip = await Payslip.findOne({ businessId, employeeId: new Types.ObjectId(employeeId) }).lean<Doc>();
    const line = (code: string) => slip.earnings.find((l: Doc) => l.code === code);
    expect(line("DA").label).toBe("Dearness allowance");
    expect(money(line("DA").amount)).toBe("1612.90");
    expect(amounts(slip.structure.extraHeads)).toEqual([["DA", "1612.90"]]);
    expect(slip.structure.revisedOn.length).toBe(1);
    // PF wages: basic 12,000 + DA 1,612.90, capped at the ₹15,000 ceiling.
    expect(money(slip.pfWages)).toBe("13612.90");
    expect(money(slip.grossEarnings)).toBe("30412.90");
  });

  it("shows the head in the employee's history", async () => {
    const { employmentHistory } = await import("@/lib/hr/history");
    const h = await employmentHistory(ctx, employeeId);
    const revision = h.items.find((c) => c.changeType === "SALARY_REVISION")!;
    expect(revision.changes).toEqual([expect.objectContaining({ field: "extraHeads", from: "Dearness allowance 1200.00", to: "Dearness allowance 2000.00" })]);
    expect(h.options.salaryHeads).toEqual([{ code: "DA", name: "Dearness allowance" }]);
  });

  it("keeps a head in use: its code can't change and it can't be deleted", async () => {
    const { updateResourceRecord, deleteResourceRecord } = await import("@/lib/resources/handlers");
    const def = await resource("hr-salary-heads");
    await expect(updateResourceRecord(def, ctx, headId, { code: "DAX" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    // A rename is fine.
    await updateResourceRecord(def, ctx, headId, { name: "DA" });
    await expect(deleteResourceRecord(def, ctx, headId)).rejects.toBeTruthy();
  });
});
