import { describe, it, expect } from "vitest";
import { wageHeads } from "@/lib/hr/wageCodeReports";

const line = (code: string, amount: string, label = code) => ({ code, label, amount });

describe("Code on Wages heads", () => {
  it("splits earnings and deductions into the register heads", () => {
    const h = wageHeads({
      earnings: [line("BASIC", "10000"), line("DA", "2000"), line("HRA", "4000"), line("CONV", "1000"), line("MED", "500"), line("OT", "800"), line("BONUS", "700"), line("ARREAR", "300")],
      deductions: [line("PF", "1440"), line("PT", "200"), line("LOAN", "1000"), line("FINE_LATE", "100", "Late fine"), line("CANTEEN", "300")],
      structure: { extraHeads: [{ code: "MED", amount: "500" }] },
      grossEarnings: "19300",
      totalDeductions: "3040",
      netPay: "16260",
    });
    expect(h.basic.toFixed(2)).toBe("10000.00");
    expect(h.da.toFixed(2)).toBe("2000.00");
    expect(h.allowances.toFixed(2)).toBe("1500.00"); // conveyance + added head
    expect(h.overtime.toFixed(2)).toBe("800.00");
    expect(h.bonus.toFixed(2)).toBe("700.00");
    expect(h.otherEarnings.toFixed(2)).toBe("300.00");
    expect(h.advances.toFixed(2)).toBe("1000.00");
    expect(h.fines.toFixed(2)).toBe("100.00");
    expect(h.otherDeductions.toFixed(2)).toBe("300.00");
    // basic + DA = 12000 of 19300 (62%): nothing deemed.
    expect(h.deemed.toFixed(2)).toBe("0.00");
  });

  it("deems excluded payments above half of the remuneration as wages", () => {
    const h = wageHeads({ earnings: [line("BASIC", "8000"), line("HRA", "6000"), line("SPECIAL", "6000")], deductions: [], grossEarnings: "20000", totalDeductions: "0", netPay: "20000" });
    // Excluded 12000 − 50% of 20000 = 2000 deemed; wages under the Code = 8000 + 2000.
    expect(h.deemed.toFixed(2)).toBe("2000.00");
    expect(h.codeWages.toFixed(2)).toBe("10000.00");
  });
});
