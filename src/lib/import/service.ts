import ExcelJS from "exceljs";
import { dmy } from "@/lib/format/excelDate";
import mongoose, { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { getResource } from "@/lib/resources/registry";
import { TenantRepository } from "@/lib/repositories/TenantRepository";
import { getNextMasterCode } from "@/lib/services/masterNumberingService";
import { recordAudit } from "@/lib/services/auditService";
import { setPath, getPath } from "@/lib/resources/ui/paths";
import { getImportDefinition } from "./registry";
import type {
  ImportCommitResult,
  ImportDefinition,
  ImportPreviewResult,
  ImportPreviewRow,
  ImportRowError,
} from "./types";
import type { AuthContext } from "@/lib/auth/context";

/** Refuse absurd files up front rather than parsing them into memory. */
export const MAX_IMPORT_ROWS = 2000;

export interface ParsedSheet {
  headers: string[];
  /** Each row paired with its 1-based line number in the original file. */
  rows: { rowNumber: number; cells: Record<string, string> }[];
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

function splitCsvLine(line: string, delimiter = ","): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        // Doubled quote inside a quoted field is a literal quote.
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out.map((v) => v.trim());
}

function parseCsv(text: string): ParsedSheet {
  const clean = text.replace(/^﻿/, "");
  const lines = clean.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return { headers: [], rows: [] };

  // Excel in some regions saves CSV with ";" between columns. Only when the header has no comma at all.
  const delimiter = !lines[0].includes(",") && lines[0].includes(";") ? ";" : ",";
  const headers = splitCsvLine(lines[0], delimiter);
  const rows = lines
    .slice(1)
    .map((line, i) => {
      const cells = splitCsvLine(line, delimiter);
      const record: Record<string, string> = {};
      headers.forEach((h, idx) => {
        record[h] = cells[idx] ?? "";
      });
      // +2: row 1 is the header, and the data starts on row 2.
      return { rowNumber: i + 2, cells: record, blank: cells.every((c) => c === "") };
    })
    // A row of only commas (what Excel leaves under the data) is not a record.
    .filter((r) => !r.blank)
    .map(({ rowNumber, cells }) => ({ rowNumber, cells }));

  return { headers, rows };
}

/**
 * What a cell shows, as text. Excel hands back more than strings and numbers: a formula (its result,
 * which may itself be a date), rich text, a date, an error (#N/A), and a link, which is what an e-mail
 * address or web address typed into a cell becomes, with the shown text as plain or rich text.
 */
export function xlsxCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    // A time typed into an Excel cell (09:30) comes back as a date in 1899: keep the clock time.
    return value.getUTCFullYear() < 1901 ? value.toISOString().slice(11, 16) : value.toISOString().slice(0, 10);
  }
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if ("result" in v || "formula" in v || "sharedFormula" in v) return xlsxCellText(v.result);
    if (Array.isArray(v.richText)) return (v.richText as { text?: string }[]).map((r) => r.text ?? "").join("").trim();
    if ("hyperlink" in v || "text" in v) return xlsxCellText(v.text ?? String(v.hyperlink ?? "").replace(/^mailto:/i, ""));
    if ("error" in v) return String(v.error ?? "").trim();
    return "";
  }
  return String(value).trim();
}

async function parseXlsx(buffer: Buffer): Promise<ParsedSheet> {
  const wb = new ExcelJS.Workbook();
  // exceljs types expect the DOM Buffer shape; a Node Buffer is a Uint8Array
  // view over the same bytes, which load() accepts at runtime.
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);

  // Prefer a sheet named "Data" (what our template produces); else the first.
  const ws = wb.getWorksheet("Data") ?? wb.worksheets[0];
  if (!ws) return { headers: [], rows: [] };

  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col - 1] = String(cell.value ?? "").trim();
  });

  const rows: ParsedSheet["rows"] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;

    const record: Record<string, string> = {};
    let hasValue = false;

    headers.forEach((h, idx) => {
      if (!h) return;
      const text = xlsxCellText(row.getCell(idx + 1).value);
      record[h] = text;
      if (text !== "") hasValue = true;
    });

    if (hasValue) rows.push({ rowNumber, cells: record });
  });

  return { headers: headers.filter(Boolean), rows };
}

