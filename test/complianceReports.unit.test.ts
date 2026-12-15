import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { computeIncomeTax, hraExemption, slabTax, regimeRules } from "@/lib/hr/incomeTax";
import { fyMonths, pfExitCode } from "@/lib/hr/complianceReports";
import { HR_REPORTS, HR_REPORT_CATEGORIES } from "@/lib/hr/reportCatalog";

const tax = (gross: number, extra: Partial<Parameters<typeof computeIncomeTax>[0]> = {}) =>
  computeIncomeTax({ fy: 2026, regime: "NEW", gross, basic: 0, hra: 0, professionalTax: 0, employeePf: 0, ...extra });

describe("income tax, new regime (FY 2026-27)", () => {
  it("pays nothing up to ₹12.75 lakh of salary (standard deduction + 87A rebate)", () => {
    const r = tax(1_275_000);
    expect(r.taxableIncome.toFixed(0)).toBe("1200000");
    expect(r.taxOnIncome.toFixed(0)).toBe("60000");
    expect(r.rebate.toFixed(0)).toBe("60000");
    expect(r.totalTax.toFixed(0)).toBe("0");
  });

  it("gives marginal relief just above the rebate limit", () => {
    // Taxable 12,25,000: slab tax 63,750, but no more than the 25,000 above 12 lakh; + 4% cess.
    const r = tax(1_300_000);
    expect(r.taxableIncome.toFixed(0)).toBe("1225000");
    expect(r.totalTax.toFixed(0)).toBe("26000");
  });

  it("works through the slabs", () => {
    expect(tax(2_075_000).totalTax.toFixed(0)).toBe("208000");
  });

  it("caps the surcharge at the income above ₹50 lakh", () => {
    // Taxable 50,10,000: tax 10,83,000; 10% surcharge would be 1,08,300 but only 7,000 is due.
    const r = tax(5_085_000);
    expect(r.taxableIncome.toFixed(0)).toBe("5010000");
    expect(r.surcharge.toFixed(0)).toBe("7000");
    expect(r.totalTax.toFixed(0)).toBe("1133600");
  });

  it("ignores investments and professional tax", () => {
    const r = tax(1_500_000, { professionalTax: 2500, employeePf: 21600, declaration: { sec80C: 150000, rentPaid: 300000 } });
    expect(r.professionalTax.toFixed(0)).toBe("0");
    expect(r.deductions.total.toFixed(0)).toBe("0");
    expect(r.hraExemption.toFixed(0)).toBe("0");
  });
});

describe("income tax, old regime", () => {
  it("applies HRA exemption, PT, 80C with PF (capped) and 80D", () => {
    const r = computeIncomeTax({
      fy: 2026,
      regime: "OLD",
      gross: 1_000_000,
      basic: 500_000,
      hra: 200_000,
      professionalTax: 2400,
      employeePf: 60_000,
      declaration: { rentPaid: 240_000, sec80C: 100_000, sec80D: 25_000 },
    });
    expect(r.hraExemption.toFixed(0)).toBe("190000");
    expect(r.standardDeduction.toFixed(0)).toBe("50000");
    expect(r.incomeFromSalary.toFixed(0)).toBe("757600");
    expect(r.deductions.sec80C.toFixed(0)).toBe("150000");
    expect(r.taxableIncome.toFixed(0)).toBe("582600");
    expect(r.totalTax.toFixed(0)).toBe("30180");
  });

  it("rebates the tax up to ₹5 lakh", () => {
    const r = computeIncomeTax({ fy: 2026, regime: "OLD", gross: 550_000, basic: 0, hra: 0, professionalTax: 0, employeePf: 0 });
    expect(r.taxableIncome.toFixed(0)).toBe("500000");
    expect(r.totalTax.toFixed(0)).toBe("0");
  });

  it("HRA exemption is the least of the three limits", () => {
    expect(hraExemption(new Decimal(100000), new Decimal(400000), new Decimal(300000), true).toFixed(0)).toBe("100000");
    expect(hraExemption(new Decimal(300000), new Decimal(400000), new Decimal(100000), true).toFixed(0)).toBe("60000");
    expect(hraExemption(new Decimal(300000), new Decimal(400000), new Decimal(0), true).toFixed(0)).toBe("0");
  });

  it("older years keep their own slabs", () => {
    expect(slabTax(new Decimal(1_000_000), regimeRules(2024, "NEW").slabs).toFixed(0)).toBe("50000");
  });
});

describe("PF exit codes and the financial year", () => {
  it("reads the reason", () => {
    expect(pfExitCode({ employmentStatus: "RESIGNED" }).code).toBe("C");
    expect(pfExitCode({ employmentStatus: "RETIRED", dateOfBirth: new Date(Date.UTC(1966, 0, 1)), dateOfExit: new Date(Date.UTC(2026, 0, 31)) }).code).toBe("S");
    expect(pfExitCode({ employmentStatus: "RETIRED", dateOfBirth: new Date(Date.UTC(1980, 0, 1)), dateOfExit: new Date(Date.UTC(2026, 0, 31)) }).code).toBe("R");
    expect(pfExitCode({ employmentStatus: "TERMINATED", exitReason: "Died in an accident" }).code).toBe("D");
  });

  it("runs April to March", () => {
    const m = fyMonths(2026);
    expect(m).toHaveLength(12);
    expect(m[0]).toEqual({ year: 2026, month: 4 });
    expect(m[11]).toEqual({ year: 2027, month: 3 });
  });
});

describe("report catalog", () => {
  it("lists every report once and only known reports in groups", () => {
    const keys = HR_REPORTS.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    const grouped = HR_REPORT_CATEGORIES.flatMap((c) => c.keys);
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const k of grouped) expect(keys).toContain(k);
  });
});
