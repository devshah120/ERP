import { Types } from "mongoose";
import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { getSettings } from "@/lib/settings/service";
import type { HrPayrollSettings, HrPfSettings, HrEsicSettings } from "@/lib/settings/definitions";
import { SalaryStructure, SalaryHead, PtSlab } from "@/models/hr";
import type { AuthContext } from "@/lib/auth/context";
import type { StatutoryRules } from "./payrollMath";
import { splitSalary, monthlyGrossFrom, structureProblems, normalizeExtraHeads, builtInHeadRules, BUILT_IN_HEADS, type BuiltInHead, type BuiltInHeadRule, type StructureLine } from "./salaryStructureMath";
import { SALARY_HEADS, sameHeads, type PreviewRules } from "./salaryForm";
import type { AnyDoc } from "./common";

/*
 * HR Settings → payroll: reads Payroll / PF / ESIC Settings and the PT slabs
 * for payroll, and splits an employee's salary amount by their structure.
 */

export const getPayrollSettings = (businessId: Types.ObjectId) => getSettings<HrPayrollSettings>(businessId, "hr-payroll-settings");

const pct = (v: number) => new Decimal(v || 0).div(100);

/** PF, ESI and PT rules for computePayslip, from the workspace's settings. */
export async function statutoryRules(businessId: Types.ObjectId): Promise<StatutoryRules> {
  const [pf, esi, slabs, heads] = await Promise.all([
    getSettings<HrPfSettings>(businessId, "hr-pf-settings"),
    getSettings<HrEsicSettings>(businessId, "hr-esic-settings"),
    PtSlab.find({ businessId, deletedAt: null, status: "ACTIVE" }).sort({ minGross: 1 }).lean<AnyDoc[]>(),
    loadBuiltInHeads(businessId),
  ]);
  const str = (v: unknown) => (v ? String(v) : "0");
  return {
    pfEnabled: pf.pfApplicable,
    pfEmployeeRate: pct(pf.employeeRate),
    pfEmployerRate: pct(pf.employerRate),
    pfWageCeiling: new Decimal(pf.wageCeiling || 0),
    pfCapAtCeiling: pf.capAtCeiling,
    esiEnabled: esi.esicApplicable,
    esiGrossLimit: new Decimal(esi.grossLimit || 0),
    esiEmployeeRate: pct(esi.employeeRate),
    esiEmployerRate: pct(esi.employerRate),
    esiOn: esi.esiOn === "BASIC" ? "BASIC" : "GROSS",
    ptSlabs: slabs.map((s) => ({ minGross: str(s.minGross), maxGross: str(s.maxGross), amount: str(s.amount), februaryAmount: str(s.februaryAmount) })),
    heads,
  };
}

/**
 * What the employee form needs to show a full month's deductions and net pay
 * as payroll will work them out: the statutory rules (rates as plain strings)
 * and the added heads' names and PF / ESI treatment.
 */
export async function salaryPreviewRules(businessId: Types.ObjectId): Promise<PreviewRules> {
  const [rules, added] = await Promise.all([
    statutoryRules(businessId),
    SalaryHead.find({ businessId, deletedAt: null }, { code: 1, name: 1, esiApplicable: 1, pfApplicable: 1, sortOrder: 1 }).lean<AnyDoc[]>(),
  ]);
  const s = (v: Decimal.Value) => new Decimal(v || 0).toString();
  return {
    rules: {
      ...rules,
      pfEmployeeRate: s(rules.pfEmployeeRate),
      pfEmployerRate: s(rules.pfEmployerRate),
      pfWageCeiling: s(rules.pfWageCeiling),
      esiGrossLimit: s(rules.esiGrossLimit),
      esiEmployeeRate: s(rules.esiEmployeeRate),
      esiEmployerRate: s(rules.esiEmployerRate),
    },
    heads: added.map((h) => ({ code: String(h.code), name: String(h.name ?? h.code), esiApplicable: h.esiApplicable !== false, pfApplicable: Boolean(h.pfApplicable), sortOrder: Number(h.sortOrder ?? 0) })),
  };
}

/** The built-in heads' names and PF / ESI treatment, as edited under Salary Heads. */
export async function loadBuiltInHeads(businessId: Types.ObjectId): Promise<Record<BuiltInHead, BuiltInHeadRule>> {
  return builtInHeadRules(await getSettings<Record<string, unknown>>(businessId, "hr-built-in-heads"));
}

/** The built-in heads as rows of the Salary Heads list. */
export async function builtInHeadRows(businessId: Types.ObjectId) {
  const rules = await loadBuiltInHeads(businessId);
  return BUILT_IN_HEADS.map((code) => ({ code, name: rules[code].label, pfApplicable: rules[code].pfApplicable, esiApplicable: rules[code].esiApplicable, status: "ACTIVE" }));
}

