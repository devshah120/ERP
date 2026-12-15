import ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { dmy, isWholeDay } from "@/lib/format/excelDate";
import mongoose, { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { getResource } from "@/lib/resources/registry";
import { TenantRepository } from "@/lib/repositories/TenantRepository";
import { getNextMasterCode } from "@/lib/services/masterNumberingService";
import { recordAudit } from "@/lib/services/auditService";
import { setPath, getPath } from "@/lib/resources/ui/paths";
import { serializeDoc } from "@/lib/resources/serialize";
import { onlySentFields } from "@/lib/validation/partial";
import { copyEdit } from "@/lib/recover/store";
import { importDefinitionFor } from "./definitions";
import { RECORD_ID_HEADER } from "./types";
import type {
  ImportCommitResult,
  ImportDefinition,
  ImportFieldDef,
  ImportPreviewResult,
  ImportPreviewRow,
  ImportRowError,
} from "./types";
import { requirePermission, type AuthContext } from "@/lib/auth/context";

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

/** The existing record a row is for (none: a new record), the keys it was found by, or why it can't be told. */
interface Match {
  id?: string;
  keyPaths: Set<string>;
  error?: ImportRowError;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Types.ObjectId) && !(v instanceof Types.Decimal128);

/** A value as typed or as stored, reduced to text that compares: ids, amounts, days, lists in any order. */
function comparable(field: ImportFieldDef, v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map((x) => comparable(field, x)).sort().join(",");
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "boolean") return v ? "true" : "false";
  const s = String(v).trim();
  if ((field.type === "money" || field.type === "number") && s !== "") {
    try {
      return new Decimal(s).toString();
    } catch {
      return s;
    }
  }
  return field.type === "date" || /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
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
  const def = importDefinitionFor(resource);
  const resourceDef = getResource(resource);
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
  // rather than a query per row; the names by id show what an update changes.
  const lookupMaps = new Map<string, Map<string, string>>();
  const lookupNames = new Map<string, Map<string, string>>();
  for (const field of def.fields) {
    if (!field.lookup || lookupMaps.has(field.lookup.resource)) continue;
    const lookupDef = getResource(field.lookup.resource);
    if (!lookupDef) continue;

    const repo = new TenantRepository(lookupDef.model);
    const docs = await repo.find(ctx.businessId, { deletedAt: null, ...lookupDef.baseFilter });
    const map = new Map<string, string>();
    const names = new Map<string, string>();
    const matchFields = Array.isArray(field.lookup.matchField) ? field.lookup.matchField : [field.lookup.matchField];
    const nameField = field.lookup.listField ?? matchFields[matchFields.length - 1];
    for (const d of docs) {
      for (const f of matchFields) {
        const key = String(d[f] ?? "").trim().toLowerCase();
        if (key && !map.has(key)) map.set(key, d._id.toString());
      }
      names.set(d._id.toString(), String(d[nameField] ?? "").trim());
    }
    lookupMaps.set(field.lookup.resource, map);
    lookupNames.set(field.lookup.resource, names);
  }

  // Existing records: a row with the same key (or, on an Update sheet, its Record ID) updates that record (or is skipped).
  const dupKeys = def.duplicateKey ? [def.duplicateKey, ...(def.extraDuplicateKeys ?? [])] : [];
  const byRecordId = sheet.headers.includes(RECORD_ID_HEADER);
  const existingIds = new Map<string, string>();
  const existingDocs = new Map<string, Record<string, unknown>>();
  if ((dupKeys.length > 0 || byRecordId) && resourceDef) {
    const repo = new TenantRepository(resourceDef.model);
    const docs = await repo.find(ctx.businessId, { deletedAt: null, ...resourceDef.baseFilter });
    for (const d of docs) {
      const plain = (d.toObject ? d.toObject() : d) as Record<string, unknown>;
      existingDocs.set(String(plain._id), plain);
      for (const k of dupKeys) {
        const value = getPath(plain, k.path);
        const key = `${k.path}:${String(value ?? "").trim().toLowerCase()}`;
        if (value && !existingIds.has(key)) existingIds.set(key, String(plain._id));
      }
    }
  }

  /** The record a row's keys point at; refused when its keys point at two different records. */
  const matchExisting = (values: Record<string, unknown>, rowNumber: number): Match => {
    const hits = new Map<string, { path: string; header: string; value: string }[]>();
    for (const k of dupKeys) {
      const value = String(getPath(values, k.path) ?? "").trim();
      const id = value ? existingIds.get(`${k.path}:${value.toLowerCase()}`) : undefined;
      if (id) hits.set(id, [...(hits.get(id) ?? []), { ...k, value }]);
    }
    if (hits.size > 1) {
      const which = [...hits.values()].map((ks) => ks.map((k) => `${k.header} "${k.value}"`).join(" and ")).join(" belongs to one record, ");
      return { keyPaths: new Set(), error: { row: rowNumber, message: `${which} to another. Correct the row so it points at one record.` } };
    }
    const [id, keys] = [...hits.entries()][0] ?? [];
    return { id, keyPaths: new Set((keys ?? []).map((k) => k.path)) };
  };

  /** An Update sheet row: the record its Record ID names, refused when that is gone or a key it gives (name, code…) belongs to another record. */
  const matchRecordId = (recordId: string, values: Record<string, unknown>, rowNumber: number): Match => {
    if (!existingDocs.has(recordId)) {
      return { keyPaths: new Set(), error: { row: rowNumber, column: RECORD_ID_HEADER, message: `No saved record has Record ID "${recordId}" (it was deleted, or the sheet is from another workspace). Clear the cell to add the row as a new record.` } };
    }
    for (const k of dupKeys) {
      const value = String(getPath(values, k.path) ?? "").trim();
      const owner = value ? existingIds.get(`${k.path}:${value.toLowerCase()}`) : undefined;
      if (owner && owner !== recordId) {
        return { keyPaths: new Set(), error: { row: rowNumber, column: k.header, message: `${k.header} "${value}" already belongs to another record. Each record keeps its own.` } };
      }
    }
    return { id: recordId, keyPaths: new Set() };
  };

  /** How a value reads in the preview: names for lookups, Yes / No, DD-MM-YYYY. */
  const show = (field: ImportFieldDef, v: unknown): string => {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) return "—";
    if (field.lookup) {
      const names = lookupNames.get(field.lookup.resource);
      const ids = Array.isArray(v) ? v : [v];
      return ids.map((id) => names?.get(String(id)) || "(removed)").join(", ");
    }
    if (typeof v === "boolean") return v ? "Yes" : "No";
    if (field.type === "date") return dmy(comparable(field, v));
    return comparable(field, v);
  };

  /**
   * A row for a record that exists: only its filled cells are sent, as an edit
   * on the form would send them (a blank cell keeps the stored value), and the
   * keys it was found by stay as they are.
   */
  const asUpdate = async (rowNumber: number, id: string, keyPaths: Set<string>, values: Record<string, unknown>, sentPaths: string[]) => {
    const errors: ImportRowError[] = [];
    const before = existingDocs.get(id)!;
    const plainBefore = serializeDoc(before) as Record<string, unknown>;
    const fields = sentPaths.filter((p) => !keyPaths.has(p)).map((p) => def.fields.find((f) => f.path === p)!).filter(Boolean);
    let body: Record<string, unknown> = {};
    for (const f of fields) body = setPath(body, f.path, getPath(values, f.path));
    // An address given in part keeps the rest of the stored address.
    for (const [k, v] of Object.entries(body)) {
      if (isPlainObject(v) && isPlainObject(plainBefore[k])) body[k] = { ...(plainBefore[k] as object), ...(v as object) };
    }

    let input: Record<string, unknown> = {};
    if (resourceDef && Object.keys(body).length > 0) {
      const parsed = resourceDef.updateSchema.safeParse(body);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const path = issue.path.join(".");
          errors.push({ row: rowNumber, column: def.fields.find((f) => f.path === path)?.header ?? path, message: issue.message });
        }
      } else {
        input = onlySentFields(parsed.data as Record<string, unknown>, body);
      }
    }

    const changes = errors.length > 0 ? [] : fields
      .filter((f) => comparable(f, getPath(before, f.path)) !== comparable(f, getPath(input, f.path)))
      .map((f) => ({ column: f.header, from: show(f, getPath(before, f.path)), to: show(f, getPath(input, f.path)) }));

    // The checks an edit on the form runs (salary split, punch card…), on a copy.
    if (def.fullCheck && resourceDef && errors.length === 0 && changes.length > 0) {
      const candidate = structuredClone(input);
      try {
        if (resourceDef.prepareWrite) await resourceDef.prepareWrite(ctx, candidate, before);
        if (resourceDef.validateUpdate) await resourceDef.validateUpdate(ctx, {}, before, candidate);
      } catch (err) {
        errors.push(...checkErrors(err, rowNumber));
      }
    }
    return { values: input, errors, changes };
  };

  /** A failed pre-save check as row errors, each under its column where it names one. */
  const checkErrors = (err: unknown, rowNumber: number): ImportRowError[] => {
    if (!(err instanceof AppError)) throw err;
    const details = (err.errors ?? []) as { path?: (string | number)[]; message?: string }[];
    if (details.length === 0) return [{ row: rowNumber, message: err.message }];
    return details.map((issue) => {
      const path = (issue.path ?? []).join(".");
      return { row: rowNumber, column: def.fields.find((f) => f.path === path)?.header, message: issue.message ?? err.message };
    });
  };

  const seenInFile = new Set<string>();
  const seenRecordIds = new Set<string>();
  const rows: ImportPreviewRow[] = [];

  for (const raw of sheet.rows) {
    const recordId = byRecordId ? (raw.cells[RECORD_ID_HEADER] ?? "").trim() : "";
    const errors: ImportRowError[] = [];
    // Left out until the row turns out to be new: a row for an existing record needs only what changes.
    const missing: ImportRowError[] = [];
    const sentPaths: string[] = [];
    let payload: Record<string, unknown> = {};

    for (const field of def.fields) {
      const cell = (raw.cells[field.header] ?? "").trim();

      if (field.required && cell === "") {
        missing.push({ row: raw.rowNumber, column: field.header, message: `${field.header} is required` });
        continue;
      }
      if (cell === "") continue;
      sentPaths.push(field.path);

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

    // A row whose key (code, name, mobile…) is already in use is for that record; on an Update sheet,
    // the record its Record ID names (whose name or code may then change, unless another record has it).
    let match: Match = errors.length === 0 ? matchExisting(payload, raw.rowNumber) : { keyPaths: new Set() };
    if (recordId && errors.length === 0) match = matchRecordId(recordId, payload, raw.rowNumber);
    let row: ImportPreviewRow | null = null;
    if (!match.id && !match.error && def.updateOnly) {
      errors.push({ row: raw.rowNumber, column: RECORD_ID_HEADER, message: `New ${def.title.toLowerCase()} are added on the form: this sheet only updates saved records. Download the Update sheet and keep each row's Record ID.` });
    }
    if (match.error) {
      errors.push(match.error);
    } else if (!match.id && errors.length === 0 && missing.length > 0) {
      errors.push(...missing);
    } else if (!match.id && errors.length === 0 && resourceDef) {
      // Run the real create schema so an import can never bypass the same
      // validation a manual entry goes through (GSTIN checksum, lengths, enums).
      const parsed = resourceDef.createSchema.safeParse(payload);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const path = issue.path.join(".");
          errors.push({ row: raw.rowNumber, column: def.fields.find((f) => f.path === path)?.header ?? path, message: issue.message });
        }
      } else {
        // The schema may tidy a key (upper-case code, trimmed name) into one that exists.
        const again = matchExisting(parsed.data as Record<string, unknown>, raw.rowNumber);
        if (again.error) errors.push(again.error);
        else if (again.id) match = again;
        else payload = parsed.data as Record<string, unknown>;
      }
    }

    if (match.id && !match.error && errors.length === 0) {
      const upd = await asUpdate(raw.rowNumber, match.id, match.keyPaths, payload, sentPaths);
      row = { row: raw.rowNumber, values: upd.values, errors: upd.errors, duplicate: true, existingId: match.id, changes: upd.changes };
    } else if (def.fullCheck && errors.length === 0 && resourceDef) {
      // Resources that opt in: the checks the form runs before saving (salary split, punch card,
      // mandatory fields from settings), on a copy so the preview stays read-only.
      let summary: string | undefined;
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
        errors.push(...checkErrors(err, raw.rowNumber));
      }
      row = { row: raw.rowNumber, values: payload, errors, ...(summary && errors.length === 0 ? { summary } : {}) };
    }
    row ??= { row: raw.rowNumber, values: payload, errors };

    // The same key (or record) twice in the file: which row should win is anyone's guess.
    if (recordId) {
      if (seenRecordIds.has(recordId)) row.errors.push({ row: raw.rowNumber, column: RECORD_ID_HEADER, message: "This record appears more than once in this file" });
      seenRecordIds.add(recordId);
    }
    for (const k of dupKeys) {
      const value = String(getPath(payload, k.path) ?? "").trim().toLowerCase();
      if (!value) continue;
      const id = `${k.path}:${value}`;
      if (seenInFile.has(id)) {
        row.errors.push({ row: raw.rowNumber, column: k.header, message: `"${value}" appears more than once in this file` });
      }
      seenInFile.add(id);
    }

    rows.push(row);
  }

  const ok = (r: ImportPreviewRow) => r.errors.length === 0;
  const errorRows = rows.filter((r) => !ok(r)).length;
  const duplicateRows = rows.filter((r) => r.duplicate && ok(r)).length;
  const updateRows = rows.filter((r) => r.duplicate && ok(r) && (r.changes?.length ?? 0) > 0).length;

  return {
    resource,
    title: def.title,
    totalRows: rows.length,
    validRows: rows.length - errorRows - duplicateRows,
    errorRows,
    duplicateRows,
    updateRows,
    unchangedRows: duplicateRows - updateRows,
    rows,
    errors: [...fileErrors, ...rows.flatMap((r) => r.errors)],
    detectedHeaders: sheet.headers,
    missingHeaders,
  };
}

