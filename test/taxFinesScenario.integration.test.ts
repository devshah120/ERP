import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

/*
 * End-to-end check of Tax Declarations and Fines & Damage Deductions with a
 * real payroll: two employees in Mumbai, paid April–December 2026 (FY 2026-27).
 *
 *  Priya  ₹1,00,000 a month (basic 50,000, HRA 20,000, special 30,000), new regime.
 *  Rahul  ₹1,50,000 a month (basic 60,000, HRA 30,000, special 60,000), old regime,
 *         rent ₹40,000 a month in Mumbai, 80C 1,50,000, 80CCD(1B) 50,000, 80D 25,000,
 *         80TTA 8,000; monthly TDS 13,770.
 *
 * Every expected figure below is worked out by hand from the FY 2026-27 rates
 * (same as FY 2025-26; Income-tax Act, 2025 from 1 April 2026).
 */

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("hr-tax-fines-scenario");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

describe("Income tax by government rates (pure engine)", () => {
  it("new regime: ₹12 lakh salary pays nothing (87A rebate), with marginal relief just above ₹12 lakh", async () => {
    const { computeIncomeTax } = await import("@/lib/hr/incomeTax");
    const base = { fy: 2026, regime: "NEW" as const, basic: 0, hra: 0, professionalTax: 0, employeePf: 0 };
    // 12,00,000 − 75,000 = 11,25,000: slab tax 52,500, rebate 52,500.
    const twelve = computeIncomeTax({ ...base, gross: 1200000 });
    expect([twelve.taxableIncome.toFixed(0), twelve.taxOnIncome.toFixed(0), twelve.rebate.toFixed(0), twelve.totalTax.toFixed(0)]).toEqual(["1125000", "52500", "52500", "0"]);
    // Taxable 12,10,000: slab tax 61,500 but no more than the 10,000 above 12 lakh; + 4% cess = 10,400.
    const above = computeIncomeTax({ ...base, gross: 1285000 });
    expect([above.taxableIncome.toFixed(0), above.taxOnIncome.toFixed(0), above.totalTax.toFixed(0)]).toEqual(["1210000", "61500", "10400"]);
  });

  it("old regime: no marginal relief on the 87A rebate above ₹5 lakh", async () => {
    const { computeIncomeTax } = await import("@/lib/hr/incomeTax");
    // Gross 5,60,000 − 50,000 standard deduction = taxable 5,10,000.
    // Slab tax: 5% of 2.5–5L = 12,500, plus 20% of the 10,000 above 5L = 2,000 → 14,500.
    // Rebate u/s 87A is only up to ₹5,00,000 under the old regime, with no marginal relief: 14,500 + 4% = 15,080.
    const r = computeIncomeTax({ fy: 2026, regime: "OLD", gross: 560000, basic: 0, hra: 0, professionalTax: 0, employeePf: 0 });
    expect([r.taxableIncome.toFixed(0), r.taxOnIncome.toFixed(0), r.rebate.toFixed(0), r.totalTax.toFixed(0)]).toEqual(["510000", "14500", "0", "15080"]);
    // At exactly 5,00,000 the rebate wipes the tax out.
    const at = computeIncomeTax({ fy: 2026, regime: "OLD", gross: 550000, basic: 0, hra: 0, professionalTax: 0, employeePf: 0 });
    expect(at.totalTax.toFixed(0)).toBe("0");
  });

  it("surcharge with marginal relief just above ₹50 lakh", async () => {
    const { computeIncomeTax } = await import("@/lib/hr/incomeTax");
    // Taxable 50,10,000: slab tax 10,83,000; tax at 50 lakh is 10,80,000, so surcharge is capped at 7,000; (10,90,000) × 1.04.
    const r = computeIncomeTax({ fy: 2026, regime: "NEW", gross: 5085000, basic: 0, hra: 0, professionalTax: 0, employeePf: 0 });
    expect([r.taxableIncome.toFixed(0), r.taxOnIncome.toFixed(0), r.surcharge.toFixed(0), r.totalTax.toFixed(0)]).toEqual(["5010000", "1083000", "7000", "1133600"]);
  });
});

