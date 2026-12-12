import Decimal from "decimal.js";

/**
 * Splitting a gross salary by a salary structure. Pure (no database), so the
 * employee form, the demo data and the tests all agree.
 *
 * A structure is a list of lines, one per salary head on the employee. Five
 * heads are built in, each a salary field of its own:
 *   BASIC → basic, HRA → hra, CONV → conveyance, SPECIAL → specialAllowance,
 *   OTHER → otherAllowance.
 * Any other code is a head the workspace added (HR Settings → Salary Heads,
 * the SalaryHead master); its amount goes in the employee's `extraHeads`.
 * Each line is worked out as
 *   PERCENT_OF_GROSS  value% of the monthly gross
 *   PERCENT_OF_BASIC  value% of the basic (so BASIC itself can't use it)
 *   FIXED             value rupees
 *   BALANCE           whatever is left of the gross after the other lines
 * Amounts are rounded to the structure's decimals; the BALANCE line takes the
 * rounding difference, so the heads always add up to the gross exactly.
 */

export const BUILT_IN_HEADS = ["BASIC", "HRA", "CONV", "SPECIAL", "OTHER"] as const;
export type BuiltInHead = (typeof BUILT_IN_HEADS)[number];
/** A head code: one of the built-in heads or the code of a Salary Heads master row. */
export type StructureComponent = string;
export type StructureCalcType = "PERCENT_OF_GROSS" | "PERCENT_OF_BASIC" | "FIXED" | "BALANCE";

export interface StructureLine {
  component: StructureComponent;
  calcType: StructureCalcType;
  value: number;
}

/** The employee fields of the built-in heads. */
export type HeadField = "basic" | "hra" | "conveyance" | "specialAllowance" | "otherAllowance";

/** An added head's monthly amount. */
export interface ExtraHeadAmount {
  code: string;
  amount: Decimal;
}

export interface SalarySplit extends Record<HeadField, Decimal> {
  /** The added heads of the structure, in line order. */
  extraHeads: ExtraHeadAmount[];
}

export const COMPONENT_FIELD: Record<BuiltInHead, HeadField> = {
  BASIC: "basic",
  HRA: "hra",
  CONV: "conveyance",
  SPECIAL: "specialAllowance",
  OTHER: "otherAllowance",
};

export const HEAD_FIELDS: HeadField[] = Object.values(COMPONENT_FIELD);

export const COMPONENT_LABELS: Record<BuiltInHead, string> = {
  BASIC: "Basic",
  HRA: "House rent allowance",
  CONV: "Conveyance",
  SPECIAL: "Special allowance",
  OTHER: "Other allowance",
};

/**
 * How payroll treats a built-in head: its name on payslips, and whether it
 * counts in PF wages and in ESI wages. Edited under Salary Heads (the
 * "hr-built-in-heads" settings section, fields `<key>Name`, `<key>Pf`, `<key>Esi`).
 */
export interface BuiltInHeadRule {
  label: string;
  pfApplicable: boolean;
  esiApplicable: boolean;
}

/** The settings field prefix of each built-in head. */
export const BUILT_IN_HEAD_KEYS: Record<BuiltInHead, string> = { BASIC: "basic", HRA: "hra", CONV: "conv", SPECIAL: "special", OTHER: "other" };

/** As payroll always worked: basic alone in PF wages, every built-in head in ESI wages. */
export const DEFAULT_BUILT_IN_HEAD_RULES = Object.fromEntries(
  BUILT_IN_HEADS.map((c) => [c, { label: COMPONENT_LABELS[c], pfApplicable: c === "BASIC", esiApplicable: true }])
) as Record<BuiltInHead, BuiltInHeadRule>;

/** The built-in heads' rules from the saved settings section; anything missing keeps its default. */
export function builtInHeadRules(settings?: Record<string, unknown> | null): Record<BuiltInHead, BuiltInHeadRule> {
  return Object.fromEntries(
    BUILT_IN_HEADS.map((c) => {
      const k = BUILT_IN_HEAD_KEYS[c];
      const def = DEFAULT_BUILT_IN_HEAD_RULES[c];
      const name = typeof settings?.[`${k}Name`] === "string" ? String(settings[`${k}Name`]).trim() : "";
      const pf = settings?.[`${k}Pf`];
      const esi = settings?.[`${k}Esi`];
      return [c, { label: name || def.label, pfApplicable: typeof pf === "boolean" ? pf : def.pfApplicable, esiApplicable: typeof esi === "boolean" ? esi : def.esiApplicable }];
    })
  ) as Record<BuiltInHead, BuiltInHeadRule>;
}