/** Every non-blank row of a file as its cells in column order (no header row assumed). */
export interface ParsedGrid {
  rows: { rowNumber: number; cells: string[] }[];
}

/**
 * A file as a plain grid, for layouts whose headers are not on row 1 (the vertical attendance sheet,
 * one block per employee). Same sheet choice as parseImportFile: "Data", else the first.
 */
export async function parseImportGrid(file: File): Promise<ParsedGrid> {
  const name = file.name.toLowerCase();
  const buffer = Buffer.from(await file.arrayBuffer());
  const rows: ParsedGrid["rows"] = [];
  if (name.endsWith(".csv")) {
    const lines = buffer.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
    const first = lines.find((l) => l.trim() !== "") ?? "";
    const delimiter = !first.includes(",") && first.includes(";") ? ";" : ",";
    lines.forEach((line, i) => {
      const cells = splitCsvLine(line, delimiter);
      if (cells.some((c) => c !== "")) rows.push({ rowNumber: i + 1, cells });
    });
    return { rows };
  }
  if (!name.endsWith(".xlsx")) throw AppError.badRequest("Upload a .xlsx or .csv file", "UNSUPPORTED_FILE");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Data") ?? wb.worksheets[0];
  if (!ws) return { rows };
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cells[col - 1] = xlsxCellText(cell.value);
    });
    const filled = Array.from(cells, (c) => c ?? "");
    if (filled.some((c) => c !== "")) rows.push({ rowNumber, cells: filled });
  });
  return { rows };
}

export async function parseImportFile(file: File): Promise<ParsedSheet> {
  const name = file.name.toLowerCase();
  const buffer = Buffer.from(await file.arrayBuffer());

  if (name.endsWith(".csv")) return parseCsv(buffer.toString("utf8"));
  if (name.endsWith(".xlsx")) return parseXlsx(buffer);

  throw AppError.badRequest("Upload a .xlsx or .csv file", "UNSUPPORTED_FILE");
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function coerce(value: string, type?: string): unknown {
  if (value === "") return undefined;
  if (type === "number") return Number(value);
  // Money stays a string all the way to the schema (decimal precision).
  if (type === "money") return value;
  if (type === "boolean") return ["true", "yes", "y", "1"].includes(value.toLowerCase());
  return value;
}

const YES = ["true", "yes", "y", "1"];
const NO = ["false", "no", "n", "0"];
const isYesNo = (v: string) => YES.includes(v.toLowerCase()) || NO.includes(v.toLowerCase());

/** "full time", "Full-Time" and "FULL_TIME" are the same choice. */
const squash = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, "");
const matchOption = (cell: string, options: string[]) => options.find((o) => squash(o) === squash(cell));

/**
 * A calendar day as yyyy-mm-dd. Takes yyyy-mm-dd (also with a time after it) and the Indian
 * day-first forms dd-mm-yyyy / dd/mm/yyyy / dd.mm.yyyy; undefined when it isn't a real date.
 */
export function parseDay(raw: string): string | undefined {
  const s = raw.trim();
  let y: number, m: number, d: number;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return date.toISOString().slice(0, 10);
}

/**
 * Validates every row and returns a preview. Nothing is written here — the
 * user sees exactly what will happen, with per-row/per-column errors, before
 * committing.
 */