describe("Tax Declarations + Fines & Damage with a real payroll (real replica set)", () => {
  let businessId: Types.ObjectId;
  let token: string;
  let ctx: Any;
  const emp: Record<string, Types.ObjectId> = {};
  const runs: Record<number, string> = {};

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
  const rs = (v: unknown) => String(Number(String(v ?? "0")));
  const line = (slip: Any, list: "earnings" | "deductions", code: string) => rs((slip[list] ?? []).find((l: Any) => l.code === code)?.amount);

  it("sets up the workspace, two employees and Maharashtra professional tax", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Employee, HrDepartment, PtSlab } = await import("@/models/hr");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const res = await provisionWorkspace({
      legalName: "Shree Ganesh Textiles Pvt Ltd",
      ownerName: "Owner",
      email: "owner@taxfines.test",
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

    // Maharashtra PT for men and women above ₹25,000: 200 a month, 300 in February (2,500 a year).
    await PtSlab.create({ businessId, code: "MH-25K", state: "Maharashtra", minGross: "25001", maxGross: "0", amount: "200", februaryAmount: "300" });

    const dept = await HrDepartment.create({ businessId, code: "MFG", name: "Manufacturing" });
    const common = { departmentId: dept._id, employmentStatus: "CONFIRMED", pfApplicable: true, ptApplicable: true, esiApplicable: false };
    emp.priya = (
      await Employee.create({
        businessId, ...common, name: "Priya Sharma", employeeCode: "E-101", dateOfJoining: day("2024-06-01"), gender: "FEMALE", fatherOrSpouseName: "Rakesh Sharma",
        panNumber: "ABCPS1234K", uanNumber: "100200300401", basic: "50000", hra: "20000", specialAllowance: "30000", monthlyTds: "0",
      })
    )._id;
    emp.rahul = (
      await Employee.create({
        businessId, ...common, name: "Rahul Mehta", employeeCode: "E-102", dateOfJoining: day("2023-01-16"), gender: "MALE", fatherOrSpouseName: "Suresh Mehta",
        panNumber: "ABCPM5678L", uanNumber: "100200300402", basic: "60000", hra: "30000", specialAllowance: "60000", monthlyTds: "13770",
      })
    )._id;
  }, 180_000);

  it("Tax Declarations: saves one per employee and year, refuses a second", async () => {
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const { RESOURCES } = await import("@/lib/resources/registry");
    const def = RESOURCES["hr-tax-declarations"];
    await createResourceRecord(def, ctx, { employeeId: String(emp.priya), financialYear: 2026, regime: "NEW" });
    await createResourceRecord(def, ctx, {
      employeeId: String(emp.rahul), financialYear: 2026, regime: "OLD",
      rentPaid: "480000", metroCity: true, sec80C: "150000", sec80CCD1B: "50000", sec80D: "25000", sec80TTA: "8000", verified: true,
    });
    await expect(createResourceRecord(def, ctx, { employeeId: String(emp.rahul), financialYear: 2026, regime: "NEW" })).rejects.toThrow(/already has a declaration/);
    // Next year is a separate declaration.
    await expect(createResourceRecord(def, ctx, { employeeId: String(emp.rahul), financialYear: 2027, regime: "NEW" })).resolves.toBeTruthy();
  });

  it("Fines & Damage: records a fine, an unheard fine and a damage recovery; refuses a fine in instalments", async () => {
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const { RESOURCES } = await import("@/lib/resources/registry");
    const def = RESOURCES["hr-fines"];
    await createResourceRecord(def, ctx, {
      type: "FINE", employeeId: String(emp.rahul), offenceDate: "2026-12-05", particulars: "Not wearing safety helmet on the shop floor",
      showCauseGiven: true, showCauseDate: "2026-12-08", heardInPresenceOf: "Anil Kulkarni (Plant Manager)", wageYear: 2026, wageMonth: 12, amount: "1000", realisedOn: "2026-12-31",
    });
    // Fined without a show-cause hearing: the register must flag it (and it is not deducted below).
    await createResourceRecord(def, ctx, { type: "FINE", employeeId: String(emp.rahul), offenceDate: "2026-12-10", particulars: "Late coming", wageYear: 2026, wageMonth: 12, amount: "500" });
    await createResourceRecord(def, ctx, {
      type: "DAMAGE_LOSS", employeeId: String(emp.priya), offenceDate: "2026-11-20", particulars: "Company laptop screen broken (LAP-07)",
      showCauseGiven: true, showCauseDate: "2026-11-25", heardInPresenceOf: "HR Manager", wageYear: 2026, wageMonth: 12, amount: "9000", instalments: 3,
      recoveryDetails: "Dec 2026 ₹3,000; Jan 2027 ₹3,000; Feb 2027 ₹3,000",
    });
    await expect(
      createResourceRecord(def, ctx, { type: "FINE", employeeId: String(emp.rahul), offenceDate: "2026-12-05", particulars: "x", wageYear: 2026, wageMonth: 12, amount: "900", instalments: 3 })
    ).rejects.toThrow(/instalments/);
    await expect(
      createResourceRecord(def, ctx, { type: "FINE", employeeId: String(emp.rahul), offenceDate: "2026-12-05", particulars: "x", wageYear: 2026, wageMonth: 12, amount: "0" })
    ).rejects.toThrow(/amount/i);
  });

  it("runs, approves and pays payroll for April–December 2026, with the fine and the damage instalment in December", async () => {
    const { PayrollRun, PayComponent } = await import("@/models/hr");
    const { createRun, createRunSchema, approveRun, markRunPaid } = await import("@/lib/hr/payroll");
    const { saveVariables, saveSchema } = await import("@/lib/hr/variables");
    const fine = await PayComponent.create({ businessId, code: "FINE", name: "Fine", kind: "DEDUCTION" });
    const damage = await PayComponent.create({ businessId, code: "DMG", name: "Damage recovery", kind: "DEDUCTION" });
    await saveVariables(
      ctx,
      saveSchema.parse({ year: 2026, month: 12, rows: [{ employeeId: String(emp.rahul), amounts: { [String(fine._id)]: "1000" } }, { employeeId: String(emp.priya), amounts: { [String(damage._id)]: "3000" } }] }),
      { approved: true }
    );
    for (let m = 4; m <= 12; m++) {
      await createRun(ctx, createRunSchema.parse({ year: 2026, month: m }));
      const run = await PayrollRun.findOne({ businessId, year: 2026, month: m, status: "DRAFT" }).lean<Any>();
      runs[m] = String(run._id);
      await approveRun(ctx, runs[m], { payUnmarkedAsPresent: true });
      const paidOn = m === 12 ? "2026-12-31" : `2026-${String(m + 1).padStart(2, "0")}-01`;
      await markRunPaid(ctx, runs[m], { paidOn, reference: `NEFT-${m}` }, { approved: true });
    }
    expect(await PayrollRun.countDocuments({ businessId, status: "PAID" })).toBe(9);
  }, 300_000);

  it("December payslips: PF 12% of ₹15,000, PT ₹200, TDS, fine and damage, net pay", async () => {
    const { Payslip } = await import("@/models/hr");
    const slips = await Payslip.find({ businessId, payrollRunId: new Types.ObjectId(runs[12]) }).lean<Any[]>();
    const priya = slips.find((s) => String(s.employeeId) === String(emp.priya));
    const rahul = slips.find((s) => String(s.employeeId) === String(emp.rahul));
    // Priya: 1,00,000 − PF 1,800 − PT 200 − damage 3,000 = 95,000.
    expect([rs(priya.grossEarnings), line(priya, "deductions", "PF"), line(priya, "deductions", "PT"), line(priya, "deductions", "TDS"), line(priya, "deductions", "DMG"), rs(priya.netPay)]).toEqual([
      "100000", "1800", "200", "0", "3000", "95000",
    ]);
    // Rahul: 1,50,000 − PF 1,800 − PT 200 − TDS 13,770 − fine 1,000 = 1,33,230.
    expect([rs(rahul.grossEarnings), line(rahul, "deductions", "PF"), line(rahul, "deductions", "PT"), line(rahul, "deductions", "TDS"), line(rahul, "deductions", "FINE"), rs(rahul.netPay)]).toEqual([
      "150000", "1800", "200", "13770", "1000", "133230",
    ]);
  });

  it("Tax Declarations report shows both declarations", async () => {
    const r = await data("tax-declaration", "year=2026");
    expect([row(r, "E-101").regime, row(r, "E-101").submitted]).toEqual(["New", "Submitted"]);
    const rahul = row(r, "E-102");
    expect([rahul.regime, rahul.rentPaid, rahul.metroCity, rahul.sec80C, rahul.totalDeclared, rahul.verified]).toEqual(["Old", "480000.00", "Yes", "150000.00", "233000.00", "Checked"]);
  });

  it("Tax Calculation Sheet: Rahul's old-regime tax line by line (₹1,65,240), new regime ₹1,50,800", async () => {
    const r = await data("tax-calculation-sheet", `year=2026&employeeId=${emp.rahul}`);
    const at = (item: RegExp) => r.rows.find((x: Any) => item.test(x.item));
    // Old regime by hand:
    //   Gross 18,00,000 − HRA exempt 3,60,000 (least of 3,60,000 HRA, 4,08,000 rent − 10% basic, 3,60,000 = 50% basic)
    //   − standard deduction 50,000 − PT 2,400 = 13,87,600.
    //   VI-A: 80C 1,50,000 (incl. PF 21,600, capped) + 80CCD(1B) 50,000 + 80D 25,000 + 80TTA 8,000 = 2,33,000.
    //   Taxable 11,54,600 → 12,500 + 1,00,000 + 30% of 1,54,600 (46,380) = 1,58,880; cess 6,355.20; 1,65,235.20 → ₹1,65,240.
    // New regime: 18,00,000 − 75,000 = 17,25,000 → 20,000 + 40,000 + 60,000 + 25,000 = 1,45,000; + cess 5,800 = 1,50,800.
    expect(at(/^Gross salary/).OLD).toBe("1800000.00");
    expect(at(/HRA exemption/).OLD).toBe("360000.00");
    expect(at(/HRA exemption/).NEW).toBe("0.00");
    expect([at(/standard deduction/).OLD, at(/standard deduction/).NEW]).toEqual(["50000.00", "75000.00"]);
    expect(at(/professional tax/).OLD).toBe("2400.00");
    expect(at(/^Income chargeable/).OLD).toBe("1387600.00");
    expect(at(/^80C/).OLD).toBe("150000.00");
    expect(at(/^Total Chapter VI-A/).OLD).toBe("233000.00");
    expect([at(/^Taxable income/).OLD, at(/^Taxable income/).NEW]).toEqual(["1154600.00", "1725000.00"]);
    expect([at(/^Tax on taxable income/).OLD, at(/^Tax on taxable income/).NEW]).toEqual(["158880.00", "145000.00"]);
    expect([at(/cess/).OLD, at(/cess/).NEW]).toEqual(["6355.00", "5800.00"]);
    expect([at(/^Tax for the year/).OLD, at(/^Tax for the year/).NEW]).toEqual(["165240.00", "150800.00"]);
    // 9 months × 13,770 deducted; 41,310 left over Jan–Mar = 13,770 a month.
    expect(at(/TDS deducted so far/).OLD).toBe("123930.00");
    expect(at(/^Balance tax/).OLD).toBe("41310.00");
    expect(at(/^Monthly TDS/).OLD).toBe("13770.00");
  });

  it("Tax Projection: Priya pays nothing; Rahul is on track and would save ₹14,440 on the new regime", async () => {
    const r = await data("tax-projection", "year=2026");
    const priya = row(r, "E-101");
    expect([priya.monthsPaid, priya.monthsProjected, priya.annualGross, priya.taxableIncome, priya.totalTax, priya.tdsCheck, priya.betterRegime]).toEqual([
      9, 3, "1200000.00", "1125000.00", "0.00", "On track", "New",
    ]);
    const rahul = row(r, "E-102");
    expect([rahul.regime, rahul.actualGross, rahul.projectedGross, rahul.totalTax, rahul.tdsDeducted, rahul.balance, rahul.suggestedMonthlyTds, rahul.tdsCheck, rahul.betterRegime]).toEqual([
      "Old", "1350000.00", "450000.00", "165240.00", "123930.00", "41310.00", "13770.00", "On track", "New (saves 14440)",
    ]);
  });

  it("Form 24Q: 18 lines, TDS ₹1,23,930 from Rahul, none from Priya", async () => {
    const r = await data("form-24q", "year=2026");
    expect(r.rows).toHaveLength(18);
    expect(r.totals.tds).toBe("123930.00");
    expect(r.totals.amountPaid).toBe("2250000.00");
    const rahulDec = r.rows.find((x: Any) => x.employeeCode === "E-102" && x.month === "December 2026");
    expect([rahulDec.quarter, rahulDec.pan, rahulDec.section, rahulDec.tds, rahulDec.paidOn]).toEqual(["Q3", "ABCPM5678L", "192", "13770.00", "2026-12-31"]);
    expect(r.rows.filter((x: Any) => x.employeeCode === "E-101").every((x: Any) => x.tdsStatus === "Not deducted")).toBe(true);
  });

  it("Register of Fines (Dec 2026): the heard fine is fine, the unheard one is flagged", async () => {
    const r = await data("fines-register", "year=2026&month=12");
    expect(r.rows).toHaveLength(2);
    const [helmet, late] = r.rows;
    expect([helmet.act, helmet.showCause, helmet.heardBy, helmet.wages, helmet.amount, helmet.realisedOn]).toEqual([
      "Not wearing safety helmet on the shop floor", "Y", "Anil Kulkarni (Plant Manager)", "150000.00", "1000.00", "2026-12-31",
    ]);
    expect(helmet.remarks).toBe("");
    expect(late.showCause).toBe("N");
    expect(late.remarks).toContain("No show cause");
    expect(r.totals.amount).toBe("1500.00");
    expect(r.issues[0].message).toContain("1 fine(s)");
  });

  it("Register of Deductions for Damage or Loss (FY 2026-27): Priya's laptop, heard, 3 instalments", async () => {
    const r = await data("damage-loss-register", "year=2026&financial=1");
    expect(r.rows).toHaveLength(1);
    const p = r.rows[0];
    expect([p.employeeCode, p.recovery, p.heardBy]).toEqual(["E-101", "9000.00", "HR Manager"]);
    expect(p.showCause).toMatch(/^Yes/);
    expect(p.instalments).toContain("3 instalment(s)");
    expect(p.remarks).toContain("Pending");
    expect(r.issues ?? []).toHaveLength(0);
  });

  it("Wages and deductions registers (Dec 2026) carry the fine and the damage, within the 50% and 3% caps", async () => {
    const w = await data("wages-register", "year=2026&month=12");
    expect([row(w, "E-102").fines, row(w, "E-102").tds, row(w, "E-102").net]).toEqual(["1000.00", "13770.00", "133230.00"]);
    expect([row(w, "E-101").damage, row(w, "E-101").net]).toEqual(["3000.00", "95000.00"]);
    const dr = await data("deduction-register", "year=2026&month=12");
    expect(row(dr, "E-101").check).toBe("Within limits");
    expect(row(dr, "E-102").check).toBe("Within limits");
  });
});
