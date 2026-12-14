import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("hr-compliance-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

describe("PF, ESIC, PT, tax and register reports (real replica set)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  let token: string;
  const emp: Record<string, Types.ObjectId> = {};

  async function report(key: string, qs: string) {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/hr/reports/[report]/route");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    return GET(new NextRequest(`http://localhost/api/hr/reports/${key}?${qs}`, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } }), { params: Promise.resolve({ report: key }) } as Any);
  }
  const data = async (key: string, qs: string): Promise<Any> => {
    const res = await report(key, qs);
    const body = await res.json();
    expect(res.status, `${key}: ${JSON.stringify(body).slice(0, 300)}`).toBe(200);
    return body.data;
  };
  const row = (r: Any, code: string) => r.rows.find((x: Any) => x.employeeCode === code);

  it("sets up employees, a PF loan, a declaration and an approved October 2026 payroll", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Employee, HrDepartment, PayrollRun, TaxDeclaration, PtSlab } = await import("@/models/hr");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { createRun, createRunSchema, approveRun } = await import("@/lib/hr/payroll");
    const { createLoan, loanCreateSchema } = await import("@/lib/hr/money");
    const res = await provisionWorkspace({
      legalName: "Compliance Works Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@compliance.test",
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
    ctx = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] };
    token = signAccessToken({ sub: String(owner._id), businessId: String(businessId), roleId: String(owner.roleId), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] });

    const dept = await HrDepartment.create({ businessId, code: "PROD", name: "Production" });
    await PtSlab.create([
      { businessId, state: "Gujarat", minGross: "0", maxGross: "11999", amount: "0", februaryAmount: "0" },
      { businessId, state: "Gujarat", minGross: "12000", maxGross: "0", amount: "200", februaryAmount: "200" },
    ]);
    const make = async (key: string, extra: Record<string, unknown>) => {
      emp[key] = (
        await Employee.create({ businessId, name: key, employeeCode: `E-${key.toUpperCase()}`, departmentId: dept._id, dateOfJoining: day("2020-01-01"), employmentStatus: "CONFIRMED", pfApplicable: true, ...extra })
      )._id;
    };
    // Asha: ESI member, bonus applicable, PF loan, nominee given.
    await make("asha", { basic: "12000", hra: "3000", uanNumber: "100000000011", esiApplicable: true, esiNumber: "3100000001", bonusApplicable: true, loanApplicable: true, fatherOrSpouseName: "Mohan", dateOfBirth: day("1992-02-02"), nomineeName: "Ravi", nomineeRelation: "Husband", bankAccountNumber: "123456", ifscCode: "HDFC0001234", panNumber: "ABCPA1234K" });
    // Bala: well paid, old regime with investments, monthly TDS.
    await make("bala", { basic: "80000", hra: "40000", specialAllowance: "30000", uanNumber: "100000000012", monthlyTds: "15000", panNumber: "ABCPB1234K" });
    // Chitra: joined in October 2026, no UAN yet.
    await make("chitra", { basic: "15000", dateOfJoining: day("2026-10-10") });
    // Dev: resigned on 20 October 2026.
    await make("dev", { basic: "14000", uanNumber: "100000000014", dateOfJoining: day("2019-06-01"), dateOfExit: day("2026-10-20"), employmentStatus: "RESIGNED", exitReason: "Better offer", dateOfBirth: day("1985-01-01") });

    await TaxDeclaration.create({ businessId, code: "ITD-1", employeeId: emp.bala, financialYear: 2026, regime: "OLD", rentPaid: "600000", sec80C: "100000", sec80D: "25000" });
    await createLoan(ctx, loanCreateSchema.parse({ employeeId: String(emp.asha), loanType: "PF_LOAN", issueDate: "2026-09-15", amount: "30000", emiAmount: "3000", startMonth: 10, startYear: 2026, reason: "Medical" }));

    await createRun(ctx, createRunSchema.parse({ year: 2026, month: 10 }));
    const run = await PayrollRun.findOne({ businessId, year: 2026, month: 10 }).lean<Any>();
    await approveRun(ctx, String(run._id), { payUnmarkedAsPresent: true });
  }, 120_000);

  it("refuses a second declaration for the same employee and year", async () => {
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const { RESOURCES } = await import("@/lib/resources/registry");
    await expect(createResourceRecord(RESOURCES["hr-tax-declarations"], ctx, { employeeId: String(emp.bala), financialYear: 2026, regime: "NEW" })).rejects.toThrow(/already has a declaration/);
  });

  it("lists PF leavers with the exit code, and new members on Form 5", async () => {
    const left = await data("pf-left-employees", "year=2026&month=10");
    expect(left.rows.map((r: Any) => [r.employeeCode, r.exitCode, r.dateOfExit])).toEqual([["E-DEV", "C", "2026-10-20"]]);
    const f5 = await data("pf-form-5", "year=2026&month=10");
    expect(f5.rows.map((r: Any) => r.employeeCode)).toEqual(["E-CHITRA"]);
    expect(f5.rows[0].remarks).toContain("UAN to be generated");
  });

  it("fills Forms 2, 19 and 10C", async () => {
    const f2 = await data("pf-form-2", "");
    expect(row(f2, "E-ASHA").nomineeName).toBe("Ravi");
    expect(row(f2, "E-BALA").problem).toContain("No nominee");
    const f19 = await data("pf-form-19", "year=2026&fy=1");
    const dev = row(f19, "E-DEV");
    expect(Number(dev.employeeShare)).toBeGreaterThan(0);
    const f10c = await data("pf-form-10c", "year=2026&fy=1");
    expect(row(f10c, "E-DEV").benefit).toBe("Withdrawal benefit");
  });

  it("adds up the year's PF and prints a member's ledger with the PF loan", async () => {
    const summary = await data("pf-summary", "year=2026");
    expect(summary.rows.map((r: Any) => r.month)).toEqual(["October 2026"]);
    const ledger = await data("pf-ledger", `year=2026&employeeId=${emp.asha}`);
    expect(ledger.people.length).toBeGreaterThan(0);
    const total = ledger.rows.find((r: Any) => r.month === "Total");
    expect(total.loanRepaid).toBe("3000.00");
  });

  it("reports PF loans", async () => {
    const reg = await data("pf-loan-register", "year=2026&fy=1");
    expect(reg.rows).toHaveLength(1);
    expect(reg.rows[0].instalments).toBe(10);
    const out = await data("pf-loan-outstanding", "");
    expect(out.rows[0].outstanding).toBe("27000.00");
    expect(out.rows[0].instalmentsLeft).toBe(9);
    const ded = await data("pf-loan-deduction", "year=2026&month=10");
    expect(ded.rows[0].deducted).toBe("3000.00");
    const bank = await data("pf-loan-bank-statement", "year=2026&fy=1");
    expect(bank.rows[0].ifsc).toBe("HDFC0001234");
  });

  it("gives the ESIC return, register and PT return", async () => {
    const esic = await data("esi-statement", "year=2026&month=10");
    expect(esic.rows.map((r: Any) => r.esiNumber)).toEqual(["3100000001"]);
    expect(esic.rows[0].reasonCode).toBe("0");
    const reg = await data("esic-register", "");
    expect(reg.rows.map((r: Any) => r.employeeCode)).toEqual(["E-ASHA"]);
    const pt = await data("pt-return", "year=2026&month=10");
    expect(pt.rows.reduce((t: number, r: Any) => t + r.employees, 0)).toBeGreaterThan(0);
  });

  it("keeps the registers of advances and bonus", async () => {
    const adv = await data("advance-register", "year=2026&fy=1");
    expect(adv.rows).toHaveLength(0); // the PF loan is not an advance of wages
    const bonus = await data("bonus-register", "year=2026");
    const asha = row(bonus, "E-ASHA");
    expect(asha.eligibility).toBe("Eligible");
    expect(Number(asha.bonusPayable)).toBeGreaterThan(0);
  });

  it("works out income tax: Form 24Q, declarations, projection and the calculation sheet", async () => {
    const q = await data("form-24q", "year=2026");
    expect(row(q, "E-BALA").quarter).toBe("Q3");
    expect(row(q, "E-BALA").tds).toBe("15000.00");
    const decl = await data("tax-declaration", "year=2026");
    expect(row(decl, "E-BALA").regime).toBe("Old");
    expect(row(decl, "E-ASHA").submitted).toBe("Not submitted");
    const proj = await data("tax-projection", "year=2026");
    // Oct paid + Nov–Mar projected at 1,50,000: old regime (declared) has tax, the new one is rebated to nil.
    expect(row(proj, "E-BALA").monthsProjected).toBe(5);
    expect(Number(row(proj, "E-BALA").totalTax)).toBeGreaterThan(0);
    expect(row(proj, "E-BALA").betterRegime).toMatch(/^New \(saves/);
    const sheet = await data("tax-calculation-sheet", `year=2026&employeeId=${emp.bala}`);
    expect(sheet.title).toContain("E-BALA");
    const taxLine = sheet.rows.find((r: Any) => r.item === "Tax for the year");
    expect(Number(taxLine.OLD)).toBeGreaterThan(0);
    expect(taxLine.NEW).toBe("0.00");
  });

  it("downloads a new report as Excel", async () => {
    const res = await report("pf-form-2", "format=xlsx");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("spreadsheet");
  });
});