export async function previewImport(
  resource: string,
  sheet: ParsedSheet,
  ctx: AuthContext
): Promise<ImportPreviewResult> {
  const def = getImportDefinition(resource);
  const resourceDef = getResource(resource === "customers" ? "customers" : resource);
  if (!def) throw AppError.notFound("This module does not support import");

  if (sheet.rows.length > MAX_IMPORT_ROWS) {
    throw AppError.badRequest(
      `The file has ${sheet.rows.length} rows, above the ${MAX_IMPORT_ROWS}-row limit. Split it into smaller files.`,
      "IMPORT_TOO_LARGE"
    );
  }

  const fileErrors: ImportRowError[] = [];
  const missingHeaders = def.fields
    .filter((f) => f.required && !sheet.headers.includes(f.header))
    .map((f) => f.header);

  if (missingHeaders.length > 0) {
    fileErrors.push({
      row: 1,
      message: `Missing required column(s): ${missingHeaders.join(", ")}. Download the sample template for the expected format.`,
    });
  }

  // Resolve every lookup (category name → id) in one pass per resource
  // rather than a query per row.
  const lookupMaps = new Map<string, Map<string, string>>();
  for (const field of def.fields) {
    if (!field.lookup || lookupMaps.has(field.lookup.resource)) continue;
    const lookupDef = getResource(field.lookup.resource);
    if (!lookupDef) continue;

    const repo = new TenantRepository(lookupDef.model);
    const docs = await repo.find(ctx.businessId, { deletedAt: null });
    const map = new Map<string, string>();
    const matchFields = Array.isArray(field.lookup.matchField) ? field.lookup.matchField : [field.lookup.matchField];
    for (const d of docs) {
      for (const f of matchFields) {
        const key = String(d[f] ?? "").trim().toLowerCase();
        if (key && !map.has(key)) map.set(key, d._id.toString());
      }
    }
    lookupMaps.set(field.lookup.resource, map);
  }

  // Existing records for duplicate detection.
  const dupKeys = def.duplicateKey ? [def.duplicateKey, ...(def.extraDuplicateKeys ?? [])] : [];
  const existing = new Set<string>();
  if (dupKeys.length > 0 && resourceDef) {
    const repo = new TenantRepository(resourceDef.model);
    const docs = await repo.find(ctx.businessId, { deletedAt: null });
    for (const d of docs) {
      for (const k of dupKeys) {
        const value = getPath(d.toObject ? d.toObject() : d, k.path);
        if (value) existing.add(`${k.path}:${String(value).trim().toLowerCase()}`);
      }
    }
  }

  const seenInFile = new Set<string>();
  const rows: ImportPreviewRow[] = [];

  for (const raw of sheet.rows) {
    const errors: ImportRowError[] = [];
    let payload: Record<string, unknown> = {};

    for (const field of def.fields) {
      const cell = (raw.cells[field.header] ?? "").trim();

      if (field.required && cell === "") {
        errors.push({ row: raw.rowNumber, column: field.header, message: `${field.header} is required` });
        continue;
      }
      if (cell === "") continue;

      if (field.lookup?.multiple) {
        const map = lookupMaps.get(field.lookup.resource);
        const names = cell.split(/[,;|]/).map((v) => v.trim()).filter(Boolean);
        const missing = names.filter((n) => !map?.has(n.toLowerCase()));
        if (missing.length > 0) {
          errors.push({
            row: raw.rowNumber,
            column: field.header,
            message: `${field.lookup.label} ${missing.map((m) => `"${m}"`).join(", ")} ${missing.length === 1 ? "does" : "do"} not exist — create ${missing.length === 1 ? "it" : "them"} first or correct the spelling`,
          });
          continue;
        }
        payload = setPath(payload, field.path, [...new Set(names.map((n) => map!.get(n.toLowerCase())!))]);
        continue;
      }

      if (field.lookup) {
        const map = lookupMaps.get(field.lookup.resource);
        const id = map?.get(cell.toLowerCase());
        if (!id) {
          errors.push({
            row: raw.rowNumber,
            column: field.header,
            message: `${field.lookup.label} "${cell}" does not exist — create it first or correct the spelling`,
          });
          continue;
        }
        payload = setPath(payload, field.path, id);
        continue;
      }

      if (field.type === "number" && Number.isNaN(Number(cell))) {
        errors.push({ row: raw.rowNumber, column: field.header, message: `"${cell}" is not a valid number` });
        continue;
      }
      if (field.type === "money" && !/^-?\d+(\.\d{1,4})?$/.test(cell)) {
        errors.push({ row: raw.rowNumber, column: field.header, message: `"${cell}" is not a valid amount` });
        continue;
      }

      if (field.type === "boolean" && !isYesNo(cell)) {
        errors.push({ row: raw.rowNumber, column: field.header, message: `"${cell}" is not Yes or No` });
        continue;
      }
      if (field.options && field.type !== "boolean") {
        const matched = matchOption(cell, field.options);
        if (!matched) {
          errors.push({ row: raw.rowNumber, column: field.header, message: `"${cell}" is not one of ${field.options.join(", ")}` });
          continue;
        }
        payload = setPath(payload, field.path, matched);
        continue;
      }
      if (field.type === "date") {
        const iso = parseDay(cell);
        if (!iso) {
          errors.push({ row: raw.rowNumber, column: field.header, message: `"${cell}" is not a valid date — use DD-MM-YYYY, e.g. 01-04-2026` });
          continue;
        }
        payload = setPath(payload, field.path, iso);
        continue;
      }

      payload = setPath(payload, field.path, coerce(cell, field.type));
    }

    // Run the real create schema so an import can never bypass the same
    // validation a manual entry goes through (GSTIN checksum, lengths, enums).
    if (errors.length === 0 && resourceDef) {
      const parsed = resourceDef.createSchema.safeParse(payload);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const path = issue.path.join(".");
          const field = def.fields.find((f) => f.path === path);
          errors.push({
            row: raw.rowNumber,
            column: field?.header ?? path,
            message: issue.message,
          });
        }
      } else {
        payload = parsed.data as Record<string, unknown>;
      }
    }

    // Resources that opt in: the checks the form runs before saving (salary split, punch card,
    // mandatory fields from settings), on a copy so the preview stays read-only.
    let summary: string | undefined;
    if (def.fullCheck && errors.length === 0 && resourceDef) {
      const candidate = structuredClone(payload);
      try {
        if (resourceDef.prepareWrite) await resourceDef.prepareWrite(ctx, candidate);
        if (resourceDef.validateCreate) await resourceDef.validateCreate(ctx, {}, candidate);
        if (def.summaryFields) {
          summary = def.summaryFields
            .map((s) => [s.label, getPath(candidate, s.path)] as const)
            .filter(([, v]) => v !== undefined && v !== null && v !== "")
            .map(([label, v]) => `${label} ${v}`)
            .join(" · ");
        }
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        const details = (err.errors ?? []) as { path?: (string | number)[]; message?: string }[];
        if (details.length > 0) {
          for (const issue of details) {
            const path = (issue.path ?? []).join(".");
            const field = def.fields.find((f) => f.path === path);
            errors.push({ row: raw.rowNumber, column: field?.header, message: issue.message ?? err.message });
          }
        } else {
          errors.push({ row: raw.rowNumber, message: err.message });
        }
      }
    }

    // Duplicates — against the database and within the file itself.
    let duplicate = false;
    for (const k of dupKeys) {
      const value = String(getPath(payload, k.path) ?? "").trim().toLowerCase();
      if (!value) continue;
      const id = `${k.path}:${value}`;
      if (existing.has(id)) duplicate = true;
      if (seenInFile.has(id)) {
        errors.push({
          row: raw.rowNumber,
          column: k.header,
          message: `"${value}" appears more than once in this file`,
        });
      }
      seenInFile.add(id);
    }

    rows.push({ row: raw.rowNumber, values: payload, errors, duplicate, ...(summary && errors.length === 0 ? { summary } : {}) });
  }

  const errorRows = rows.filter((r) => r.errors.length > 0).length;
  const duplicateRows = rows.filter((r) => r.duplicate && r.errors.length === 0).length;

  return {
    resource,
    title: def.title,
    totalRows: rows.length,
    validRows: rows.length - errorRows - duplicateRows,
    errorRows,
    duplicateRows,
    rows,
    errors: [...fileErrors, ...rows.flatMap((r) => r.errors)],
    detectedHeaders: sheet.headers,
    missingHeaders,
  };
}

