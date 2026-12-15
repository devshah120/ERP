import { Types } from "mongoose";
import ExcelJS from "exceljs";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { Employee, LeaveAllocation, LeaveType } from "@/models/hr";
import { recordAudit } from "@/lib/services/auditService";
import { holdForApproval } from "@/lib/approvals/service";
import type { HeldResult } from "@/lib/approvals/catalog";
import type { ParsedSheet } from "@/lib/import/service";
import type { AuthContext } from "@/lib/auth/context";
import type { ApprovedRun } from "./attendance";
import { balancesFor, type LeaveBalance } from "./leave";
import { objectId, type AnyDoc } from "./common";

/*
 * Leave balance upload sheet: HR downloads every employee on the rolls with
 * two columns per active leave type (days granted for the year, days carried
 * forward into it), changes what they need in Excel and uploads it. Only the
 * figures that differ from today's are written, so a grant that still comes
 * from the leave group is not frozen by re-uploading the template unchanged.
 */

const CODE_HEADER = "Employee Code";
const NAME_HEADER = "Employee Name";
const ON_ROLLS = ["PROBATION", "CONFIRMED", "ON_NOTICE"];

type Field = "allocated" | "carriedForward";
const FIELD_WORDS: Record<string, Field> = {
  granted: "allocated",
  allocated: "allocated",
  carried: "carriedForward",
  "carried forward": "carriedForward",
  cf: "carriedForward",
};
const header = (code: string, field: Field) => `${code} ${field === "allocated" ? "Granted" : "Carried"}`;

async function sheetData(businessId: Types.ObjectId, year: number) {
  const [types, emps] = await Promise.all([
    LeaveType.find({ businessId, deletedAt: null, status: "ACTIVE" }, { code: 1, name: 1 }).sort({ code: 1 }).lean<AnyDoc[]>(),
    Employee.find({ businessId, deletedAt: null, employmentStatus: { $in: ON_ROLLS } }, { employeeCode: 1, name: 1 }).sort({ employeeCode: 1 }).lean<AnyDoc[]>(),
  ]);
  const balances = emps.length ? await balancesFor(businessId, emps.map((e) => e._id), year) : new Map<string, LeaveBalance[]>();
  return { types, emps, balances };
}

