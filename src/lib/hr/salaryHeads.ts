import type { Types, ClientSession } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { SalaryHead, SalaryStructure, Employee, EmploymentChange, Payslip, PayComponent } from "@/models/hr";
import { BUILT_IN_HEADS, COMPONENT_LABELS, RESERVED_HEAD_CODES, isBuiltInHead, normalizeExtraHeads, type ExtraHeadAmount, type StructureLine } from "./salaryStructureMath";
import type { AnyDoc } from "./common";

/*
 * Salary heads the workspace adds on top of the built-in five (HR Settings →
 * Salary Heads). Structures, employees, dated changes and payslips refer to
 * a head by its code, so a code in use can't change and a head in use can't
 * be deleted (mark it inactive instead).
 */

export interface SalaryHeadInfo {
  code: string;
  name: string;
  esiApplicable: boolean;
  pfApplicable: boolean;
  sortOrder: number;
  active: boolean;
}

/** Every added head of the workspace by code, deleted ones too, so old payslips and history keep their names. */
export async function loadSalaryHeads(businessId: Types.ObjectId, session?: ClientSession): Promise<Map<string, SalaryHeadInfo>> {
  const q = SalaryHead.find({ businessId }, { code: 1, name: 1, esiApplicable: 1, pfApplicable: 1, sortOrder: 1, status: 1, deletedAt: 1 });
  const rows = await (session ? q.session(session) : q).lean<AnyDoc[]>();
  // A live head wins over a deleted one that had the same code.
  rows.sort((a, b) => Number(Boolean(b.deletedAt)) - Number(Boolean(a.deletedAt)));
  return new Map(
    rows.map((h) => [
      String(h.code),
      {
        code: String(h.code),
        name: String(h.name ?? h.code),
        esiApplicable: h.esiApplicable !== false,
        pfApplicable: Boolean(h.pfApplicable),
        sortOrder: Number(h.sortOrder ?? 0),
        active: !h.deletedAt && h.status !== "INACTIVE",
      },
    ])
  );
}

/** Code → name of every head, the built-in ones included. */
export function headNames(heads: Map<string, SalaryHeadInfo>): Map<string, string> {
  return new Map([...BUILT_IN_HEADS.map((c) => [c, COMPONENT_LABELS[c]] as [string, string]), ...[...heads.values()].map((h) => [h.code, h.name] as [string, string])]);
}

/** An employee's added heads as payslip lines: in the heads' order, with their names and PF / ESI flags. */
export function payslipHeads(rows: ExtraHeadAmount[] | unknown, heads: Map<string, SalaryHeadInfo>) {
  return normalizeExtraHeads(rows)
    .map((h) => {
      const info = heads.get(h.code);
      return { code: h.code, label: info?.name ?? h.code, amount: h.amount, esiApplicable: info?.esiApplicable ?? true, pfApplicable: info?.pfApplicable ?? false, sortOrder: info?.sortOrder ?? 0 };
    })
    .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}

/** Shown in approvals and history: "Dearness allowance 1000.00, Medical 500.00" ("—" = none). */
export function describeExtraHeads(rows: unknown, names: Map<string, string>): string {
  const list = normalizeExtraHeads(rows);
  return list.length ? list.map((h) => `${names.get(h.code) ?? h.code} ${h.amount.toFixed(2)}`).join(", ") : "—";
}

/** The lines of a structure name only built-in heads or live heads of the workspace. */
export async function assertStructureHeads(businessId: Types.ObjectId, lines: unknown): Promise<void> {
  const codes = [...new Set(((Array.isArray(lines) ? lines : []) as StructureLine[]).map((l) => String(l?.component ?? "").toUpperCase()).filter((c) => c && !isBuiltInHead(c)))];
  if (codes.length === 0) return;
  const found = await SalaryHead.find({ businessId, deletedAt: null, code: { $in: codes } }, { code: 1 }).lean<AnyDoc[]>();
  const known = new Set(found.map((h) => String(h.code)));
  const unknown = codes.filter((c) => !known.has(c));
  if (unknown.length > 0) {
    throw AppError.badRequest(`Unknown salary head ${unknown.join(", ")}: add it under HR Settings → Salary Heads first`, "VALIDATION_ERROR", [{ path: ["lines"], message: `Unknown salary head ${unknown.join(", ")}` }]);
  }
}

/** Where a head's code is used: structures, employees, dated changes and payslips. */
export async function salaryHeadUsage(businessId: Types.ObjectId, code: string) {
  const [structures, employees, changes, payslips] = await Promise.all([
    SalaryStructure.countDocuments({ businessId, deletedAt: null, "lines.component": code }),
    Employee.countDocuments({ businessId, deletedAt: null, "extraHeads.code": code }),
    EmploymentChange.countDocuments({ businessId, "values.extraHeads.code": code }),
    Payslip.countDocuments({ businessId, "structure.extraHeads.code": code }),
  ]);
  return { structures, employees, changes, payslips };
}

/**
 * A new or changed head code: not a built-in head or a payslip line, not a
 * pay component's code (both become payslip lines), and not changed once in use.
 */
export async function assertHeadCode(businessId: Types.ObjectId, code: unknown, before?: AnyDoc): Promise<void> {
  if (code === undefined) return;
  const next = String(code).trim().toUpperCase();
  const fail = (message: string) => {
    throw AppError.badRequest(message, "VALIDATION_ERROR", [{ path: ["code"], message }]);
  };
  if (RESERVED_HEAD_CODES.has(next)) fail(`${next} is already a built-in head or payslip line; choose another code`);
  if (await PayComponent.exists({ businessId, deletedAt: null, code: next })) fail(`${next} is a pay component's code; choose another`);
  if (before && String(before.code) !== next) {
    const used = await salaryHeadUsage(businessId, String(before.code));
    if (used.structures + used.employees + used.changes + used.payslips > 0) fail("This head is in use, so its code can't change. Rename it instead");
  }
}

/** A pay component's code must not be an added salary head's (both become payslip lines). */
export async function assertNotHeadCode(businessId: Types.ObjectId, code: unknown): Promise<void> {
  if (code === undefined) return;
  const next = String(code).trim().toUpperCase();
  if (await SalaryHead.exists({ businessId, deletedAt: null, code: next })) {
    const message = `${next} is a salary head's code; choose another`;
    throw AppError.badRequest(message, "VALIDATION_ERROR", [{ path: ["code"], message }]);
  }
}