/* ------------------------------------------------------------------ */
/* Commit                                                              */
/* ------------------------------------------------------------------ */

/**
 * Writes the previewed rows. The whole file is committed inside one MongoDB
 * transaction: if any row fails, nothing is written. A partially-imported
 * master file is far harder to clean up than a rejected one.
 */
export async function commitImport(
  resource: string,
  sheet: ParsedSheet,
  ctx: AuthContext,
  options: { skipDuplicates: boolean }
): Promise<ImportCommitResult> {
  const def = getImportDefinition(resource);
  const resourceDef = getResource(resource);
  if (!def || !resourceDef) throw AppError.notFound("This module does not support import");

  const preview = await previewImport(resource, sheet, ctx);

  if (preview.errorRows > 0 || preview.missingHeaders.length > 0) {
    throw AppError.badRequest(
      `Cannot import: ${preview.errorRows} row(s) still have errors. Fix them and upload again — nothing has been saved.`,
      "IMPORT_HAS_ERRORS"
    );
  }

  const toInsert = preview.rows.filter((r) => !(r.duplicate && options.skipDuplicates));
  const blockedDuplicates = preview.rows.filter((r) => r.duplicate && !options.skipDuplicates);

  if (blockedDuplicates.length > 0) {
    throw AppError.conflict(
      `${blockedDuplicates.length} row(s) already exist (rows ${blockedDuplicates
        .map((r) => r.row)
        .slice(0, 10)
        .join(", ")}). Choose "skip duplicates" or remove them — nothing has been saved.`,
      "IMPORT_DUPLICATES"
    );
  }

  if (toInsert.length === 0) {
    return { resource, imported: 0, skippedDuplicates: preview.rows.length };
  }

  if (resourceDef.beforeCreate) await resourceDef.beforeCreate(ctx.businessId, toInsert.length);

  const session = await mongoose.startSession();
  let imported = 0;

  try {
    await session.withTransaction(async () => {
      for (const row of toInsert) {
        if (resourceDef.prepareWrite) await resourceDef.prepareWrite(ctx, row.values);
        const payload = resourceDef.toDocument
          ? resourceDef.toDocument(row.values)
          : { ...row.values };

        if (resourceDef.autoCode && !payload[resourceDef.autoCode.field]) {
          payload[resourceDef.autoCode.field] = await getNextMasterCode({
            businessId: ctx.businessId,
            entityType: resourceDef.autoCode.entityType,
            prefix: resourceDef.autoCode.prefix,
          });
        }

        payload.businessId = ctx.businessId;
        payload.createdBy = ctx.userId;
        payload.updatedBy = ctx.userId;

        await resourceDef.model.create([payload], { session });
        imported += 1;
      }
    });
  } finally {
    await session.endSession();
  }

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "CREATE",
    module: `import.${resource}`,
    documentType: def.title,
    newValue: { imported, skippedDuplicates: preview.rows.length - toInsert.length },
  });

  return { resource, imported, skippedDuplicates: preview.rows.length - toInsert.length };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

