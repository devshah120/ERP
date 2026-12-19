import ExcelJS from "exceljs";
import { EXCEL_DATE_FORMAT, EXCEL_DATETIME_FORMAT, asDate, dmyInText, formatDmy, isWholeDay } from "@/lib/format/excelDate";

export type ExportFormat = "csv" | "xlsx";

export interface ExportColumn {
  key: string;
  label: string;
  type?: string;
}

export interface ExportPayload {
  /** Sheet/file title, e.g. "Sales Register". */
  title: string;
  columns: ExportColumn[];
  /** A row with `_bold: true` (a subtotal or closing line) is written in bold. */
  rows: Record<string, unknown>[];
  /** Optional footer totals keyed by column. */
  totals?: Record<string, string>;
  /** Headline figures written above the table (xlsx) or as comment rows (csv). */
  summary?: { label: string; value: string }[];
  /** Human-readable description of the filters that produced this data. */
  filterNote?: string;
}

const NUMERIC_TYPES = new Set(["money", "number"]);

function cellValue(row: Record<string, unknown>, col: ExportColumn): string | number | Date | null {
  const raw = row[col.key];
  if (raw === null || raw === undefined || raw === "") return null;

  // Keep numbers and dates as real types so Excel can sort, sum and format
  // them — exporting everything as text is the classic spreadsheet bug.
  if (NUMERIC_TYPES.has(col.type ?? "")) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : String(raw);
  }
  if (col.type === "date" || col.type === "datetime") {
    const d = raw instanceof Date ? raw : new Date(String(raw));
    return Number.isNaN(d.getTime()) ? String(raw) : d;
  }
  // A date in a column not typed as one (a yyyy-mm-dd day, a timestamp) is still written as a date,
  // so every date in every file reads DD-MM-YYYY.
  return asDate(raw) ?? String(raw);
}

/** A date cell shows its time only in a datetime column, or when an untyped value has one. */
function showsTime(col: ExportColumn, d: Date): boolean {
  return col.type === "datetime" || (col.type !== "date" && !isWholeDay(d));
}

/** The value as a CSV cell holds it: dates as DD-MM-YYYY (with the time where it has one). */
function csvValue(row: Record<string, unknown>, col: ExportColumn): unknown {
  const v = cellValue(row, col);
  return v instanceof Date ? formatDmy(v, showsTime(col, v)) : v;
}

/** RFC 4180 quoting: wrap in quotes and double any embedded quote. */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = value instanceof Date ? formatDmy(value) : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(payload: ExportPayload): string {
  const lines: string[] = [];

  lines.push(csvCell(dmyInText(payload.title)));
  if (payload.filterNote) lines.push(csvCell(dmyInText(payload.filterNote)));
  for (const s of payload.summary ?? []) lines.push(`${csvCell(dmyInText(s.label))},${csvCell(dmyInText(s.value))}`);
  if (lines.length > 0) lines.push("");

  lines.push(payload.columns.map((c) => csvCell(c.label)).join(","));

  for (const row of payload.rows) {
    lines.push(payload.columns.map((c) => csvCell(csvValue(row, c))).join(","));
  }

  if (payload.totals && Object.keys(payload.totals).length > 0) {
    lines.push(
      payload.columns
        .map((c, i) => (i === 0 ? csvCell("Total") : csvCell(payload.totals?.[c.key] ?? "")))
        .join(",")
    );
  }

  // BOM so Excel opens UTF-8 (₹, accented names) correctly on Windows.
  return "﻿" + lines.join("\r\n");
}

export async function toXlsx(payload: ExportPayload): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  // Excel sheet names cannot exceed 31 chars or contain : \ / ? * [ ]
  const sheetName = payload.title.replace(/[:\\/?*[\]]/g, " ").slice(0, 31) || "Report";
  const ws = wb.addWorksheet(sheetName);

  let cursor = 1;

  ws.getCell(cursor, 1).value = dmyInText(payload.title);
  ws.getCell(cursor, 1).font = { bold: true, size: 14 };
  cursor += 1;

  if (payload.filterNote) {
    ws.getCell(cursor, 1).value = dmyInText(payload.filterNote);
    ws.getCell(cursor, 1).font = { italic: true, size: 10, color: { argb: "FF666666" } };
    cursor += 1;
  }

  for (const s of payload.summary ?? []) {
    ws.getCell(cursor, 1).value = dmyInText(s.label);
    ws.getCell(cursor, 1).font = { bold: true, size: 10 };
    ws.getCell(cursor, 2).value = dmyInText(s.value);
    cursor += 1;
  }

  cursor += 1; // blank spacer row
  const headerRowIndex = cursor;

  payload.columns.forEach((col, i) => {
    const cell = ws.getCell(headerRowIndex, i + 1);
    cell.value = col.label;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF3B4A6B" } };
    cell.alignment = { vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFBBBBBB" } } };
  });
  cursor += 1;

  for (const row of payload.rows) {
    payload.columns.forEach((col, i) => {
      const cell = ws.getCell(cursor, i + 1);
      const value = cellValue(row, col);
      cell.value = value;
      if (col.type === "money") cell.numFmt = "#,##0.00";
      else if (col.type === "number") cell.numFmt = "#,##0.####";
      else if (value instanceof Date) cell.numFmt = showsTime(col, value) ? EXCEL_DATETIME_FORMAT : EXCEL_DATE_FORMAT;
      if (NUMERIC_TYPES.has(col.type ?? "")) cell.alignment = { horizontal: "right" };
      if (row._bold) cell.font = { bold: true };
    });
    cursor += 1;
  }

  if (payload.totals && Object.keys(payload.totals).length > 0) {
    payload.columns.forEach((col, i) => {
      const cell = ws.getCell(cursor, i + 1);
      if (i === 0) {
        cell.value = "Total";
      } else if (payload.totals?.[col.key] !== undefined) {
        const n = Number(payload.totals[col.key]);
        cell.value = Number.isFinite(n) ? n : payload.totals[col.key];
        if (col.type === "money") cell.numFmt = "#,##0.00";
        cell.alignment = { horizontal: "right" };
      }
      cell.font = { bold: true };
      cell.border = { top: { style: "thin", color: { argb: "FF333333" } } };
    });
    cursor += 1;
  }

  // Width from the widest of header/sample values, clamped to something sane.
  payload.columns.forEach((col, i) => {
    const sample = payload.rows.slice(0, 200).map((r) => {
      const v = cellValue(r, col);
      return v instanceof Date ? (showsTime(col, v) ? 16 : 10) : String(v ?? "").length;
    });
    const widest = Math.max(col.label.length, ...(sample.length ? sample : [0]));
    ws.getColumn(i + 1).width = Math.min(42, Math.max(10, widest + 2));
  });

  // Freeze the header and enable filtering, so large exports stay usable.
  ws.views = [{ state: "frozen", ySplit: headerRowIndex }];
  if (payload.rows.length > 0) {
    ws.autoFilter = {
      from: { row: headerRowIndex, column: 1 },
      to: { row: headerRowIndex + payload.rows.length, column: payload.columns.length },
    };
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Filename-safe slug, e.g. "Sales Register" → "sales-register". */
export function exportFilename(title: string, format: ExportFormat | "pdf"): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const stamp = new Date().toISOString().slice(0, 10);
  return `${slug || "export"}-${stamp}.${format}`;
}

export async function buildExportResponse(payload: ExportPayload, format: ExportFormat): Promise<Response> {
  const filename = exportFilename(payload.title, format);

  if (format === "csv") {
    return new Response(toCsv(payload), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  const buffer = await toXlsx(payload);
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