export const CALC_TYPE_LABELS: Record<StructureCalcType, string> = {
  PERCENT_OF_GROSS: "% of gross",
  PERCENT_OF_BASIC: "% of basic",
  FIXED: "Fixed amount (₹)",
  BALANCE: "Balance (rest of gross)",
};

export const isBuiltInHead = (code: string): code is BuiltInHead => (BUILT_IN_HEADS as readonly string[]).includes(code);

/** 2–12 capitals, digits or _, starting with a letter. */
export const HEAD_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,11}$/;

/** Codes an added head can't take: the built-in heads and the payslip's own lines. */
export const RESERVED_HEAD_CODES: ReadonlySet<string> = new Set([...BUILT_IN_HEADS, "PF", "PF_ER", "ESI", "ESI_ER", "PT", "TDS", "LOAN", "REIMB", "ARR_INC", "ARR_DAY", "ARR_DA", "GROSS", "NET"]);

/** A head's name: the built-in label, else the name from the Salary Heads master, else the code. */
export function headLabel(code: string, names?: ReadonlyMap<string, string> | Record<string, string>): string {
  if (isBuiltInHead(code)) return COMPONENT_LABELS[code];
  const named = names instanceof Map ? names.get(code) : (names as Record<string, string> | undefined)?.[code];
  return named || code;
}

/** Problems that make a structure unusable, as [line index or null, message]. Empty = fine. */
export function structureProblems(lines: StructureLine[], names?: ReadonlyMap<string, string> | Record<string, string>): [number | null, string][] {
  const out: [number | null, string][] = [];
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    if (seen.has(l.component)) out.push([i, `${headLabel(l.component, names)} is listed twice`]);
    seen.add(l.component);
    if (l.component === "BASIC" && l.calcType === "PERCENT_OF_BASIC") out.push([i, "Basic can't be a percentage of itself"]);
    if (l.calcType.startsWith("PERCENT") && (l.value <= 0 || l.value > 100)) out.push([i, "Give a percentage between 0 and 100"]);
    if (l.calcType === "FIXED" && l.value < 0) out.push([i, "Can't be negative"]);
  });
  const balances = lines.filter((l) => l.calcType === "BALANCE").length;
  if (balances > 1) out.push([null, "Only one line can take the balance"]);
  if (balances === 0) out.push([null, "Make one line the balance (usually Special allowance) so the heads add up to the gross"]);
  if (lines.some((l) => l.calcType === "PERCENT_OF_BASIC") && !lines.some((l) => l.component === "BASIC")) {
    out.push([null, "A line is a % of basic, so the structure needs a Basic line"]);
  }
  return out;
}

/**
 * Splits a monthly gross. Throws when the fixed and percentage lines already
 * come to more than the gross (the balance would be negative).
 */
