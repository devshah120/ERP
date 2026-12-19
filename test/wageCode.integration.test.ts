import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("hr-wage-code-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

describe("Code on Wages registers (real replica set)", () => {
  let businessId: Types.ObjectId;
  let token: string;
  const emp: Record<string, Types.ObjectId> = {};

  const data = async (key: string, qs: string): Promise<Any> => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/hr/reports/[report]/route");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    const res = await GET(new NextRequest(`http://localhost/api/hr/reports/${key}?${qs}`, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } }), { params: Promise.resolve({ report: key }) } as Any);
    const body = await res.json();
    expect(res.status, `${key}: ${JSON.stringify(body).slice(0, 300)}`).toBe(200);
    return body.data;
  };
  const row = (r: Any, code: string) => r.rows.find((x: Any) => x.employeeCode === code);
  const file = async (key: string, qs: string) => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/hr/reports/[report]/route");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    const res = await GET(new NextRequest(`http://localhost/api/hr/reports/${key}?${qs}`, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } }), { params: Promise.resolve({ report: key }) } as Any);
    expect(res.status, key).toBe(200);
    return { type: res.headers.get("content-type"), bytes: Buffer.from(await res.arrayBuffer()) };
  };

  it("sets up an approved and paid October 2026 payroll", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Employee, HrDepartment, PayrollRun, PayComponent, HrAsset, AssetAllocation, OvertimeSetting } = await import("@/models/hr");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { createRun, createRunSchema, approveRun, markRunPaid } = await import("@/lib/hr/payroll");
    const { createLoan, loanCreateSchema } = await import("@/lib/hr/money");
    const { saveVariables, saveSchema } = await import("@/lib/hr/variables");
    const res = await provisionWorkspace({
      legalName: "Wage Code Works Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@wagecode.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products: ["HRMS"],
      plan: "STARTER",
      maxEmployees: 50,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    });
    businessId = new Types.ObjectId(res.businessId);
    const owner = await User.findOne({ businessId }).lean<Any>();
    const ctx: Any = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] };
    token = signAccessToken({ sub: String(owner._id), businessId: String(businessId), roleId: String(owner.roleId), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] });

    const dept = await HrDepartment.create({ businessId, code: "PROD", name: "Production" });
    const make = async (key: string, extra: Record<string, unknown>) => {
      emp[key] = (await Employee.create({ businessId, name: key, employeeCode: `E-${key.toUpperCase()}`, departmentId: dept._id, dateOfJoining: day("2020-01-01"), employmentStatus: "CONFIRMED", ...extra }))._id;
    };
    // Asha: wages well over half her pay, fined 1,000 (over 3%).
    await make("asha", { basic: "12000", hra: "3000", gender: "FEMALE", fatherOrSpouseName: "Mohan", bankAccountNumber: "123456", ifscCode: "HDFC0001234" });
    // Ravi: basic only 30% of his pay, so 4,000 of allowances is deemed wages.
    await make("ravi", { basic: "6000", hra: "7000", specialAllowance: "7000" });
    // Kiran: an advance recovered at 9,000 of a 10,000 salary (over the 50% cap).
    await make("kiran", { basic: "10000", advanceApplicable: true });

    await createLoan(ctx, loanCreateSchema.parse({ employeeId: String(emp.kiran), loanType: "ADVANCE", issueDate: "2026-09-15", amount: "18000", emiAmount: "9000", startMonth: 10, startYear: 2026, reason: "Family" }));
    const fine = await PayComponent.create({ businessId, code: "FINE", name: "Fine", kind: "DEDUCTION" });
    await saveVariables(ctx, saveSchema.parse({ year: 2026, month: 10, rows: [{ employeeId: String(emp.asha), amounts: { [String(fine._id)]: "1000" } }] }), { approved: true });

    const asset = await HrAsset.create({ businessId, assetTag: "LAP-1", name: "Laptop", serialNumber: "SN1" });
    await AssetAllocation.create({
      businessId, allocationNumber: "AAL-1", assetId: asset._id, employeeId: emp.ravi, allocatedOn: day("2026-01-05"),
      status: "RETURNED", returnedOn: day("2026-10-12"), outcome: "LOST", recoveryAmount: "25000", returnNotes: "Left in a cab; heard on 14-10-2026",
    });
    await OvertimeSetting.create({ businessId, code: "OT-LOW", name: "Low OT", rateMultiplier: "1.5" });
    const { HrFine } = await import("@/models/fines");
    // Asha's fine, heard; Ravi's damage deduction, never heard.
    await HrFine.create({ businessId, code: "FIN-1", type: "FINE", employeeId: emp.asha, offenceDate: day("2026-10-03"), particulars: "Smoking in the store", showCauseGiven: true, heardInPresenceOf: "Supervisor Rao", wageYear: 2026, wageMonth: 10, amount: "1000" });
    await HrFine.create({ businessId, code: "FIN-2", type: "DAMAGE_LOSS", employeeId: emp.ravi, offenceDate: day("2026-10-08"), particulars: "Broke a weighing scale", showCauseGiven: false, wageYear: 2026, wageMonth: 10, amount: "3000", instalments: 2 });

    await createRun(ctx, createRunSchema.parse({ year: 2026, month: 10 }));
    const run = await PayrollRun.findOne({ businessId, year: 2026, month: 10 }).lean<Any>();
    await approveRun(ctx, String(run._id), { payUnmarkedAsPresent: true });
    await markRunPaid(ctx, String(run._id), { paidOn: "2026-11-05", reference: "NEFT-OCT" }, { approved: true });
  }, 180_000);

  it("lists everyone on the employee register with days, pay and payment reference", async () => {
    const r = await data("wage-employee-register", "year=2026&month=10");
    expect(r.rows).toHaveLength(3);
    const asha = row(r, "E-ASHA");
    expect([asha.gender, asha.father, asha.wageRate, asha.paidOn, asha.reference, asha.ifsc]).toEqual(["Female", "Mohan", "15000.00", "2026-11-05", "NEFT-OCT", "HDFC0001234"]);
  });

  it("splits wages, deductions, fines and payment on the register of wages", async () => {
    const r = await data("wages-register", "year=2026&month=10");
    const asha = row(r, "E-ASHA");
    expect([asha.basic, asha.hra, asha.fines, asha.paidOn]).toEqual(["12000.00", "3000.00", "1000.00", "2026-11-05"]);
    // Payroll recovers what is left after PF and PT (net 0): far over the 50% cap.
    expect([row(r, "E-KIRAN").advances, row(r, "E-KIRAN").net]).toEqual(["8600.00", "0.00"]);
  });

  it("flags the 50% deduction cap and the 3% fine cap", async () => {
    const r = await data("deduction-register", "year=2026&month=10");
    expect(row(r, "E-KIRAN").check).toContain("Deductions over 50%");
    expect(row(r, "E-ASHA").check).toContain("Fines over 3%");
    expect(row(r, "E-RAVI").check).toBe("Within limits");
    expect(r.issues.some((i: Any) => i.level === "error")).toBe(true);
  });

  it("works out deemed wages and lists every finding on the compliance check", async () => {
    const r = await data("wage-code-check", "year=2026&month=10");
    const ravi = row(r, "E-RAVI");
    expect([ravi.corePercent, ravi.deemed, ravi.codeWages]).toEqual(["30.0", "4000.00", "10000.00"]);
    expect(ravi.result).toContain("Wages under 50%");
    expect(row(r, "E-KIRAN").result).toContain("Deductions over 50%");
    expect(r.issues.map((i: Any) => i.message).join(" ")).toContain("Low OT (1.50×)");
  });

  it("lists damage deductions and the lost asset with the instalments the 50% cap needs", async () => {
    const r = await data("damage-loss-register", "year=2026&fy=1");
    expect(r.rows).toHaveLength(2);
    const entered = r.rows.find((x: Any) => x.source === "Fines & damage master");
    expect([entered.particulars, entered.showCause, entered.recovery]).toEqual(["Broke a weighing scale", "No", "3000.00"]);
    expect(entered.remarks).toContain("No show cause");
    const lost = r.rows.find((x: Any) => x.source === "Asset return");
    expect([lost.recovery, lost.minInstalments]).toEqual(["25000.00", 3]);
    expect(lost.particulars).toContain("Lost: LAP-1 Laptop");
    expect(r.issues[0].message).toContain("show-cause");
  });

  it("puts the month's fines on the register of fines and checks the 3% cap", async () => {
    const r = await data("fines-register", "year=2026&month=10");
    expect(r.rows).toHaveLength(1);
    const asha = row(r, "E-ASHA");
    expect([asha.act, asha.showCause, asha.heardBy, asha.amount, asha.father]).toEqual(["Smoking in the store", "Y", "Supervisor Rao", "1000.00", "Mohan"]);
    expect(asha.wagePeriod).toBe("October 2026: Rs. 15000.00");
    expect(asha.remarks).toContain("over 3%");
  });

  it("keeps the advance on Form IV with every instalment recovered", async () => {
    const r = await data("advance-register", "year=2026&fy=1");
    const kiran = row(r, "E-KIRAN");
    expect([kiran.amount, kiran.instalments, kiran.repaid, kiran.balance, kiran.purpose]).toEqual(["18000.00", 2, "8600.00", "9400.00", "Family"]);
    expect(kiran.instalmentsRecovered).toBe("October 2026: 8600.00");
    expect(r.columns.map((c: Any) => c.key)).toEqual(["sl", "employeeCode", "name", "father", "designation", "issueDate", "amount", "purpose", "instalments", "instalmentsRecovered", "repaid", "balance", "remarks"]);
  });

  it("builds the muster roll and the month's summaries", async () => {
    const m = await data("muster-roll", "year=2026&month=10");
    expect(m.rows).toHaveLength(3);
    expect(m.columns.filter((c: Any) => /^d\d+$/.test(c.key))).toHaveLength(31);
    expect(row(m, "E-ASHA").payable).toBe(31);
    const c = await data("company-monthwise-summary", "year=2026&fy=1");
    const oct = c.rows.find((x: Any) => x.month === "October 2026");
    expect([oct.employees, oct.gross]).toEqual([3, "45000.00"]);
    const dept = await data("department-summary", "year=2026&month=10");
    expect([dept.rows[0].department, dept.rows[0].employees]).toEqual(["Production", 3]);
    const g = await data("gender-summary", "year=2026&month=10");
    expect([g.totals.female, g.totals.notgiven]).toEqual(["1", "2"]);
    const ctc = await data("ctc-report", "");
    expect(row(ctc, "E-ASHA").gross).toBe("15000.00");
  });

  it("prints a register in its form's layout and the salary TDS certificates", async () => {
    const fines = await file("fines-register", "year=2026&month=10&format=pdf");
    expect(fines.type).toBe("application/pdf");
    expect(fines.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const empty = await file("overtime-register", "year=2026&month=10&format=pdf");
    expect(empty.bytes.length).toBeGreaterThan(1000);
    const form130 = await file("form-16", "year=2026&fy=1&format=pdf");
    expect(form130.bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("prints the payslip as the Form XVI wage slip", async () => {
    const { Payslip } = await import("@/models/hr");
    const { getPayslip } = await import("@/lib/hr/payroll");
    const { renderPayslipsPdf } = await import("@/lib/hr/payslipPdf");
    const { payslipPdfOptions } = await import("@/lib/hr/payslipPdfOptions");
    const ctx: Any = { businessId, permissions: ["*"], products: ["HRMS"] };
    const slip = await Payslip.findOne({ businessId, employeeId: emp.asha }).lean<Any>();
    const printable = await getPayslip(ctx, String(slip._id), { self: false });
    const opts = await payslipPdfOptions(businessId, [printable]);
    expect(opts.employees?.get("E-ASHA")?.fatherName).toBe("Mohan");
    const pdf = await renderPayslipsPdf([printable], "slip", opts);
    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("returns an empty overtime register when nobody worked overtime", async () => {
    const r = await data("overtime-register", "year=2026&month=10");
    expect(r.rows).toEqual([]);
  });
});
