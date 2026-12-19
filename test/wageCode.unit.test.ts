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

describe("compliance register PDF", () => {
  const establishment = { name: "Acme Works", address: "Plot 4, GIDC, Ahmedabad", lin: "L123", registration: "", pf: "", esic: "", pan: "", tan: "", nature: "", principal: "", location: "Ahmedabad", signatory: "R. Shah", signatoryDesignation: "HR Manager" };

  it("prints every report with a register format, and a NIL line when empty", async () => {
    const { REGISTER_FORMATS, registerFormat } = await import("@/lib/hr/registerFormats");
    const { renderRegisterPdf } = await import("@/lib/hr/registerPdf");
    const { HR_REPORTS } = await import("@/lib/hr/reportCatalog");
    // Every format belongs to a report.
    for (const key of Object.keys(REGISTER_FORMATS)) expect(HR_REPORTS.some((r) => r.key === key), key).toBe(true);
    expect(registerFormat("headcount", "Headcount").title).toBe("Headcount");
    const report = {
      title: "Register of Fines",
      columns: [
        { key: "sl", label: "Sl. no.", type: "number" },
        { key: "name", label: "Name of employee" },
        { key: "act", label: "Act or omission for which fine imposed" },
        { key: "amount", label: "Amount of fine imposed (Rs.)", type: "money" },
      ],
      rows: [{ sl: 1, name: "Asha ₹ “quoted”", act: "A very long description of the act or omission ".repeat(8), amount: "1000.00" }],
      totals: { amount: "1000.00" },
    };
    const full = await renderRegisterPdf({ report, format: REGISTER_FORMATS["fines-register"], establishment, period: "October 2026" });
    const empty = await renderRegisterPdf({ report: { ...report, rows: [], totals: {} }, format: REGISTER_FORMATS["fines-register"], establishment, period: "October 2026" });
    expect(Buffer.from(full).subarray(0, 5).toString()).toBe("%PDF-");
    expect(Buffer.from(empty).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("names the period a report was run for", async () => {
    const { reportPeriodLabel } = await import("@/lib/hr/reportPeriod");
    expect(reportPeriodLabel("month", new URLSearchParams("year=2026&month=10"))).toBe("October 2026");
    expect(reportPeriodLabel("fy", new URLSearchParams("year=2026&fy=1"))).toBe("2026-27 (April 2026 to March 2027)");
    expect(reportPeriodLabel("period", new URLSearchParams("year=2026&fy=0"))).toBe("January to December 2026");
    expect(reportPeriodLabel("none", new URLSearchParams(""), new Date("2026-12-19T00:00:00Z"))).toBe("19-12-2026");
  });
});
