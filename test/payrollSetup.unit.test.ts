import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { splitSalary, structureProblems, orderHeads, monthlyGrossFrom, structureGross, normalizeExtraHeads, extraHeadsKey, builtInHeadRules, DEFAULT_BUILT_IN_HEAD_RULES, HEAD_FIELDS, type StructureLine } from "@/lib/hr/salaryStructureMath";
import { previewSalary, previewPayslip, amountFromHeads, sameHeads } from "@/lib/hr/salaryForm";
import { computePayslip, ptFromSlabs, DEFAULT_RULES, type SalaryStructure, type StatutoryRules } from "@/lib/hr/payrollMath";
import { hrPfSettingsSchema, hrEsicSettingsSchema, hrPayrollSettingsSchema, hrBuiltInHeadsSchema } from "@/lib/settings/definitions";

const STANDARD: StructureLine[] = [
  { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 50 },
  { component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 },
  { component: "CONV", calcType: "FIXED", value: 1600 },
  { component: "SPECIAL", calcType: "BALANCE", value: 0 },
];

/** The built-in heads of a split, to 2 places (added heads are checked on their own). */
const str = (s: ReturnType<typeof splitSalary>) => Object.fromEntries(HEAD_FIELDS.map((k) => [k, s[k].toFixed(2)]));
const sum = (s: ReturnType<typeof splitSalary>) => structureGross(s);

describe("salary structure split", () => {
  it("splits the demo structure on ₹30,000 as the help example says", () => {
    expect(str(splitSalary(STANDARD, "30000"))).toEqual({
      basic: "15000.00",
      hra: "6000.00",
      conveyance: "1600.00",
      specialAllowance: "7400.00",
      otherAllowance: "0.00",
    });
  });

  it("puts the rounding into the balance so the heads add up to the gross", () => {
    const s = splitSalary(STANDARD, "25001");
    expect(sum(s).toFixed(2)).toBe("25001.00");
    expect(s.basic.toFixed(2)).toBe("12501.00"); // 12500.5 rounds half up
  });

  it("annual amounts are divided by 12", () => {
    expect(monthlyGrossFrom("360000", "ANNUAL").toFixed(2)).toBe("30000.00");
    expect(monthlyGrossFrom("30000", "MONTHLY").toFixed(2)).toBe("30000.00");
    // ₹3,50,000 a year: the balance head takes the paise, total still exact.
    const s = splitSalary(STANDARD, monthlyGrossFrom("350000", "ANNUAL"));
    expect(sum(s).toFixed(2)).toBe("29166.67");
  });

  it("refuses a gross smaller than the fixed heads", () => {
    expect(() => splitSalary([...STANDARD.slice(0, 2), { component: "CONV", calcType: "FIXED", value: 5000 }, STANDARD[3]], "5000")).toThrow(/more than the gross/);
  });

  it("splits into added heads too, and the balance can be one", () => {
    const lines: StructureLine[] = [
      { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 40 },
      { component: "DA", calcType: "PERCENT_OF_BASIC", value: 10 },
      { component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 },
      { component: "MED", calcType: "FIXED", value: 1250 },
      { component: "LTA", calcType: "BALANCE", value: 0 },
    ];
    const s = splitSalary(lines, "30000");
    expect(str(s)).toMatchObject({ basic: "12000.00", hra: "4800.00", specialAllowance: "0.00" });
    expect(s.extraHeads.map((h) => [h.code, h.amount.toFixed(2)])).toEqual([
      ["DA", "1200.00"],
      ["MED", "1250.00"],
      ["LTA", "10750.00"],
    ]);
    expect(sum(s).toFixed(2)).toBe("30000.00");
    expect(structureProblems([...lines, { component: "DA", calcType: "FIXED", value: 1 }], { DA: "Dearness allowance" }).map((p) => p[1]).join()).toMatch(/Dearness allowance is listed twice/);
  });

  it("tidies added heads for storing and comparing", () => {
    const rows = [{ code: "med", amount: "500" }, { code: "DA", amount: "1000.5" }, { code: "MED", amount: 250 }, { code: "LTA", amount: "0" }, { code: "", amount: "9" }];
    expect(normalizeExtraHeads(rows).map((h) => [h.code, h.amount.toFixed(2)])).toEqual([
      ["DA", "1000.50"],
      ["MED", "750.00"],
    ]);
    expect(extraHeadsKey(rows)).toBe("DA:1000.50|MED:750.00");
    expect(extraHeadsKey([])).toBe(extraHeadsKey([{ code: "X", amount: "0.00" }]));
    expect(structureGross({ basic: "10000", hra: "4000", extraHeads: rows }).toFixed(2)).toBe("15750.50");
  });

  it("reports unusable structures", () => {
    expect(structureProblems(STANDARD)).toEqual([]);
    expect(structureProblems(STANDARD.slice(0, 3)).map((p) => p[1]).join()).toMatch(/balance/);
    expect(structureProblems([...STANDARD, { component: "BASIC", calcType: "FIXED", value: 1 }]).map((p) => p[1]).join()).toMatch(/twice/);
    expect(structureProblems([{ component: "BASIC", calcType: "PERCENT_OF_BASIC", value: 50 }, STANDARD[3]]).length).toBeGreaterThan(0);
    expect(structureProblems([{ component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 }, STANDARD[3]]).map((p) => p[1]).join()).toMatch(/needs a Basic/);
  });
});

