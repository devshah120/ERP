import Decimal from "decimal.js";
import { CALC_TYPE_LABELS, COMPONENT_FIELD, HEAD_FIELDS, extraHeadsKey, isBuiltInHead, monthlyGrossFrom, normalizeExtraHeads, splitSalary, type HeadField, type StructureLine } from "./salaryStructureMath";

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

/** The built-in heads' form fields. Added heads are the `extraHeads` lines. */
export const SALARY_HEADS = HEAD_FIELDS;

/** An added head as the form holds it. */
export interface FormExtraHead {
  code: string;
  amount: string;
}

const isAmount = (v: unknown) => /^\d+(\.\d+)?$/.test(String(v ?? "").trim());
const amountOf = (v: unknown) => (isAmount(v) ? new Decimal(String(v).trim()) : new Decimal(0));

/** What the salary heads typed or stored on the form add up to, a month. */
export function headsTotal(state: Record<string, unknown>): Decimal {
  const fixed = SALARY_HEADS.reduce((t, f) => t.plus(amountOf(state[f])), new Decimal(0));
  return normalizeExtraHeads(state.extraHeads).reduce((t, h) => t.plus(h.amount), fixed);
}

/** True when two sets of salary heads hold the same amounts ("15000" = "15000.00"), added heads included. */
export function sameHeads(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return SALARY_HEADS.every((f) => amountOf(a[f]).equals(amountOf(b[f]))) && extraHeadsKey(a.extraHeads) === extraHeadsKey(b.extraHeads);
}

export interface SalaryPreview {
  /** Field → amount for every built-in head, and the structure's added heads; all "0" until an amount that can be split is typed. */
  heads: Record<HeadField, string> & { extraHeads: FormExtraHead[] };
  /** Field → how the structure works it out, e.g. "50% of gross". */
  rules: Record<HeadField, string>;
  /** Added head code → how the structure works it out. */
  extraRules: Record<string, string>;
  monthlyGross: Decimal;
  /** Why the amount can't be split. */
  problem: string | null;
}

/** Splits the amount typed on the form by the chosen structure. */
export function previewSalary(structure: FormStructure, salaryAmount: unknown, basis: SalaryBasis): SalaryPreview {
  const rules = Object.fromEntries(SALARY_HEADS.map((f) => [f, "Not in this structure"])) as SalaryPreview["rules"];
  const extraRules: Record<string, string> = {};
  for (const l of structure.lines) {
    const rule = l.calcType.startsWith("PERCENT") ? `${l.value}${CALC_TYPE_LABELS[l.calcType]}` : CALC_TYPE_LABELS[l.calcType];
    if (isBuiltInHead(l.component)) rules[COMPONENT_FIELD[l.component]] = rule;
    else extraRules[l.component] = rule;
  }
  const zeroExtras = structure.lines.filter((l) => !isBuiltInHead(l.component)).map((l) => ({ code: l.component, amount: "0" }));
  const heads = { ...(Object.fromEntries(SALARY_HEADS.map((f) => [f, "0"])) as Record<HeadField, string>), extraHeads: zeroExtras };
  const monthlyGross = monthlyGrossFrom(amountOf(salaryAmount), basis);
  if (monthlyGross.lte(0)) {
    const typed = String(salaryAmount ?? "").trim() !== "" && !isAmount(salaryAmount);
    return { heads, rules, extraRules, monthlyGross, problem: typed ? "Type the amount in digits only, e.g. 30000" : null };
  }
  try {
    const split = splitSalary(structure.lines, monthlyGross, structure.roundingDecimals ?? 0);
    for (const f of SALARY_HEADS) heads[f] = split[f].toString();
    heads.extraHeads = split.extraHeads.map((h) => ({ code: h.code, amount: h.amount.toString() }));
    return { heads, rules, extraRules, monthlyGross, problem: null };
  } catch (err) {
    return { heads, rules, extraRules, monthlyGross, problem: err instanceof Error ? err.message : "This amount can't be split" };
  }
}

/** The amount to start from when a structure is chosen for someone whose heads were typed by hand: their present gross. */
export function amountFromHeads(state: Record<string, unknown>, basis: SalaryBasis): string | null {
  const total = headsTotal(state);
  return total.gt(0) ? total.times(basis === "ANNUAL" ? 12 : 1).toString() : null;
}
