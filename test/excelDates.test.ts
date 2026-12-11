import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { toCsv, toXlsx } from "@/lib/export/exporter";
import { asDate, dmy, dmyInText } from "@/lib/format/excelDate";

describe("Every Excel and CSV writes dates DD-MM-YYYY", () => {
  const payload = {
    title: "Register 2026-12-01 to 2026-12-31",
    filterNote: "From: 2026-12-01 · Document no: INV-2026-2027-000001",
    columns: [
      { key: "date", label: "Date", type: "date" },
      { key: "joined", label: "Joined" }, // not typed as a date
      { key: "at", label: "Created", type: "datetime" },
      { key: "code", label: "Code" },
    ],
    rows: [{ date: new Date("2026-12-05T00:00:00Z"), joined: "2026-04-01", at: "2026-12-05T10:15:00.000Z", code: "INV-2026-2027-000001" }],
  };

  it("converts days, leaves codes alone", () => {
    expect(dmy("2026-12-05")).toBe("05-12-2026");
    expect(dmy("INV-1")).toBe("INV-1");
    expect(dmyInText(payload.filterNote)).toBe("From: 01-12-2026 · Document no: INV-2026-2027-000001");
    expect(asDate("2026-2027")).toBeNull();
  });

  it("CSV", () => {
    const lines = toCsv(payload).replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe("Register 01-12-2026 to 31-12-2026");
    expect(lines.at(-1)).toBe("05-12-2026,01-04-2026,05-12-2026 10:15,INV-2026-2027-000001");
  });

  it("Excel: real dates with a DD-MM-YYYY format, untyped day strings included", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await toXlsx(payload)) as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    const last = ws.getRow(ws.rowCount);
    expect(last.getCell(1).value).toBeInstanceOf(Date);
    expect(last.getCell(1).numFmt).toBe("dd-mm-yyyy");
    expect(last.getCell(2).value).toBeInstanceOf(Date);
    expect(last.getCell(2).numFmt).toBe("dd-mm-yyyy");
    expect(last.getCell(3).numFmt).toBe("dd-mm-yyyy hh:mm");
    expect(last.getCell(4).value).toBe("INV-2026-2027-000001");
    expect(ws.getCell(1, 1).value).toBe("Register 01-12-2026 to 31-12-2026");
  });
});