export function splitSalary(lines: StructureLine[], monthlyGross: Decimal.Value, roundingDecimals = 0): SalarySplit {
  const gross = new Decimal(monthlyGross || 0);
  const dp = roundingDecimals === 2 ? 2 : 0;
  const round = (v: Decimal) => v.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
  const fixed: Record<HeadField, Decimal> = {
    basic: new Decimal(0),
    hra: new Decimal(0),
    conveyance: new Decimal(0),
    specialAllowance: new Decimal(0),
    otherAllowance: new Decimal(0),
  };
  // Added heads in line order, so the employee form lists them as the structure does.
  const extra = new Map<string, Decimal>(lines.filter((l) => !isBuiltInHead(l.component)).map((l) => [l.component, new Decimal(0)]));
  const put = (code: string, v: Decimal) => {
    if (isBuiltInHead(code)) fixed[COMPONENT_FIELD[code]] = v;
    else extra.set(code, v);
  };

  const basicLine = lines.find((l) => l.component === "BASIC");
  const amountOf = (l: StructureLine, basic: Decimal): Decimal => {
    if (l.calcType === "PERCENT_OF_GROSS") return round(gross.times(l.value).div(100));
    if (l.calcType === "PERCENT_OF_BASIC") return round(basic.times(l.value).div(100));
    if (l.calcType === "FIXED") return round(new Decimal(l.value || 0));
    return new Decimal(0);
  };
  // Basic first: the "% of basic" lines depend on it.
  const basic = basicLine && basicLine.calcType !== "BALANCE" ? amountOf(basicLine, new Decimal(0)) : new Decimal(0);
  if (basicLine && basicLine.calcType !== "BALANCE") fixed.basic = basic;

  for (const l of lines) {
    if (l.component === "BASIC" || l.calcType === "BALANCE") continue;
    put(l.component, amountOf(l, basic));
  }

  const used = [...Object.values(fixed), ...extra.values()].reduce((t, v) => t.plus(v), new Decimal(0));
  const rest = gross.minus(used);
  if (rest.lt(0)) {
    throw new Error(`The structure's fixed and percentage heads come to ₹${used.toFixed(dp)}, more than the gross of ₹${gross.toFixed(dp)}`);
  }
  const balance = lines.find((l) => l.calcType === "BALANCE");
  if (balance) put(balance.component, rest);
  return { ...fixed, extraHeads: [...extra].map(([code, amount]) => ({ code, amount })) };
}

/**
 * Heads in the structure's line order (the order HR set on the structure, so
 * Special allowance can come before Conveyance). Heads the order doesn't name
 * keep their own order after the ones it does. Stable; returns a new array.
 */
export function orderHeads<T extends { code: string }>(rows: readonly T[], order?: readonly string[] | null): T[] {
  if (!order || order.length === 0) return [...rows];
  const at = new Map(order.map((code, i) => [code, i]));
  return rows
    .map((row, i) => ({ row, i, k: at.get(row.code) ?? order.length + i }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.row);
}

/** Monthly gross from the amount HR typed, given Payroll Settings' "salary amount entered as". */
export function monthlyGrossFrom(amount: Decimal.Value, basis: "MONTHLY" | "ANNUAL"): Decimal {
  const v = new Decimal(amount || 0);
  return (basis === "ANNUAL" ? v.div(12) : v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/* ------------------------------------------------------------------ */
/* Added heads as stored: [{ code, amount }]                           */
/* ------------------------------------------------------------------ */

/** Any stored or typed amount (string, number, Decimal128) as a Decimal; blank or unreadable = 0. */
export function headAmount(v: unknown): Decimal {
  if (v === null || v === undefined || v === "") return new Decimal(0);
  try {
    return new Decimal(String(v));
  } catch {
    return new Decimal(0);
  }
}

/**
 * Added heads as typed or stored, tidied: codes upper-cased, one row per code
 * (amounts of a repeated code added), zero amounts left out, sorted by code.
 */
export function normalizeExtraHeads(rows: unknown): ExtraHeadAmount[] {
  if (!Array.isArray(rows)) return [];
  const by = new Map<string, Decimal>();
  for (const r of rows as { code?: unknown; amount?: unknown }[]) {
    const code = String(r?.code ?? "").trim().toUpperCase();
    if (!code) continue;
    by.set(code, (by.get(code) ?? new Decimal(0)).plus(headAmount(r?.amount)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  }
  return [...by]
    .filter(([, amount]) => !amount.isZero())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, amount]) => ({ code, amount }));
}

/** Comparable text of a set of added heads: "DA:1000.00|MED:500.00" ("" = none). */
export function extraHeadsKey(rows: unknown): string {
  return normalizeExtraHeads(rows)
    .map((h) => `${h.code}:${h.amount.toFixed(2)}`)
    .join("|");
}

/** The amount of one added head (0 when the set doesn't have it). */
export function extraHeadAmount(rows: unknown, code: string): Decimal {
  return normalizeExtraHeads(rows).find((h) => h.code === code)?.amount ?? new Decimal(0);
}

/** Monthly gross of a salary: the five built-in heads plus the added ones. */
export function structureGross(s: Partial<Record<HeadField, unknown>> & { extraHeads?: unknown }): Decimal {
  const fixed = HEAD_FIELDS.reduce((t, f) => t.plus(headAmount(s?.[f])), new Decimal(0));
  return normalizeExtraHeads(s?.extraHeads).reduce((t, h) => t.plus(h.amount), fixed);
}
