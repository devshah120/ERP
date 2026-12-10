import { describe, it, expect } from "vitest";
import { testRule } from "@/lib/hr/customReports/engine";
import { aggregationsFor, operatorsFor, reportConfigSchema, resolvePeriod, type FilterRule } from "@/lib/hr/customReports/types";
import { configProblem, runKey, blankConfig } from "@/components/hr/customReports/logic";

const rule = (op: FilterRule["op"], value = "", value2 = ""): FilterRule => ({ field: "x", op, value, value2 });

describe("custom report filters", () => {
  it("compares text case-insensitively", () => {
    expect(testRule("Sales", "text", rule("eq", "sales"))).toBe(true);
    expect(testRule("Sales Team", "text", rule("contains", "TEAM"))).toBe(true);
    expect(testRule("Sales", "text", rule("notContains", "hr"))).toBe(true);
  });

  it("treats blanks as matching only not-equal and does-not-contain", () => {
    expect(testRule("", "text", rule("eq", "a"))).toBe(false);
    expect(testRule(null, "text", rule("neq", "a"))).toBe(true);
    expect(testRule(undefined, "text", rule("notContains", "a"))).toBe(true);
    expect(testRule(null, "money", rule("gt", "0"))).toBe(false);
    expect(testRule("", "text", rule("empty"))).toBe(true);
    expect(testRule("x", "text", rule("notEmpty"))).toBe(true);
  });

  it("compares money as decimals, not strings", () => {
    expect(testRule("1000.00", "money", rule("gt", "999.99"))).toBe(true);
    expect(testRule("9", "number", rule("lt", "10"))).toBe(true);
    expect(testRule("0.1", "money", rule("eq", "0.10"))).toBe(true);
  });

  it("takes between in either order and includes both ends", () => {
    expect(testRule("15000", "money", rule("between", "15000", "21000"))).toBe(true);
    expect(testRule("21000", "money", rule("between", "21000", "15000"))).toBe(true);
    expect(testRule("21000.01", "money", rule("between", "15000", "21000"))).toBe(false);
    expect(testRule("2026-04-15", "date", rule("between", "2026-04-01", "2026-04-30"))).toBe(true);
    expect(testRule("2026-05", "month", rule("lt", "2026-06"))).toBe(true);
  });

  it("reads Yes/No for booleans", () => {
    expect(testRule(true, "boolean", rule("eq", "true"))).toBe(true);
    expect(testRule(false, "boolean", rule("eq", "yes"))).toBe(false);
  });

  it("offers only meaningful operators and calculations per type", () => {
    expect(operatorsFor("text")).toContain("contains");
    expect(operatorsFor("money")).not.toContain("contains");
    expect(operatorsFor("text", true)).not.toContain("contains");
    expect(aggregationsFor("money")).toEqual(["sum", "avg", "min", "max", "count", "distinct"]);
    expect(aggregationsFor("date")).toEqual(["count", "distinct"]);
    expect(aggregationsFor("text")).not.toContain("sum");
  });
});

describe("custom report periods", () => {
  const today = new Date(Date.UTC(2026, 0, 20));

  it("resolves months, financial years and date ranges", () => {
    const last = resolvePeriod({ kind: "LAST_MONTH" as const }, today);
    expect(last.from?.toISOString().slice(0, 10)).toBe("2025-12-01");
    expect(last.to?.toISOString().slice(0, 10)).toBe("2025-12-31");

    const fy = resolvePeriod({ kind: "THIS_FY" }, today);
    expect(fy.from?.toISOString().slice(0, 10)).toBe("2025-04-01");
    expect(fy.to?.toISOString().slice(0, 10)).toBe("2026-03-31");
    expect(fy.months).toHaveLength(12);

    const feb = resolvePeriod({ kind: "MONTH", from: "2028-02", to: "" }, today);
    expect(feb.to?.toISOString().slice(0, 10)).toBe("2028-02-29");

    expect(resolvePeriod({ kind: "ALL" }, today).from).toBeNull();
  });

  it("refuses a period that ends before it starts", () => {
    expect(() => resolvePeriod({ kind: "DATES", from: "2026-02-01", to: "2026-01-01" }, today)).toThrow();
    expect(() => resolvePeriod({ kind: "MONTH" }, today)).toThrow();
  });
});

describe("custom report configuration", () => {
  it("needs a name and at least one column to save", () => {
    const base = blankConfig("EMPLOYEE");
    expect(reportConfigSchema.safeParse(base).success).toBe(false);
    expect(configProblem(null, { ...base, name: "Headcount" })).toBeTruthy();
    const ok = { ...base, name: "Headcount", modules: ["employee"], columns: [{ key: "emp.code", label: "", width: 0 }] };
    expect(reportConfigSchema.safeParse(ok).success).toBe(true);
  });

  it("re-runs the preview only when the data asked for changes", () => {
    const a = { ...blankConfig("EMPLOYEE"), columns: [{ key: "emp.code", label: "", width: 0 }] };
    const renamed = { ...a, name: "Another name", columns: [{ key: "emp.code", label: "", width: 180 }] };
    expect(runKey(renamed)).toBe(runKey(a));
    expect(runKey({ ...a, displayType: "SUMMARY" as const })).not.toBe(runKey({ ...a, displayType: "DETAILED" as const }));
  });
});
