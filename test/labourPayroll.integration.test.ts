import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { NextRequest } from "next/server";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("labour-payroll-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

describe("Labour payroll (real replica set)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  let cookie: string;
  const con: Record<string, string> = {};
  const worker: Record<string, string> = {};
  const month = { year: 2026, month: 10 };

  const request = (path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, body === undefined ? { headers: { cookie } } : { method: "POST", body: JSON.stringify(body), headers: { cookie, "content-type": "application/json" } });
  /** The APIs as the screens call them. */
  const monthApi = async (body?: Record<string, unknown>): Promise<Any> => {
    const api = await import("@/app/api/hr/contract-labour/payroll/route");
    const path = "/api/hr/contract-labour/payroll?year=2026&month=10";
    return (await (body ? api.POST(request(path, body), {} as Any) : api.GET(request(path), {} as Any))).json();
  };
  const runApi = async (id: string, body?: Record<string, unknown>): Promise<Any> => {
    const api = await import("@/app/api/hr/contract-labour/payroll/[id]/route");
    const params = { params: Promise.resolve({ id }) } as Any;
    return (await (body ? api.POST(request(`/api/x/${id}`, body), params) : api.GET(request(`/api/x/${id}`), params))).json();
  };
  const rowOf = async (key: string) => (await monthApi()).data.rows.find((r: Any) => r.contractorId === con[key]);
  const saveDay = async (w: string, c: string, date: string, status = "PRESENT") => {
    const { saveLabourSheet, saveLabourSheetSchema } = await import("@/lib/hr/contractLabour");
    return saveLabourSheet(ctx, saveLabourSheetSchema.parse({ date, rows: [{ workerId: worker[w], contractorId: con[c], status }] }));
  };

  it("sets up contractors, workers, October attendance and an incentive matrix", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Contractor, ContractWorker, ContractAttendance, LabourIncentiveMatrix } = await import("@/models/contractLabour");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    const { ensureChartOfAccounts } = await import("@/lib/accounting/chartOfAccounts");
    const products = ["ERP", "HRMS"] as Any;
    const res = await provisionWorkspace({
      legalName: "Labour Mills Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@labour.test",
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
    cookie = `${ACCESS_TOKEN_COOKIE}=${signAccessToken({ sub: String(owner._id), businessId: String(businessId), roleId: String(owner.roleId), permissions: ["*"], branchIds: [], warehouseIds: [], products })}`;
    await ensureChartOfAccounts(businessId);

    con.ram = String((await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500", overtimeMultiplier: 2 }))._id);
    con.shyam = String((await Contractor.create({ businessId, contractorCode: "CON-2", name: "Shyam Labour", defaultDailyWage: "400", paymentMode: "CASH" }))._id);
    const add = async (key: string, under: string, days: number, extra: Record<string, unknown> = {}) => {
      worker[key] = String((await ContractWorker.create({ businessId, workerCode: `W-${key.toUpperCase()}`, name: key, contractorIds: [con[under]], ...extra }))._id);
      await ContractAttendance.insertMany(
        Array.from({ length: 31 }, (_, i) => ({
          businessId,
          workerId: worker[key],
          contractorId: con[under],
          date: new Date(Date.UTC(2026, 9, i + 1)),
          status: i < days ? "PRESENT" : "WEEKLY_OFF",
          overtimeMinutes: key === "full" && i === 0 ? 60 : 0,
        }))
      );
    };
    await add("full", "ram", 30, { dailyWage: "600" });
    await add("short", "ram", 20);
    await add("other", "shyam", 10);
    await LabourIncentiveMatrix.create({ businessId, code: "LIM-1", name: "Full month", period: "MONTH", basis: "DAYS", payoutMonth: 0, slabs: [{ minValue: 30, incentiveDays: 1 }] });
  });

  it("warns that an earned incentive is not in the wages, then includes it with the overtime", async () => {
    const before = (await monthApi()).data;
    expect(before.rows.map((r: Any) => [r.contractor, r.status])).toEqual([
      ["Ram Labour", "NOT_GENERATED"],
      ["Shyam Labour", "NOT_GENERATED"],
    ]);
    expect(before.checks.incentiveDue).toEqual([expect.objectContaining({ matrix: "Full month", period: "October 2026", missing: 1, missingAmount: "600.00", changed: 0, elsewhere: 0 })]);

    // Generated without it first: the draft goes out of date once the incentive is added.
    expect((await monthApi(month)).data).toMatchObject({ created: [expect.anything(), expect.anything()], recalculated: 0 });
    expect(await rowOf("ram")).toMatchObject({ status: "DRAFT", incentiveAmount: "0.00", overtimeAmount: "133.33", stale: 0 });
    expect((await monthApi(month)).success).toBe(false); // nothing left to generate

    const { postLabourIncentive, labourIncentivePostSchema } = await import("@/lib/hr/labourIncentive");
    const due = before.checks.incentiveDue[0];
    await postLabourIncentive(ctx, labourIncentivePostSchema.parse({ matrixId: due.matrixId, year: due.year, month: due.month }));
    const ram = await rowOf("ram");
    expect(ram.stale).toBe(1);
    expect((await monthApi()).data.checks.incentiveDue).toEqual([]);
    expect(await runApi(ram.runId, { action: "approve" })).toMatchObject({ success: false, message: expect.stringContaining("Recalculate") });

    expect((await monthApi(month)).data).toMatchObject({ created: [], recalculated: 1 });
    const { data } = await runApi(ram.runId);
    // 30 × 600 + 1 h at 600 ÷ 9 × 2 + 1 incentive day.
    expect(data.slips.find((s: Any) => s.name === "full")).toMatchObject({ wages: "18000.00", overtimeHours: "1.00", overtimeAmount: "133.33", incentiveDays: 1, incentiveAmount: "600.00", gross: "18733.33", netPay: "18733.33" });
    expect(data.run).toMatchObject({ wages: "28000.00", overtimeAmount: "133.33", incentiveDays: 1, incentiveAmount: "600.00", net: "28733.33", workers: 2 });
    // The same figures as Overtime Calculation.
    const { overtimeReport } = await import("@/lib/hr/contractLabour");
    expect((await overtimeReport(ctx, 2026, 10, con.ram)).totals.total).toBe("28733.33");
  });

  it("takes deductions, keeps them when recalculated and refuses more than was earned", async () => {
    const { runId } = await rowOf("ram");
    const save = (amount: string) => runApi(runId, { action: "deductions", rows: [{ workerId: worker.full, amount, note: "Advance" }] });
    expect((await save("99999")).success).toBe(false);
    expect((await save("-5")).success).toBe(false);
    expect((await save("500.50")).success).toBe(true);

    await saveDay("short", "ram", "2026-10-21"); // one more day at 500
    expect((await runApi(runId)).data.stale).toEqual(["short"]);
    expect((await runApi(runId, { action: "recompute" })).success).toBe(true);
    const { data } = await runApi(runId);
    expect(data.slips.find((s: Any) => s.name === "full")).toMatchObject({ deduction: "500.50", deductionNote: "Advance", netPay: "18232.83" });
    expect(data.run).toMatchObject({ gross: "29233.33", deductions: "500.50", net: "28732.83" });
  });

  it("locks the contractor's attendance and incentive on approval, and only theirs, and posts balanced vouchers", async () => {
    const { Voucher } = await import("@/models/Voucher");
    const { postLabourIncentive, labourIncentivePostSchema, labourIncentive } = await import("@/lib/hr/labourIncentive");
    const { saveLabourMonth, saveLabourMonthSchema } = await import("@/lib/hr/labourMonth");
    const { LabourIncentiveMatrix } = await import("@/models/contractLabour");
    const { runId } = await rowOf("ram");
    expect(await runApi(runId, { action: "pay" })).toMatchObject({ success: false });
    expect((await runApi(runId, { action: "approve" })).data.status).toBe("APPROVED");

    const voucher = await Voucher.findOne({ businessId, sourceType: "LABOUR_PAYROLL" }).lean<Any>();
    expect(voucher.lines.map((l: Any) => [l.accountName, String(l.debit), String(l.credit)])).toEqual([
      ["Contract Labour Wages", "29233.33", "0.00"],
      ["Recoveries from Employees", "0.00", "500.50"],
      ["Contract Labour Payable", "0.00", "28732.83"],
    ]);

    await expect(saveDay("short", "ram", "2026-10-22")).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    await expect(
      saveLabourMonth(ctx, saveLabourMonthSchema.parse({ workerId: worker.full, ...month, rows: [{ date: "2026-10-01", contractorId: con.ram, status: "ABSENT" }] }))
    ).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    const matrixId = String((await LabourIncentiveMatrix.findOne({ businessId }).lean<Any>())._id);
    await expect(postLabourIncentive(ctx, labourIncentivePostSchema.parse({ matrixId, ...month, remove: true }))).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    // Nor moved out to another month.
    await expect(postLabourIncentive(ctx, labourIncentivePostSchema.parse({ matrixId, ...month, payYear: 2026, payMonth: 11 }))).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
    expect((await labourIncentive(ctx, { matrixId, ...month })).totals).toMatchObject({ locked: 1, open: 0 });
    // Other contractors and other months stay open.
    await saveDay("other", "shyam", "2026-10-11");
    await saveDay("short", "ram", "2026-11-02");
    expect((await runApi(runId, { action: "deductions", rows: [{ workerId: worker.full, amount: "1" }] })).success).toBe(false);
  });

  it("cancels an approved run, reverses its voucher and lets the month be generated again", async () => {
    const { Voucher } = await import("@/models/Voucher");
    const { runId } = await rowOf("ram");
    expect((await runApi(runId, { action: "cancel", reason: "Wrong deduction" })).data.status).toBe("CANCELLED");
    expect(await Voucher.countDocuments({ businessId, sourceType: "LABOUR_PAYROLL_REVERSAL" })).toBe(1);
    await saveDay("short", "ram", "2026-10-21", "ABSENT"); // open again

    const view = (await monthApi()).data;
    expect(view.cancelled).toHaveLength(1);
    expect(view.rows.find((r: Any) => r.contractorId === con.ram)).toMatchObject({ status: "NOT_GENERATED", net: "28733.33" });
    expect((await monthApi(month)).data).toMatchObject({ created: [{ contractor: "Ram Labour" }], recalculated: 1 }); // Shyam's day was added
  });

  it("pays a cash contractor out of cash; paid wages are final", async () => {
    const { Voucher } = await import("@/models/Voucher");
    const { runId, net } = await rowOf("shyam");
    expect(net).toBe("4400.00");
    await runApi(runId, { action: "approve" });
    expect((await runApi(runId, { action: "pay", paidOn: "2026-11-05", reference: "CASH-1" })).data.status).toBe("PAID");
    const { data } = await runApi(runId);
    expect(data.run).toMatchObject({ status: "PAID", paidOn: "2026-11-05", paymentMode: "CASH", paymentReference: "CASH-1" });
    expect(data.vouchers).toMatchObject({ enabled: true, missing: false, payment: expect.any(String) });
    const payment = await Voucher.findOne({ businessId, sourceType: "LABOUR_PAYROLL_PAYMENT" }).lean<Any>();
    expect(payment.lines.map((l: Any) => l.accountName)).toEqual(["Contract Labour Payable", "Cash in Hand"]);
    expect((await runApi(runId, { action: "cancel", reason: "Too late" })).success).toBe(false);
  });

  it("goes through an approval scheme and is not visible to another workspace", async () => {
    const { saveScheme, schemeInputSchema } = await import("@/lib/approvals/service");
    const { ApprovalRequest } = await import("@/models/approval");
    const { actOnApproval } = await import("@/lib/approvals/adapters");
    const { requestForAction } = await import("@/lib/approvals/service");
    const { getLabourRun } = await import("@/lib/hr/labourPayroll");
    const { User } = await import("@/models/User");
    const approver = await User.create({ businessId, name: "Approver", username: "approver", email: "approver@labour.test", passwordHash: "x", roleId: ctx.roleId, status: "ACTIVE" });
    const scheme = { approvalRequired: true, stages: [{ approverType: "SPECIFIC_USER", userId: String(approver._id) }] };
    await saveScheme(ctx, "hr-labour-payroll", schemeInputSchema.parse(scheme));
    await saveScheme(ctx, "hr-labour-payroll-pay", schemeInputSchema.parse(scheme));
    const who = { ...ctx, userId: approver._id, permissions: ["hr-self.view"] };
    const { runId } = await rowOf("ram");
    const decide = async (document: string) => {
      const req = await ApprovalRequest.findOne({ businessId, document, status: "PENDING" }).lean<Any>();
      await actOnApproval(who, await requestForAction(who, String(req._id)), "approve", "ok");
    };

    const { approveLabourRun } = await import("@/lib/hr/labourPayroll");
    const hr = { ...ctx, userId: new Types.ObjectId(), roleId: new Types.ObjectId(), permissions: ["hr-labour-payroll.approve"] };
    expect(await approveLabourRun(hr, runId)).toMatchObject({ status: "DRAFT", approvalMessage: expect.stringContaining("Waiting") });
    await decide("hr-labour-payroll");
    expect((await getLabourRun(ctx, runId)).run.status).toBe("APPROVED");
    expect((await runApi(runId, { action: "pay", paymentMode: "BANK" })).data.pendingApproval).toBe(true);
    expect((await getLabourRun(ctx, runId)).run.status).toBe("APPROVED");
    await decide("hr-labour-payroll-pay");
    expect((await getLabourRun(ctx, runId)).run.status).toBe("PAID");

    await expect(getLabourRun({ ...ctx, businessId: new Types.ObjectId() }, runId)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("gives the wage sheet as Excel and PDF, and Form 10 the overtime that was paid", async () => {
    const { runId } = await rowOf("ram");
    const params = { params: Promise.resolve({ id: runId }) } as Any;
    const api = await import("@/app/api/hr/contract-labour/payroll/[id]/route");
    const csv = await (await api.GET(request(`/api/x/${runId}?format=csv`), params)).text();
    expect(csv).toContain("Incentive days");
    expect(csv).toContain("18733.33");
    const pdf = await (await import("@/app/api/hr/contract-labour/payroll/[id]/pdf/route")).GET(request(`/api/x/${runId}/pdf`), params);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const { form10 } = await import("@/lib/hr/statutoryForms");
    expect((await form10(ctx, 2026, 10)).rows.find((r: Any) => r.name === "full")).toMatchObject({ overtimeEarnings: "133.33", paidInPayroll: "133.33" });
  });
});