const structure = (over: Partial<SalaryStructure> = {}): SalaryStructure => ({
  basic: "15000",
  hra: "6000",
  conveyance: "1600",
  specialAllowance: "7400",
  otherAllowance: "0",
  pfApplicable: true,
  esiApplicable: true,
  ptApplicable: true,
  professionalTax: "200",
  monthlyTds: "0",
  ...over,
});
const ded = (r: ReturnType<typeof computePayslip>, code: string) => r.deductions.find((d) => d.code === code)?.amount.toFixed(2);
const base = { daysInMonth: 30, lopDays: 0, loans: [], reimbursements: "0" };

describe("payslip with added salary heads", () => {
  it("pays them prorated, puts PF heads in PF wages and keeps non-ESI heads out of ESI", () => {
    const s = structure({
      basic: "8000",
      hra: "3200",
      conveyance: "0",
      specialAllowance: "4000",
      extraHeads: [
        { code: "DA", label: "Dearness allowance", amount: "2000", pfApplicable: true },
        { code: "LTA", label: "Leave travel", amount: "3000", esiApplicable: false },
      ],
    });
    const r = computePayslip({ ...base, lopDays: 3, structure: s, rules: { ...DEFAULT_RULES, pfCapAtCeiling: false } });
    const earned = (code: string) => r.earnings.find((l) => l.code === code)?.amount.toFixed(2);
    expect(earned("DA")).toBe("1800.00");
    expect(earned("LTA")).toBe("2700.00");
    // PF on basic + DA earned: (7200 + 1800) × 12%.
    expect(r.pfWages.toFixed(2)).toBe("9000.00");
    expect(ded(r, "PF")).toBe("1080.00");
    // ESI: full gross without LTA is 17,200 (within 21,000); ESI wages leave the earned LTA out.
    expect(r.grossEarnings.toFixed(2)).toBe("18180.00");
    expect(r.esiWages.toFixed(2)).toBe("15480.00");
  });
});

describe("payslip with edited built-in heads", () => {
  const s = structure({ basic: "8000", hra: "3200", conveyance: "1600", specialAllowance: "4000" });
  const earned = (r: ReturnType<typeof computePayslip>, code: string) => r.earnings.find((l) => l.code === code);

  it("pays exactly as before when nothing was edited", () => {
    const saved = builtInHeadRules(hrBuiltInHeadsSchema.parse({}));
    expect(saved).toEqual(DEFAULT_BUILT_IN_HEAD_RULES);
    const before = computePayslip({ ...base, structure: s });
    const after = computePayslip({ ...base, structure: s, rules: { ...DEFAULT_RULES, heads: saved } });
    expect(after.pfWages.toFixed(2)).toBe(before.pfWages.toFixed(2));
    expect(after.esiWages.toFixed(2)).toBe(before.esiWages.toFixed(2));
    expect(earned(after, "HRA")?.label).toBe("House rent allowance");
  });

  it("uses the new names and PF / ESI flags", () => {
    const heads = builtInHeadRules(hrBuiltInHeadsSchema.parse({ basicName: "Basic salary", hraPf: true, convEsi: false }));
    const r = computePayslip({ ...base, lopDays: 3, structure: s, rules: { ...DEFAULT_RULES, pfCapAtCeiling: false, heads } });
    expect(earned(r, "BASIC")?.label).toBe("Basic salary");
    // PF on basic + HRA earned: (7200 + 2880).
    expect(r.pfWages.toFixed(2)).toBe("10080.00");
    // ESI leaves conveyance out: gross 15,120 less earned conveyance 1,440.
    expect(r.grossEarnings.toFixed(2)).toBe("15120.00");
    expect(r.esiWages.toFixed(2)).toBe("13680.00");
    // Basic out of PF: no PF at all when no head counts.
    const noPf = computePayslip({ ...base, structure: s, rules: { ...DEFAULT_RULES, heads: builtInHeadRules({ basicPf: false }) } });
    expect(noPf.pfWages.toFixed(2)).toBe("0.00");
    expect(ded(noPf, "PF")).toBeUndefined();
  });
});

