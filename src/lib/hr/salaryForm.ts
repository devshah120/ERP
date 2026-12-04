import Decimal from "decimal.js";
import { CALC_TYPE_LABELS, COMPONENT_FIELD, monthlyGrossFrom, splitSalary, type SalarySplit, type StructureComponent, type StructureLine } from "./salaryStructureMath";

/*
 * The employee form's live salary split: the same maths the server runs on
 * save (prepareEmployeeSalary), so the heads fill in while the amount is
 * typed. Pure, no database.
 */

export type SalaryBasis = "MONTHLY" | "ANNUAL";

/** A salary structure as the masters API returns it. */
export interface FormStructure {
  lines: StructureLine[];
  roundingDecimals?: number;
}

export const SALARY_HEADS = Object.values(COMPONENT_FIELD);

const isAmount = (v: unknown) => /^\d+(\.\d+)?$/.test(String(v ?? "").trim());
const amountOf = (v: unknown) => (isAmount(v) ? new Decimal(String(v).trim()) : new Decimal(0));

/** What the salary heads typed or stored on the form add up to, a month. */
export function headsTotal(state: Record<string, unknown>): Decimal {
  return SALARY_HEADS.reduce((t, f) => t.plus(amountOf(state[f])), new Decimal(0));
}

/** True when two sets of salary heads hold the same amounts ("15000" = "15000.00"). */
export function sameHeads(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return SALARY_HEADS.every((f) => amountOf(a[f]).equals(amountOf(b[f])));
}

export interface SalaryPreview {
  /** Field → amount for every head; all "0" until an amount that can be split is typed. */
  heads: Record<keyof SalarySplit, string>;
  /** Field → how the structure works it out, e.g. "50% of gross". */
  rules: Record<keyof SalarySplit, string>;
  monthlyGross: Decimal;
  /** Why the amount can't be split. */
  problem: string | null;
}

/** Splits the amount typed on the form by the chosen structure. */
export function previewSalary(structure: FormStructure, salaryAmount: unknown, basis: SalaryBasis): SalaryPreview {
  const rules = Object.fromEntries(SALARY_HEADS.map((f) => [f, "Not in this structure"])) as SalaryPreview["rules"];
  for (const l of structure.lines) {
    rules[COMPONENT_FIELD[l.component as StructureComponent]] = l.calcType.startsWith("PERCENT") ? `${l.value}${CALC_TYPE_LABELS[l.calcType]}` : CALC_TYPE_LABELS[l.calcType];
  }
  const heads = Object.fromEntries(SALARY_HEADS.map((f) => [f, "0"])) as SalaryPreview["heads"];
  const monthlyGross = monthlyGrossFrom(amountOf(salaryAmount), basis);
  if (monthlyGross.lte(0)) {
    const typed = String(salaryAmount ?? "").trim() !== "" && !isAmount(salaryAmount);
    return { heads, rules, monthlyGross, problem: typed ? "Type the amount in digits only, e.g. 30000" : null };
  }
  try {
    const split = splitSalary(structure.lines, monthlyGross, structure.roundingDecimals ?? 0);
    for (const f of SALARY_HEADS) heads[f] = split[f].toString();
    return { heads, rules, monthlyGross, problem: null };
  } catch (err) {
    return { heads, rules, monthlyGross, problem: err instanceof Error ? err.message : "This amount can't be split" };
  }
}

/** The amount to start from when a structure is chosen for someone whose heads were typed by hand: their present gross. */
export function amountFromHeads(state: Record<string, unknown>, basis: SalaryBasis): string | null {
  const total = headsTotal(state);
  return total.gt(0) ? total.times(basis === "ANNUAL" ? 12 : 1).toString() : null;
}