/** The upload sheet for a year: every employee on the rolls with their current grant and carry-forward per leave type. */
export async function leaveBalanceTemplate(ctx: AuthContext, year: number): Promise<Buffer> {
  const { types, emps, balances } = await sheetData(ctx.businessId, year);
  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet("Instructions");
  info.getCell("A1").value = `Leave balances — ${year}`;
  info.getCell("A1").font = { bold: true, size: 14 };
  const notes = [
    "Change the figures on the Data sheet and upload the file with Import on Leave Balances. Keep the header row.",
    "<code> Granted = days granted for the year (replaces the leave group's quota for that employee).",
    "<code> Carried = days carried forward from the previous year.",
    "Available = Granted + Carried − leave already approved in the year.",
    "A blank cell leaves that figure as it is; only figures you change are saved. Use whole or half days (e.g. 7.5).",
    "Rows are matched by Employee Code; the name is for reference. Rows you delete are left unchanged.",
  ];
  notes.forEach((t, i) => (info.getCell(`A${3 + i}`).value = t));
  const top = 4 + notes.length;
  info.getRow(top).values = ["Code", "Leave type"];
  info.getRow(top).font = { bold: true };
  types.forEach((t, i) => (info.getRow(top + 1 + i).values = [t.code, t.name]));
  info.getColumn(1).width = 14;
  info.getColumn(2).width = 30;

  const data = wb.addWorksheet("Data");
  data.columns = [
    { header: CODE_HEADER, key: "code", width: 16 },
    { header: NAME_HEADER, key: "name", width: 28 },
    ...types.flatMap((t) => (["allocated", "carriedForward"] as Field[]).map((f) => ({ header: header(t.code, f), key: `${t._id}:${f}`, width: 14 }))),
  ];
  data.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  data.getRow(1).eachCell((cell) => (cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF3B4A6B" } }));
  data.views = [{ state: "frozen", ySplit: 1, xSplit: 2 }];
  for (const e of emps) {
    const row: Record<string, unknown> = { code: e.employeeCode, name: e.name };
    for (const b of balances.get(String(e._id)) ?? []) {
      row[`${b.leaveTypeId}:allocated`] = b.allocated;
      row[`${b.leaveTypeId}:carriedForward`] = b.carriedForward;
    }
    data.addRow(row);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ------------------------------------------------------------------ */
/* Save                                                                */
/* ------------------------------------------------------------------ */

const days = z.number().min(0).max(365).refine((v) => Number.isInteger(v * 2), "Use whole or half days");

export const leaveBalanceUploadSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  changes: z
    .array(
      z.object({
        employeeId: objectId,
        leaveTypeId: objectId,
        /** Omitted = left as it is. */
        allocated: days.optional(),
        carriedForward: days.optional(),
      })
    )
    .min(1)
    .max(20_000),
});
export type LeaveBalanceUpload = z.infer<typeof leaveBalanceUploadSchema>;

/**
 * Writes the uploaded figures (the whole file is one approval request when a
 * Leave Balance Adjustment scheme is active). Each change sets only the fields
 * it carries; a new allocation row keeps the quota for a grant it doesn't set.
 */
export async function saveLeaveBalances(ctx: AuthContext, input: LeaveBalanceUpload, opts: ApprovedRun = {}): Promise<{ saved: number; employees: number } | HeldResult> {
  const empIds = [...new Set(input.changes.map((c) => c.employeeId))];
  const typeIds = [...new Set(input.changes.map((c) => c.leaveTypeId))];
  const [emps, types] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, _id: { $in: empIds }, deletedAt: null }, { employeeCode: 1, name: 1 }).lean<AnyDoc[]>(),
    LeaveType.find({ businessId: ctx.businessId, _id: { $in: typeIds }, deletedAt: null }, { code: 1 }).lean<AnyDoc[]>(),
  ]);
  if (emps.length !== empIds.length) throw AppError.badRequest("One of the employees in the sheet no longer exists.", "EMPLOYEE_NOT_FOUND");
  if (types.length !== typeIds.length) throw AppError.badRequest("One of the leave types in the sheet no longer exists.", "LEAVE_TYPE_NOT_FOUND");
  const changes = input.changes.filter((c) => c.allocated !== undefined || c.carriedForward !== undefined);
  if (changes.length === 0) throw AppError.badRequest("Nothing to save.", "NOTHING_TO_SAVE");

  if (!opts.approved) {
    const codes = types.map((t) => t.code).sort().join(", ");
    const held = await holdForApproval(ctx, {
      document: "hr-leave-balance",
      targetKey: `leave-balance-upload:${input.year}`,
      summary: `Leave balance upload ${input.year}: ${changes.length} change(s) for ${emps.length} employee(s) (${codes})`,
      details: [
        { label: "Year", value: String(input.year) },
        { label: "Employees", value: String(emps.length) },
        { label: "Leave types", value: codes },
        { label: "Changes", value: String(changes.length) },
      ],
      payload: input,
    });
    if (held) return held;
  }

  await LeaveAllocation.bulkWrite(
    changes.map((c) => {
      const set: Record<string, unknown> = { updatedBy: ctx.userId };
      const onInsert: Record<string, unknown> = { notes: "Leave balance upload", createdBy: ctx.userId };
      if (c.allocated !== undefined) set.allocated = c.allocated;
      else onInsert.allocated = null;
      if (c.carriedForward !== undefined) set.carriedForward = c.carriedForward;
      else onInsert.carriedForward = 0;
      return {
        updateOne: {
          filter: { businessId: ctx.businessId, employeeId: new Types.ObjectId(c.employeeId), leaveTypeId: new Types.ObjectId(c.leaveTypeId), year: input.year },
          update: { $set: set, $setOnInsert: onInsert },
          upsert: true,
        },
      };
    })
  );
  const employees = new Set(changes.map((c) => c.employeeId)).size;
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.leave",
    documentType: "LeaveAllocation",
    newValue: { upload: input.year, employees, changes: changes.length },
  });
  return { saved: changes.length, employees };
}

/* ------------------------------------------------------------------ */
/* Check & import                                                      */
/* ------------------------------------------------------------------ */

export interface LeaveBalanceChange {
  employeeCode: string;
  name: string;
  code: string;
  grantedBefore: number;
  grantedAfter: number;
  carriedBefore: number;
  carriedAfter: number;
  used: number;
  availableAfter: number;
}

export interface LeaveBalanceUploadResult {
  year: number;
  rows: number;
  employees: number;
  changes: LeaveBalanceChange[];
  errors: { row: number; message: string }[];
  committed: boolean;
  pendingApproval?: true;
  approvalMessage?: string;
}

function readDays(raw: string): number | string | null {
  const text = raw.trim().replace(/,/g, "");
  if (text === "") return null;
  if (!/^\d+(\.\d+)?$/.test(text)) return `"${raw.trim()}" is not a number of days`;
  const n = Number(text);
  if (n > 365) return `${text} is more than 365 days`;
  if (!Number.isInteger(n * 2)) return `${text}: use whole or half days`;
  return n;
}

/**
 * Checks an uploaded sheet (Employee Code + "<code> Granted" / "<code> Carried"
 * columns) against the year's current balances and, when `commit` is set and
 * nothing is wrong, saves the figures that changed.
 */
