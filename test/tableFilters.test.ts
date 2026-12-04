import { describe, it, expect } from "vitest";
import { activeFilters, describeFilter, dropdownValues, matchesFilter } from "@/lib/table/filters";
import { applyReportView, parseReportView, reportFilterFields, reportViewParams } from "@/lib/hr/reportView";
import type { HrReportPayload } from "@/lib/hr/reportCatalog";

describe("column filters", () => {
  it("matches text by part, exactly, or blank", () => {
    expect(matchesFilter("Human Resources", "resou")).toBe(true);
    expect(matchesFilter("Human Resources", "=Human")).toBe(false);
    expect(matchesFilter("Human Resources", "=human resources")).toBe(true);
    expect(matchesFilter("", "=")).toBe(true);
    expect(matchesFilter("x", "=")).toBe(false);
    expect(matchesFilter(null, "a")).toBe(false);
    expect(matchesFilter(null, "  ")).toBe(true);
  });

  it("compares numbers and money without rounding", () => {
    expect(matchesFilter("1500.10", ">1500", "money")).toBe(true);
    expect(matchesFilter("1500.10", "1,500.10", "money")).toBe(true);
    expect(matchesFilter("1500.10", "<=1500.09", "money")).toBe(false);
    expect(matchesFilter(15, "10-20", "number")).toBe(true);
    expect(matchesFilter(-5, "-10--1", "number")).toBe(true);
    expect(matchesFilter("", "5", "number")).toBe(false);
    // Half typed: keep showing everything.
    expect(matchesFilter(15, ">", "number")).toBe(true);
  });

  it("matches dates by range, either side open", () => {
    expect(matchesFilter("2026-04-01", "2026-04-01..2026-04-30", "date")).toBe(true);
    expect(matchesFilter("2026-04-30T00:00:00.000Z", "2026-04-01..2026-04-30", "date")).toBe(true);
    expect(matchesFilter("2026-05-01", "..2026-04-30", "date")).toBe(false);
    expect(matchesFilter("2026-05-01", "2026-05-01..", "date")).toBe(true);
    expect(matchesFilter("", "2026-05-01..", "date")).toBe(false);
  });

  it("ignores empty filters and describes the others", () => {
    expect(activeFilters({ a: "", b: "..", c: "x" })).toEqual({ c: "x" });
    expect(describeFilter("Joined", "2026-04-01..", "date")).toBe("Joined: from 01/04/2026");
    expect(describeFilter("Department", "=Sales")).toBe("Department: Sales");
  });

  it("offers a dropdown only for a few shared values", () => {
    expect(dropdownValues(["B", "A", "A", ""])).toEqual(["A", "B"]);
    expect(dropdownValues(["a", "b", "c", "d", "e"])).toBeNull();
    expect(dropdownValues([])).toBeNull();
  });
});

const report = (): HrReportPayload => ({
  title: "Form 16",
  filterNote: "Note.",
  columns: [
    { key: "employeeCode", label: "Emp. code" },
    { key: "name", label: "Name" },
    { key: "department", label: "Department" },
    { key: "gross", label: "Gross salary", type: "money" },
  ],
  rows: [
    { employeeCode: "E1", name: "Asha", department: "Sales", gross: "100000.10", panStatus: "Available" },
    { employeeCode: "E2", name: "Dev", department: "Sales", gross: "200000.20", panStatus: "Missing" },
    { employeeCode: "E3", name: "Ravi", department: "", gross: "50000.00", panStatus: "Missing" },
  ],
  totals: { gross: "350000.30" },
  summary: [
    { label: "Employees", value: "3", of: "count" },
    { label: "Gross", value: "350000.30", of: "sum:gross" },
    { label: "PAN missing", value: "2", of: "count:panStatus=Missing" },
    { label: "Run total", value: "9" },
  ],
  filters: [{ key: "panStatus", label: "PAN", values: ["Available", "Missing"] }],
});

describe("report view", () => {
  it("leaves an unfiltered report as it is", () => {
    expect(applyReportView(report(), { filters: {} })).toEqual(report());
  });

  it("filters and works the totals and headline figures out again", () => {
    const r = applyReportView(report(), { filters: { department: "=Sales" } });
    expect(r.rows.map((x) => x.employeeCode)).toEqual(["E1", "E2"]);
    expect(r.totals).toEqual({ gross: "300000.30" });
    expect(r.summary?.map((s) => [s.label, s.value])).toEqual([["Employees", "2"], ["Gross", "300000.30"], ["PAN missing", "1"]]);
    expect(r.filterNote).toBe("Filtered by Department: Sales. Note.");
  });

  it("filters on a declared field that is not a column", () => {
    const r = applyReportView(report(), { filters: { panStatus: "=Missing" }, query: "dev" });
    expect(r.rows.map((x) => x.employeeCode)).toEqual(["E2"]);
    expect(r.filterNote).toContain("PAN: Missing; Search “dev”");
  });

  it("drops subtotal rows, keeps the first column and renumbers serials", () => {
    const p: HrReportPayload = {
      title: "x",
      columns: [{ key: "sr", label: "Sr." }, { key: "a", label: "A" }, { key: "b", label: "B" }],
      rows: [{ sr: 1, a: "x" }, { sr: 2, a: "y" }, { a: "y total", _subtotal: true }],
    };
    expect(applyReportView(p, { filters: { a: "y" } }).rows).toEqual([{ sr: 1, a: "y" }]);
    expect(applyReportView(p, { filters: {}, columns: ["b"] }).columns.map((c) => c.key)).toEqual(["sr", "b"]);
    expect(applyReportView(p, { filters: {} }).rows).toHaveLength(3);
  });

  it("offers department, employee and declared dropdowns", () => {
    const f = reportFilterFields(report());
    // One department and one blank: nothing to choose between.
    expect(f.map((x) => x.key)).toEqual(["employeeCode", "panStatus"]);
    expect(f[0].options[0]).toEqual({ value: "=E1", label: "E1 · Asha" });
    const two = report();
    two.rows[0].department = "HR";
    expect(reportFilterFields(two)[0].options.map((o) => o.value)).toEqual(["=HR", "=Sales", "="]);
  });

  it("survives the trip through the download link", () => {
    const view = { filters: { department: "=R&D, Pune", gross: ">1000", name: "" }, query: "a b", columns: ["name", "gross"] };
    const sp = new URLSearchParams(reportViewParams(view));
    expect(parseReportView(new URLSearchParams(sp.toString()))).toEqual({ filters: { department: "=R&D, Pune", gross: ">1000" }, query: "a b", columns: ["name", "gross"] });
    expect(parseReportView(new URLSearchParams("year=2026"))).toEqual({ filters: {}, query: undefined, columns: undefined });
  });
});