/** Added heads of a salary, by code: refuses codes that are not a live head of the workspace's Salary Heads. */
export async function assertSalaryHeads(businessId: Types.ObjectId, codes: string[], path: (string | number)[] = ["extraHeads"]): Promise<void> {
  const wanted = [...new Set(codes)];
  if (wanted.length === 0) return;
  const found = await SalaryHead.find({ businessId, deletedAt: null, code: { $in: wanted } }, { code: 1 }).lean<AnyDoc[]>();
  const known = new Set(found.map((h) => String(h.code)));
  const unknown = wanted.filter((c) => !known.has(c));
  if (unknown.length > 0) {
    throw AppError.badRequest(`Unknown salary head ${unknown.join(", ")}: add it under HR Settings → Salary Heads first`, "VALIDATION_ERROR", [{ path, message: `Unknown salary head ${unknown.join(", ")}` }]);
  }
}

/**
 * Employee form, before saving: when a salary structure and an amount are
 * set (in this edit or already on the record), works basic, HRA, conveyance,
 * special and other allowance (and the added heads) out from them, replacing whatever was typed in
 * those heads. An edit that changes none of them keeps the stored heads: a
 * revision on the History tab changes the heads but not the amount, and must
 * not be undone by editing, say, a phone number. Also enforces Payroll Settings' mandatory fields. Mutates
 * `input` (the validated form values, money as strings).
 */
export async function prepareEmployeeSalary(ctx: AuthContext, input: Record<string, unknown>, before?: AnyDoc): Promise<void> {
  const settings = await getPayrollSettings(ctx.businessId);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  const value = (k: string) => (has(k) ? input[k] : before?.[k]);

  const missing = (k: string) => !value(k) || String(value(k)) === "";
  if (settings.reportingManagerMandatory && missing("reportingManagerId")) {
    throw AppError.badRequest("Reporting manager is mandatory (Payroll Settings)", "VALIDATION_ERROR", [{ path: ["reportingManagerId"], message: "Choose who this employee reports to" }]);
  }

  // Added heads typed by hand must be heads of this workspace (a split fills them from the structure below).
  if (has("extraHeads")) await assertSalaryHeads(ctx.businessId, normalizeExtraHeads(input.extraHeads).map((h) => h.code));

  // Only re-split when the structure or amount is part of this save.
  if (!has("salaryStructureId") && !has("salaryAmount")) return;
  const structureId = value("salaryStructureId") ? String(value("salaryStructureId")) : "";
  const amount = new Decimal(value("salaryAmount") ? String(value("salaryAmount")) : "0");
  if (!structureId) return;
  if (before && String(before.salaryStructureId ?? "") === structureId && amount.equals(String(before.salaryAmount ?? 0))) {
    const sent = { ...Object.fromEntries(SALARY_HEADS.map((f) => [f, String(value(f) ?? "0")])), extraHeads: value("extraHeads") };
    const stored = { ...Object.fromEntries(SALARY_HEADS.map((f) => [f, String(before[f] ?? "0")])), extraHeads: before.extraHeads };
    if (sameHeads(sent, stored)) return;
  }
  if (!Types.ObjectId.isValid(structureId)) throw AppError.badRequest("Choose a salary structure", "VALIDATION_ERROR", [{ path: ["salaryStructureId"], message: "Choose a salary structure" }]);
  if (amount.lte(0)) {
    throw AppError.badRequest("Enter the salary amount for the structure to split", "VALIDATION_ERROR", [{ path: ["salaryAmount"], message: "Enter the salary amount" }]);
  }

  const structure = await SalaryStructure.findOne({ _id: structureId, businessId: ctx.businessId, deletedAt: null }).lean<AnyDoc>();
  if (!structure) throw AppError.badRequest("Salary structure not found", "VALIDATION_ERROR", [{ path: ["salaryStructureId"], message: "Salary structure not found" }]);
  const lines = (structure.lines ?? []) as StructureLine[];
  const problems = structureProblems(lines);
  if (problems.length > 0) throw AppError.badRequest(`Salary structure ${structure.code} can't be used: ${problems[0][1]}`, "STRUCTURE_INVALID");

  let split;
  try {
    split = splitSalary(lines, monthlyGrossFrom(amount, settings.salaryAmountBasis), structure.roundingDecimals ?? 0);
  } catch (err) {
    throw AppError.badRequest(err instanceof Error ? err.message : "The amount can't be split", "VALIDATION_ERROR", [{ path: ["salaryAmount"], message: "Too small for this structure's fixed heads" }]);
  }
  input.basic = split.basic.toFixed(2);
  input.hra = split.hra.toFixed(2);
  input.conveyance = split.conveyance.toFixed(2);
  input.specialAllowance = split.specialAllowance.toFixed(2);
  input.otherAllowance = split.otherAllowance.toFixed(2);
  input.extraHeads = normalizeExtraHeads(split.extraHeads).map((h) => ({ code: h.code, amount: h.amount.toFixed(2) }));
}