/* ------------------------------------------------------------------ */
/* Commit                                                              */
/* ------------------------------------------------------------------ */

/** What to do with rows for records that already exist: update them with the file's values, or leave them. */
export type ExistingRows = "update" | "skip";

/** The form value / held payload as a mode: anything but "update" leaves existing records alone. */
export function existingRowsMode(v: unknown): ExistingRows {
  return v === "update" ? "update" : "skip";
}

/** The fields a file changes on existing records, with a value each (for choosing the approval document). */
export function importChangedFields(preview: ImportPreviewResult): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of preview.rows) {
    if (!r.duplicate || r.errors.length > 0) continue;
    for (const [k, v] of Object.entries(r.values)) out[k] = v;
  }
  return out;
}

/**
 * Writes the previewed rows: new records are added, and with `existing:
 * "update"` the records a row points at take the row's filled-in values. The
 * whole file is committed inside one MongoDB transaction: if any row fails,
 * nothing is written. A partially-imported master file is far harder to clean
 * up than a rejected one.
 */
export async function commitImport(
  resource: string,
  sheet: ParsedSheet,
  ctx: AuthContext,
  options: { existing: ExistingRows }
): Promise<ImportCommitResult> {
  const def = importDefinitionFor(resource);
  const resourceDef = getResource(resource);
  if (!def || !resourceDef) throw AppError.notFound("This module does not support import");

  const preview = await previewImport(resource, sheet, ctx);

  if (preview.errorRows > 0 || preview.missingHeaders.length > 0) {
    throw AppError.badRequest(
      `Cannot import: ${preview.errorRows} row(s) still have errors. Fix them and upload again — nothing has been saved.`,
      "IMPORT_HAS_ERRORS"
    );
  }

  const toInsert = preview.rows.filter((r) => !r.duplicate);
  const toUpdate = options.existing === "update" ? preview.rows.filter((r) => r.duplicate && r.existingId && (r.changes?.length ?? 0) > 0) : [];
  const skipped = preview.rows.length - toInsert.length - toUpdate.length;

  if (toInsert.length === 0 && toUpdate.length === 0) {
    return { resource, imported: 0, updated: 0, skippedDuplicates: skipped };
  }
  if (toUpdate.length > 0) requirePermission(ctx, resourceDef.permissions.edit);
  if (toInsert.length > 0) requirePermission(ctx, resourceDef.permissions.create);

  if (toInsert.length > 0 && resourceDef.beforeCreate) await resourceDef.beforeCreate(ctx.businessId, toInsert.length);

  const session = await mongoose.startSession();
  let imported = 0;
  // Employees keep their edits in employment history instead of Recover (see updateResourceRecord).
  const recoverable = resourceDef.key !== "hr-employees";
  const updated: { before: Record<string, unknown>; doc: Record<string, unknown>; rawBefore: unknown; update: Record<string, unknown> }[] = [];
  const created: Record<string, unknown>[] = [];

  try {
    await session.withTransaction(async () => {
      // A retried transaction starts over.
      updated.length = 0;
      created.length = 0;
      imported = 0;
      for (const row of toUpdate) {
        const id = new Types.ObjectId(row.existingId);
        const before = await resourceDef.model.findOne({ _id: id, businessId: ctx.businessId, deletedAt: null, ...resourceDef.baseFilter }).session(session);
        if (!before) throw AppError.conflict(`Row ${row.row}: the record it updates was deleted meanwhile. Upload the file again — nothing has been saved.`, "IMPORT_STALE");
        const rawBefore = recoverable ? await resourceDef.model.collection.findOne({ _id: id, businessId: ctx.businessId }, { session }) : null;
        const input = structuredClone(row.values);
        if (resourceDef.prepareWrite) await resourceDef.prepareWrite(ctx, input, before);
        const update = { ...(resourceDef.toDocument ? resourceDef.toDocument(input) : input), ...resourceDef.baseFilter, updatedBy: ctx.userId } as Record<string, unknown>;
        const doc = await resourceDef.model.findOneAndUpdate({ _id: id, businessId: ctx.businessId }, update, { returnDocument: "after", session });
        updated.push({ before, doc, rawBefore, update });
      }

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

        Object.assign(payload, resourceDef.baseFilter);
        payload.businessId = ctx.businessId;
        payload.createdBy = ctx.userId;
        payload.updatedBy = ctx.userId;

        const [doc] = await resourceDef.model.create([payload], { session });
        created.push(doc);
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
    newValue: { imported, updated: updated.length, skippedDuplicates: skipped },
  });

  // Modules imported through their form's columns keep their side records in step as the form does
  // (e.g. one default holiday calendar). The hand-written imports keep their own rules for new rows.
  if (def.derived && resourceDef.afterWrite) {
    for (const doc of created) await resourceDef.afterWrite(ctx, "CREATE", doc, undefined, {});
  }

  // Each update as an edit on the form leaves it: audit, the resource's own follow-up (employee history…) and Recover.
  for (const u of updated) {
    await recordAudit({
      businessId: ctx.businessId,
      userId: ctx.userId,
      action: "UPDATE",
      module: `masters.${resourceDef.key}`,
      documentType: resourceDef.label,
      documentId: u.doc._id as Types.ObjectId,
      oldValue: serializeDoc(u.before),
      newValue: u.update,
      reason: "Excel import",
    });
    if (resourceDef.afterWrite) await resourceDef.afterWrite(ctx, "UPDATE", u.doc, u.before, {});
    if (recoverable) await copyEdit(ctx, { resource: resourceDef.key, label: resourceDef.label, model: resourceDef.model, id: u.doc._id as Types.ObjectId, before: u.rawBefore as Parameters<typeof copyEdit>[1]["before"] });
  }

  return { resource, imported, updated: updated.length, skippedDuplicates: skipped };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

/** The saved records as rows of an Update sheet: Record ID first, then the import columns as text. */
export interface UpdateSheetRows {
  ids: string[];
  rows: Record<string, string>[];
}

/** Sample .xlsx template: an instructions sheet plus a Data sheet with the
 *  exact headers the importer expects and one example row. With `update`, the
 *  Update sheet instead: a Record ID column and a row per saved record. */
export async function buildImportTemplate(def: ImportDefinition, ctx?: AuthContext, update?: UpdateSheetRows): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  // The workspace's own values for every lookup column (departments, grades, …), when the module asks for them.
  const lists = def.workspaceLists && ctx ? await workspaceLists(def, ctx) : new Map<string, string[]>();

  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `${def.title} — ${update ? "update sheet" : "import template"}`;
  info.getCell("A1").font = { bold: true, size: 14 };
  const notes = update
    ? [
        `Every saved record is a row (${update.rows.length}). Change the cells you want, then upload the file with Import. Keep the header row exactly as it is.`,
        `The ${RECORD_ID_HEADER} column (grey) says which record a row is for: never change it. A row's name or code may be changed; a blank cell keeps what is saved.`,
        "Delete the rows you are not changing if you like; rows that read as saved are left as they are. The preview shows every change before anything is saved.",
        def.updateOnly
          ? `New ${def.title.toLowerCase()} are added on the form; this sheet only updates saved ones.`
          : `To add a record, fill a row with ${RECORD_ID_HEADER} left blank.`,
        update.rows.length > MAX_IMPORT_ROWS ? `One upload takes at most ${MAX_IMPORT_ROWS} rows: split the sheet into smaller files.` : "",
      ]
    : [
        "Fill in the Data sheet. Keep the header row exactly as it is — columns are matched by header name.",
        "The example row is for reference only; delete it before uploading. Required columns (red headers) must not be blank.",
        def.duplicateKey
          ? `A row whose ${[def.duplicateKey, ...(def.extraDuplicateKeys ?? [])].map((k) => k.header).join(" or ")} already exists updates that record: only its filled-in cells change, and required columns may be left blank.`
          : "To change saved records, download the Update sheet instead: it lists them with their Record ID.",
      ];
  notes.filter(Boolean).forEach((text, i) => (info.getCell(`A${3 + i}`).value = text));
  info.getColumn(1).width = 28;
  info.getColumn(2).width = 12;
  info.getColumn(3).width = 90;

  const head = 4 + notes.filter(Boolean).length;
  info.getRow(head).values = ["Column", "Required", "Notes"];
  info.getRow(head).font = { bold: true };
  const described = [
    ...(update ? [{ header: RECORD_ID_HEADER, required: false, text: "Which saved record the row is for. Do not change; blank = a new record" }] : []),
    ...def.fields.map((f) => {
      const choices = f.type === "boolean" ? "Yes or No" : f.options ? `One of: ${f.options.join(", ")}` : "";
      return { header: f.header, required: Boolean(f.required), text: [f.hint, choices].filter(Boolean).join(". ") };
    }),
  ];
  described.forEach((d, i) => (info.getRow(head + 1 + i).values = [d.header, d.required ? (update ? "For new rows" : "Yes") : "No", d.text]));

  // The Record ID takes column A on an Update sheet; the import columns follow it.
  const offset = update ? 1 : 0;
  const data = wb.addWorksheet("Data");
  data.columns = [
    ...(update ? [{ header: RECORD_ID_HEADER, key: RECORD_ID_HEADER, width: 27 }] : []),
    ...def.fields.map((f) => ({
      header: f.header,
      key: f.header,
      width: Math.min(32, Math.max(14, f.header.length + 4)),
    })),
  ];
  // Text and date columns stay text, so a phone, Aadhaar or account number keeps its leading zeros.
  if (update) data.getColumn(1).numFmt = "@";
  def.fields.forEach((f, i) => {
    if (f.type === "text" || f.type === "date") data.getColumn(offset + i + 1).numFmt = "@";
  });
  data.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  data.getRow(1).eachCell((cell, col) => {
    const required = def.fields[col - 1 - offset]?.required;
    const fill = update && col === 1 ? "FF8A94A6" : required ? "FFB3261E" : "FF3B4A6B";
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
  });
  data.views = [{ state: "frozen", ySplit: 1, ...(update ? { xSplit: 2 } : {}) }];

  if (update) {
    update.rows.forEach((r, i) => {
      const row = data.addRow({ ...r, [RECORD_ID_HEADER]: update.ids[i] });
      row.getCell(1).font = { color: { argb: "FF5F6B7A" } };
    });
  } else {
    const example: Record<string, string> = {};
    for (const f of def.fields) {
      // A lookup example that exists in this workspace beats a made-up name the import would refuse.
      // (A lookup left blank in the definition stays blank in the sample.)
      example[f.header] = f.lookup && f.example && lists.has(f.header) ? (lists.get(f.header)?.[0] ?? "") : (f.example ?? "");
      // Dates in every template read DD-MM-YYYY.
      if (f.type === "date") example[f.header] = dmy(example[f.header]);
    }
    data.addRow(example);
  }

  // Drop-downs: fixed choices, Yes/No, and (with lists) the workspace's own values, on the rows a file may use.
  const lastRow = Math.max(1001, (update?.rows.length ?? 0) + 201);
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
      // A cell listing several (comma-separated) can't be a one-value drop-down.
      const ref = refs.get(f.header);
      if (ref && !f.lookup?.multiple) applyList(data, offset + i + 1, [ref], lastRow);
    });
  }
  def.fields.forEach((f, i) => {
    if (f.type === "boolean") applyList(data, offset + i + 1, ['"Yes,No"'], lastRow);
    // Excel refuses a typed list longer than 255 characters; the preview still checks the value.
    else if (f.options && f.options.join(",").length <= 250) applyList(data, offset + i + 1, [`"${f.options.join(",")}"`], lastRow);
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Drop-down on a Data column for the rows a file may use. Blank stays allowed. */
function applyList(sheet: ExcelJS.Worksheet, col: number, formulae: string[], lastRow = 1001) {
  for (let r = 2; r <= lastRow; r++) {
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

/** The same columns as a CSV file: header row and one example row (or, with `update`, the Update sheet's rows). UTF-8 with a BOM so Excel reads it right. */
export function buildCsvTemplate(def: ImportDefinition, examples?: Map<string, string>, update?: UpdateSheetRows): Buffer {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = [...(update ? [RECORD_ID_HEADER] : []), ...def.fields.map((f) => f.header)].map(cell).join(",");
  if (update) {
    const lines = update.rows.map((r, i) => [update.ids[i], ...def.fields.map((f) => r[f.header] ?? "")].map(cell).join(","));
    return Buffer.from(`\uFEFF${[header, ...lines].join("\r\n")}\r\n`, "utf8");
  }
  const sample = def.fields
    .map((f) => {
      const v = examples?.get(f.header) ?? f.example ?? "";
      return cell(f.type === "date" ? dmy(v) : v);
    })
    .join(",");
  return Buffer.from(`\uFEFF${header}\r\n${sample}\r\n`, "utf8");
}

/**
 * Every saved record of the module as Update sheet rows, each cell written the way the import reads
 * it back: names (or, where two records share a name, the code) for lookups, Yes / No, DD-MM-YYYY,
 * amounts as digits. Uploading the sheet unchanged changes nothing.
 */
export async function updateSheetRows(def: ImportDefinition, ctx: AuthContext): Promise<UpdateSheetRows> {
  const resourceDef = getResource(def.resource);
  if (!resourceDef) throw AppError.notFound("This module does not support import");

  // What each lookup column writes for a linked record's id.
  const labels = new Map<string, Map<string, string>>();
  for (const f of def.fields) {
    if (!f.lookup || labels.has(f.lookup.resource)) continue;
    const lookupDef = getResource(f.lookup.resource);
    if (!lookupDef) continue;
    const matchFields = Array.isArray(f.lookup.matchField) ? f.lookup.matchField : [f.lookup.matchField];
    const nameField = f.lookup.listField ?? matchFields[matchFields.length - 1];
    const docs = await lookupDef.model.find({ businessId: ctx.businessId, deletedAt: null, ...lookupDef.baseFilter }).lean<Record<string, unknown>[]>();
    const text = (d: Record<string, unknown>, field: string) => String(d[field] ?? "").trim();
    // The import finds a record by the first one with that value: a shared name names the first only.
    const firstWith = new Map<string, string>();
    for (const d of docs) {
      for (const m of matchFields) {
        const key = text(d, m).toLowerCase();
        if (key && !firstWith.has(key)) firstWith.set(key, String(d._id));
      }
    }
    const map = new Map<string, string>();
    for (const d of docs) {
      const id = String(d._id);
      const pick = [nameField, ...matchFields].find((m) => text(d, m) !== "" && firstWith.get(text(d, m).toLowerCase()) === id);
      map.set(id, pick ? text(d, pick) : text(d, nameField));
    }
    labels.set(f.lookup.resource, map);
  }

  const [field, dir] = [resourceDef.defaultSort, resourceDef.defaultSortDir === "desc" ? -1 : 1] as const;
  const docs = await resourceDef.model
    .find({ businessId: ctx.businessId, deletedAt: null, ...resourceDef.baseFilter })
    .sort({ [field]: dir, _id: 1 })
    .lean<Record<string, unknown>[]>();

  const cellFor = (f: ImportFieldDef, v: unknown): string => {
    if (v === null || v === undefined || v === "") return "";
    if (f.lookup) {
      const map = labels.get(f.lookup.resource);
      const ids = Array.isArray(v) ? v : [v];
      return ids.map((id) => map?.get(String(id)) ?? "").filter(Boolean).join(", ");
    }
    if (Array.isArray(v)) return v.map((x) => cellFor(f, x)).filter(Boolean).join(", ");
    if (f.type === "boolean" || typeof v === "boolean") return v === true || v === "true" ? "Yes" : "No";
    if (v instanceof Date) return f.type === "date" || isWholeDay(v) ? dmy(v.toISOString().slice(0, 10)) : v.toISOString();
    if (v instanceof Types.Decimal128) return new Decimal(v.toString()).toString();
    if (f.type === "date") return dmy(String(v).slice(0, 10));
    if (typeof v === "object") return "";
    return String(v);
  };

  const ids: string[] = [];
  const rows: Record<string, string>[] = [];
  for (const d of docs) {
    ids.push(String(d._id));
    const row: Record<string, string> = {};
    for (const f of def.fields) row[f.header] = cellFor(f, getPath(d, f.path));
    rows.push(row);
  }
  return { ids, rows };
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