/** Sample .xlsx template: an instructions sheet plus a Data sheet with the
 *  exact headers the importer expects and one example row. */
export async function buildImportTemplate(def: ImportDefinition, ctx?: AuthContext): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  // The workspace's own values for every lookup column (departments, grades, …), when the module asks for them.
  const lists = def.workspaceLists && ctx ? await workspaceLists(def, ctx) : new Map<string, string[]>();

  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `${def.title} — import template`;
  info.getCell("A1").font = { bold: true, size: 14 };
  info.getCell("A3").value =
    "Fill in the Data sheet. Keep the header row exactly as it is — columns are matched by header name.";
  info.getCell("A4").value =
    "The example row is for reference only; delete it before uploading. Required columns (red headers) must not be blank.";
  info.getColumn(1).width = 28;
  info.getColumn(2).width = 12;
  info.getColumn(3).width = 90;

  info.getRow(6).values = ["Column", "Required", "Notes"];
  info.getRow(6).font = { bold: true };

  def.fields.forEach((f, i) => {
    const row = info.getRow(7 + i);
    const choices = f.type === "boolean" ? "Yes or No" : f.options ? `One of: ${f.options.join(", ")}` : "";
    row.values = [f.header, f.required ? "Yes" : "No", [f.hint, choices].filter(Boolean).join(". ")];
  });

  const data = wb.addWorksheet("Data");
  data.columns = def.fields.map((f) => ({
    header: f.header,
    key: f.header,
    width: Math.min(32, Math.max(14, f.header.length + 4)),
  }));
  // Text and date columns stay text, so a phone, Aadhaar or account number keeps its leading zeros.
  def.fields.forEach((f, i) => {
    if (f.type === "text" || f.type === "date") data.getColumn(i + 1).numFmt = "@";
  });
  data.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  data.getRow(1).eachCell((cell, col) => {
    const required = def.fields[col - 1]?.required;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: required ? "FFB3261E" : "FF3B4A6B" } };
  });
  data.views = [{ state: "frozen", ySplit: 1 }];

  const example: Record<string, string> = {};
  for (const f of def.fields) {
    // A lookup example that exists in this workspace beats a made-up name the import would refuse.
    // (A lookup left blank in the definition stays blank in the sample.)
    example[f.header] = f.lookup && f.example && lists.has(f.header) ? (lists.get(f.header)?.[0] ?? "") : (f.example ?? "");
    // Dates in every template read DD-MM-YYYY.
    if (f.type === "date") example[f.header] = dmy(example[f.header]);
  }
  data.addRow(example);

  // Drop-downs: fixed choices, Yes/No, and (with lists) the workspace's own values.
  if (lists.size > 0) {
    const sheet = wb.addWorksheet("Lists");
    let col = 1;
    const refs = new Map<string, string>();
    for (const f of def.fields) {
      const values = lists.get(f.header);
      if (!f.lookup || !values) continue;
      sheet.getColumn(col).width = 28;
      sheet.getCell(1, col).value = f.header;
      sheet.getCell(1, col).font = { bold: true };
      values.forEach((v, i) => (sheet.getCell(2 + i, col).value = v));
      if (values.length > 0) refs.set(f.header, `Lists!$${sheet.getColumn(col).letter}$2:$${sheet.getColumn(col).letter}$${values.length + 1}`);
      col += 1;
    }
    def.fields.forEach((f, i) => {
      const ref = refs.get(f.header);
      if (ref) applyList(data, i + 1, [ref]);
    });
  }
  def.fields.forEach((f, i) => {
    if (f.type === "boolean") applyList(data, i + 1, ['"Yes,No"']);
    else if (f.options) applyList(data, i + 1, [`"${f.options.join(",")}"`]);
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Drop-down on a Data column for the rows a file may use. Blank stays allowed. */
function applyList(sheet: ExcelJS.Worksheet, col: number, formulae: string[]) {
  for (let r = 2; r <= 1001; r++) {
    sheet.getCell(r, col).dataValidation = { type: "list", allowBlank: true, showErrorMessage: false, formulae };
  }
}

/** The live values each lookup column accepts, keyed by column header. */
async function workspaceLists(def: ImportDefinition, ctx: AuthContext): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const f of def.fields) {
    if (!f.lookup) continue;
    const lookupDef = getResource(f.lookup.resource);
    if (!lookupDef) continue;
    const matchFields = Array.isArray(f.lookup.matchField) ? f.lookup.matchField : [f.lookup.matchField];
    const field = f.lookup.listField ?? matchFields[matchFields.length - 1];
    const docs = await new TenantRepository(lookupDef.model).find(ctx.businessId, { deletedAt: null });
    const values = docs.map((d) => String(d[field] ?? "").trim()).filter(Boolean);
    out.set(f.header, [...new Set(values)].sort((a, b) => a.localeCompare(b)).slice(0, 1000));
  }
  return out;
}

/** The same columns as a CSV file: header row and one example row. UTF-8 with a BOM so Excel reads it right. */
export function buildCsvTemplate(def: ImportDefinition, examples?: Map<string, string>): Buffer {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = def.fields.map((f) => cell(f.header)).join(",");
  const sample = def.fields
    .map((f) => {
      const v = examples?.get(f.header) ?? f.example ?? "";
      return cell(f.type === "date" ? dmy(v) : v);
    })
    .join(",");
  return Buffer.from(`﻿${header}\r\n${sample}\r\n`, "utf8");
}

/** Sample-row values for the CSV: the workspace's first real value for each lookup column. */
export async function csvExamples(def: ImportDefinition, ctx: AuthContext): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!def.workspaceLists) return out;
  const lists = await workspaceLists(def, ctx);
  for (const f of def.fields) {
    if (f.lookup && f.example && lists.has(f.header)) out.set(f.header, lists.get(f.header)?.[0] ?? "");
  }
  return out;
}

export { Types };
