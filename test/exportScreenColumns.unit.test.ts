import { describe, expect, it } from "vitest";
import { screenColumns } from "@/lib/export/shared";

const COLUMNS = [
  { key: "employeeCode", label: "Emp. code", view: "employee" },
  { key: "name", label: "Name", view: "employee" },
  { key: "d1", label: "1", view: "days" },
  { key: "lopDays", label: "LOP", type: "number" },
  { key: "otHours", label: "OT hrs", view: ["otPayDays", "otLeaveDays"] },
  { key: "otPayDays", label: "OT days (pay)", type: "number" },
];
const keys = (columns: string | null) => screenColumns(COLUMNS, new URLSearchParams(columns === null ? "" : `columns=${columns}`)).map((c) => c.key);

describe("screenColumns", () => {
  it("keeps every column while the screen shows all", () => {
    expect(keys(null)).toEqual(["employeeCode", "name", "d1", "lopDays", "otHours", "otPayDays"]);
  });
  it("keeps the file columns of the screen columns shown", () => {
    expect(keys("employee,lopDays")).toEqual(["employeeCode", "name", "lopDays"]);
  });
  it("keeps a column tied to several screen columns while any of them is shown", () => {
    expect(keys("employee,otPayDays")).toEqual(["employeeCode", "name", "otHours", "otPayDays"]);
  });
  it("never returns an empty file", () => {
    expect(keys("unknown")).toHaveLength(COLUMNS.length);
  });
  it("leaves the screen keys out of the file columns", () => {
    expect(screenColumns(COLUMNS, new URLSearchParams())[0]).toEqual({ key: "employeeCode", label: "Emp. code", type: undefined });
  });
});
