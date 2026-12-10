import { describe, it, expect } from "vitest";
import { xlsxCellText } from "@/lib/import/service";

/** What an uploaded .xlsx cell reads as: Excel stores more than plain strings and numbers. */
describe("xlsxCellText", () => {
  it("reads plain values", () => {
    expect(xlsxCellText(null)).toBe("");
    expect(xlsxCellText(" Asha ")).toBe("Asha");
    expect(xlsxCellText(9820011221)).toBe("9820011221");
    expect(xlsxCellText(true)).toBe("true");
  });

  it("reads an e-mail or web address Excel turned into a link as its text", () => {
    expect(xlsxCellText({ text: "asha@nexora.example", hyperlink: "mailto:asha@nexora.example" })).toBe("asha@nexora.example");
    expect(xlsxCellText({ text: { richText: [{ text: "asha@" }, { text: "nexora.example" }] }, hyperlink: "mailto:asha@nexora.example" })).toBe("asha@nexora.example");
    expect(xlsxCellText({ hyperlink: "mailto:ravi@nexora.example" })).toBe("ravi@nexora.example");
  });

  it("reads dates, times, rich text, formulas and errors", () => {
    expect(xlsxCellText(new Date(Date.UTC(2026, 10, 1)))).toBe("2026-11-01");
    expect(xlsxCellText(new Date(Date.UTC(1899, 11, 30, 9, 30)))).toBe("09:30");
    expect(xlsxCellText({ richText: [{ text: "Surat " }, { text: "plant" }] })).toBe("Surat plant");
    expect(xlsxCellText({ formula: "A1*2", result: 30000 })).toBe("30000");
    expect(xlsxCellText({ formula: "DATE(2026,11,1)", result: new Date(Date.UTC(2026, 10, 1)) })).toBe("2026-11-01");
    expect(xlsxCellText({ sharedFormula: "B2", result: "x@y.example" })).toBe("x@y.example");
    expect(xlsxCellText({ formula: "A1" })).toBe("");
    expect(xlsxCellText({ error: "#N/A" })).toBe("#N/A");
  });
});