describe("payslip with HR settings", () => {
  it("default settings match the old hardcoded rules", () => {
    const rules = {
      ...DEFAULT_RULES,
      pfEmployeeRate: new Decimal(hrPfSettingsSchema.parse({}).employeeRate).div(100),
    };
    const a = computePayslip({ ...base, structure: structure({ basic: "18000" }) });
    const b = computePayslip({ ...base, structure: structure({ basic: "18000" }), rules });
    expect(ded(a, "PF")).toBe("1800.00");
    expect(ded(b, "PF")).toBe("1800.00");
    expect(hrEsicSettingsSchema.parse({})).toEqual({ esicApplicable: true, esiOn: "GROSS", grossLimit: 21000, employeeRate: 0.75, employerRate: 3.25 });
    expect(hrPayrollSettingsSchema.parse({}).salaryAmountBasis).toBe("MONTHLY");
  });

  it("PF on the whole basic when the ceiling cap is off", () => {
    const rules: StatutoryRules = { ...DEFAULT_RULES, pfCapAtCeiling: false };
    expect(ded(computePayslip({ ...base, structure: structure({ basic: "18000" }), rules }), "PF")).toBe("2160.00");
  });

  it("switching PF or ESI off for the workspace drops them", () => {
    const r = computePayslip({ ...base, structure: structure({ basic: "8000", hra: "3200", conveyance: "1600", specialAllowance: "2200" }), rules: { ...DEFAULT_RULES, pfEnabled: false, esiEnabled: false } });
    expect(ded(r, "PF")).toBeUndefined();
    expect(ded(r, "ESI")).toBeUndefined();
    expect(r.employerContributions).toEqual([]);
  });

  it("a higher ESI limit brings a ₹30,000 gross into ESI", () => {
    expect(ded(computePayslip({ ...base, structure: structure() }), "ESI")).toBeUndefined();
    const r = computePayslip({ ...base, structure: structure(), rules: { ...DEFAULT_RULES, esiGrossLimit: "35000" } });
    expect(ded(r, "ESI")).toBe("225.00"); // 0.75% of 30,000
  });

  it("PT slabs replace the fixed amount, with a February rate", () => {
    const slabs = [
      { minGross: "0", maxGross: "11999.99", amount: "0", februaryAmount: "0" },
      { minGross: "12000", maxGross: "0", amount: "200", februaryAmount: "300" },
    ];
    expect(ptFromSlabs(slabs, new Decimal("11000"))?.toFixed(2)).toBe("0.00");
    expect(ptFromSlabs(slabs, new Decimal("30000"), 2)?.toFixed(2)).toBe("300.00");
    const rules = { ...DEFAULT_RULES, ptSlabs: slabs };
    expect(ded(computePayslip({ ...base, structure: structure({ professionalTax: "999" }), rules, month: 5 }), "PT")).toBe("200.00");
    expect(ded(computePayslip({ ...base, structure: structure({ basic: "5000", hra: "2000", conveyance: "1000", specialAllowance: "1000" }), rules }), "PT")).toBeUndefined();
    // No slabs: the employee's own amount, as before.
    expect(ded(computePayslip({ ...base, structure: structure({ professionalTax: "150" }) }), "PT")).toBe("150.00");
  });
});

describe("live salary split on the employee form", () => {
  const structure = { lines: STANDARD, roundingDecimals: 0 };

  it("fills the heads and says how each is worked out", () => {
    const p = previewSalary(structure, "30000", "MONTHLY");
    expect(p.heads).toEqual({ basic: "15000", hra: "6000", conveyance: "1600", specialAllowance: "7400", otherAllowance: "0", extraHeads: [] });
    expect(p.rules).toMatchObject({ basic: "50% of gross", hra: "40% of basic", otherAllowance: "Not in this structure" });
    expect(p.problem).toBeNull();
    expect(previewSalary(structure, "360000", "ANNUAL").heads).toEqual(p.heads);
  });

  it("shows zeros, not an error, until something is typed; explains amounts that can't be split", () => {
    expect(previewSalary(structure, "", "MONTHLY")).toMatchObject({ problem: null, heads: { basic: "0" } });
    expect(previewSalary(structure, "30,000", "MONTHLY").problem).toMatch(/digits only/);
    expect(previewSalary(structure, "1000", "MONTHLY")).toMatchObject({ problem: expect.stringMatching(/more than the gross/), heads: { basic: "0" } });
  });

  it("starts someone whose heads were typed by hand from their present gross", () => {
    expect(amountFromHeads({ basic: "18000", hra: "8000.50" }, "MONTHLY")).toBe("26000.5");
    expect(amountFromHeads({ basic: "10000" }, "ANNUAL")).toBe("120000");
    expect(amountFromHeads({ basic: "0", hra: "" }, "MONTHLY")).toBeNull();
    expect(sameHeads({ basic: "15000" }, { basic: "15000.00", hra: "0" })).toBe(true);
    expect(sameHeads({ basic: "15000", extraHeads: [{ code: "DA", amount: "1000" }] }, { basic: "15000", extraHeads: [{ code: "DA", amount: "1000.00" }] })).toBe(true);
    expect(sameHeads({ basic: "15000", extraHeads: [{ code: "DA", amount: "1000" }] }, { basic: "15000" })).toBe(false);
    expect(amountFromHeads({ basic: "10000", extraHeads: [{ code: "DA", amount: "1000" }] }, "MONTHLY")).toBe("11000");
  });

  it("fills added heads from the structure", () => {
    const withDa = { lines: [...STANDARD.slice(0, 2), { component: "DA", calcType: "PERCENT_OF_BASIC" as const, value: 10 }, STANDARD[3]], roundingDecimals: 0 };
    const p = previewSalary(withDa, "30000", "MONTHLY");
    expect(p.heads.extraHeads).toEqual([{ code: "DA", amount: "1500" }]);
    expect(p.extraRules).toEqual({ DA: "10% of basic" });
    expect(previewSalary(withDa, "", "MONTHLY").heads.extraHeads).toEqual([{ code: "DA", amount: "0" }]);
  });
});