export async function importLeaveBalances(ctx: AuthContext, sheet: ParsedSheet, year: number, commit: boolean): Promise<LeaveBalanceUploadResult> {
  const result: LeaveBalanceUploadResult = { year, rows: sheet.rows.length, employees: 0, changes: [], errors: [], committed: false };
  const errors = result.errors;
  const codeHeader = sheet.headers.find((h) => h.trim().toLowerCase() === CODE_HEADER.toLowerCase());
  if (!codeHeader) {
    errors.push({ row: 1, message: `The sheet needs an "${CODE_HEADER}" column.` });
    return result;
  }

  const { types, emps, balances } = await sheetData(ctx.businessId, year);
  const typeByCode = new Map(types.map((t) => [String(t.code).toUpperCase(), t]));
  const columns: { header: string; type: AnyDoc; field: Field }[] = [];
  const seenColumns = new Set<string>();
  for (const h of sheet.headers) {
    if (h === codeHeader || h.trim().toLowerCase() === NAME_HEADER.toLowerCase()) continue;
    const m = /^(.+?)\s+(granted|allocated|carried forward|carried|cf)$/i.exec(h.trim());
    const type = m ? typeByCode.get(m[1].trim().toUpperCase()) : undefined;
    if (!m || !type) {
      errors.push({ row: 1, message: m ? `"${m[1].trim()}" (column "${h}") is not an active leave type code.` : `Column "${h}" is not "<leave type code> Granted" or "<leave type code> Carried".` });
      continue;
    }
    const field = FIELD_WORDS[m[2].toLowerCase()];
    const key = `${type._id}:${field}`;
    if (seenColumns.has(key)) {
      errors.push({ row: 1, message: `${header(type.code, field)} appears more than once.` });
      continue;
    }
    seenColumns.add(key);
    columns.push({ header: h, type, field });
  }
  if (columns.length === 0 && errors.length === 0) errors.push({ row: 1, message: 'Add at least one leave type column, e.g. "CL Granted".' });
  if (sheet.rows.length === 0) errors.push({ row: 2, message: "The sheet has no rows." });

  const empByCode = new Map(emps.map((e) => [String(e.employeeCode).toUpperCase(), e]));
  const known = new Set(
    (await Employee.find({ businessId: ctx.businessId, deletedAt: null }, { employeeCode: 1 }).lean<AnyDoc[]>()).map((e) => String(e.employeeCode).toUpperCase())
  );

  const changes: LeaveBalanceUpload["changes"] = [];
  const seen = new Set<string>();
  const changedEmployees = new Set<string>();
  for (const r of sheet.rows) {
    const code = (r.cells[codeHeader] ?? "").trim().toUpperCase();
    if (!code) {
      errors.push({ row: r.rowNumber, message: "Employee Code is blank." });
      continue;
    }
    const emp = empByCode.get(code);
    if (!emp) {
      errors.push({ row: r.rowNumber, message: known.has(code) ? `${code} is not on the rolls (left or not yet confirmed as joined).` : `No employee with code ${code}.` });
      continue;
    }
    if (seen.has(code)) {
      errors.push({ row: r.rowNumber, message: `${code} appears more than once.` });
      continue;
    }
    seen.add(code);

    // Values per leave type for this row.
    const typed = new Map<string, Partial<Record<Field, number>>>();
    for (const col of columns) {
      const v = readDays(r.cells[col.header] ?? "");
      if (typeof v === "string") {
        errors.push({ row: r.rowNumber, message: `${col.header}: ${v}.` });
        continue;
      }
      if (v === null) continue;
      const id = String(col.type._id);
      typed.set(id, { ...typed.get(id), [col.field]: v });
    }

    for (const [typeId, values] of typed) {
      const b = balances.get(String(emp._id))?.find((x) => x.leaveTypeId === typeId);
      if (!b) continue;
      const allocated = values.allocated !== undefined && values.allocated !== b.allocated ? values.allocated : undefined;
      const carriedForward = values.carriedForward !== undefined && values.carriedForward !== b.carriedForward ? values.carriedForward : undefined;
      if (allocated === undefined && carriedForward === undefined) continue;
      changes.push({ employeeId: String(emp._id), leaveTypeId: typeId, ...(allocated !== undefined ? { allocated } : {}), ...(carriedForward !== undefined ? { carriedForward } : {}) });
      changedEmployees.add(String(emp._id));
      const grantedAfter = allocated ?? b.allocated;
      const carriedAfter = carriedForward ?? b.carriedForward;
      result.changes.push({
        employeeCode: emp.employeeCode,
        name: emp.name,
        code: b.code,
        grantedBefore: b.allocated,
        grantedAfter,
        carriedBefore: b.carriedForward,
        carriedAfter,
        used: b.used,
        availableAfter: grantedAfter + carriedAfter - b.used,
      });
    }
  }
  result.employees = changedEmployees.size;

  if (commit && errors.length === 0 && changes.length > 0) {
    const saved = await saveLeaveBalances(ctx, { year, changes });
    if ("pendingApproval" in saved) {
      result.pendingApproval = true;
      result.approvalMessage = saved.approvalMessage;
    } else {
      result.committed = true;
    }
  }
  return result;
}