describe("deductions and net pay on the employee form", () => {
  // The salary sheet: ₹10,000 = basic 5,000 + HRA 2,000 + Advance Bonus 417 + other 2,583.
  const form = {
    basic: "5000",
    hra: "2000",
    conveyance: "0",
    specialAllowance: "0",
    otherAllowance: "2583",
    extraHeads: [{ code: "ADVBONUS", amount: "417" }],
    pfApplicable: true,
    esiApplicable: true,
    ptApplicable: true,
    professionalTax: "200",
    monthlyTds: "",
  };
  const preview = { rules: DEFAULT_RULES, heads: [{ code: "ADVBONUS", name: "Advance Bonus", esiApplicable: true, pfApplicable: false, sortOrder: 0 }] };

  it("takes PF, ESI and PT as payroll does; the employer's share is not deducted", () => {
    const p = previewPayslip(form, preview, 6);
    expect(p.grossEarnings.toFixed(2)).toBe("10000.00");
    expect(p.earnings.find((l) => l.code === "ADVBONUS")?.label).toBe("Advance Bonus");
    expect(Object.fromEntries(p.deductions.map((l) => [l.code, l.amount.toFixed(2)]))).toEqual({ PF: "600.00", ESI: "75.00", PT: "200.00" });
    expect(Object.fromEntries(p.employerContributions.map((l) => [l.code, l.amount.toFixed(2)]))).toEqual({ PF_ER: "600.00", ESI_ER: "325.00" });
    expect(p.netPay.toFixed(2)).toBe("9125.00");
  });

  it("follows the ticks and ignores a TDS that is not a number", () => {
    const p = previewPayslip({ ...form, esiApplicable: false, ptApplicable: false, monthlyTds: "abc" }, preview, 6);
    expect(p.deductions.map((l) => l.code)).toEqual(["PF"]);
    expect(p.netPay.toFixed(2)).toBe("9400.00");
  });
});

describe("salary heads in the structure's order", () => {
  it("lists heads as the structure's lines, unnamed heads after", () => {
    const rows = ["BASIC", "HRA", "CONV", "SPECIAL", "DA"].map((code) => ({ code }));
    expect(orderHeads(rows, ["BASIC", "SPECIAL", "HRA", "CONV"]).map((r) => r.code)).toEqual(["BASIC", "SPECIAL", "HRA", "CONV", "DA"]);
    expect(orderHeads(rows, undefined).map((r) => r.code)).toEqual(["BASIC", "HRA", "CONV", "SPECIAL", "DA"]);
  });

  it("payslip earnings and the employee form follow the structure's order", () => {
    const lines: StructureLine[] = [STANDARD[0], STANDARD[3], STANDARD[1], STANDARD[2]];
    const preview = previewSalary({ lines }, "50200", "MONTHLY");
    expect(preview.order).toEqual(["BASIC", "SPECIAL", "HRA", "CONV"]);
    const slip = computePayslip({
      structure: { basic: 25100, hra: 10040, conveyance: 1600, specialAllowance: 13460, otherAllowance: 0, headOrder: preview.order, pfApplicable: false, esiApplicable: false, ptApplicable: false, professionalTax: 0, monthlyTds: 0 },
      daysInMonth: 30,
      lopDays: 0,
      loans: [],
      reimbursements: "0",
    });
    expect(slip.earnings.map((l) => l.code)).toEqual(["BASIC", "SPECIAL", "HRA", "CONV"]);
    expect(slip.grossEarnings.toFixed(2)).toBe("50200.00");
  });
});
