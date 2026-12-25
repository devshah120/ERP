import Decimal from "decimal.js";

/*
 * Income tax on salary for one financial year (April–March), the way an
 * employer works out TDS: pure, no database. Covers both regimes with their
 * slabs, the standard deduction, the rebate (with marginal relief), the
 * surcharge (with marginal relief) and the 4% health & education cess.
 * Ages 60+ (higher old-regime exemption limits) are not modelled.
 *
 * Tax year 2026-27 onwards falls under the Income-tax Act, 2025; the rates
 * and limits for salary stayed as in FY 2025-26.
 */

export type TaxRegime = "NEW" | "OLD";

const ZERO = new Decimal(0);
const dec = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
/** Rounded to the nearest ₹10 (taxable income and the tax payable both are). */
const nearestTen = (v: Decimal) => v.dividedBy(10).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(10);

interface Slab {
  /** Upper limit of the slab; null = no limit. */
  upTo: number | null;
  /** Percent. */
  rate: number;
}

export interface RegimeRules {
  slabs: Slab[];
  standardDeduction: number;
  /** Rebate (s. 87A): income up to `rebateLimit` pays at most `rebateMax` less. */
  rebateLimit: number;
  rebateMax: number;
  /** Marginal relief on the rebate just above `rebateLimit`: new regime only (s. 87A proviso; s. 156 of the 2025 Act). The old regime loses the whole rebate above it. */
  rebateMarginalRelief: boolean;
  /** Highest surcharge rate the regime charges. */
  surchargeCap: number;
  /** Professional tax is deductible (s. 16(iii)) only under the old regime. */
  ptDeductible: boolean;
}

/** The rules of a regime for the financial year starting in April of `fy`. */
export function regimeRules(fy: number, regime: TaxRegime): RegimeRules {
  if (regime === "OLD") {
    return {
      slabs: [
        { upTo: 250000, rate: 0 },
        { upTo: 500000, rate: 5 },
        { upTo: 1000000, rate: 20 },
        { upTo: null, rate: 30 },
      ],
      standardDeduction: 50000,
      rebateLimit: 500000,
      rebateMax: 12500,
      rebateMarginalRelief: false,
      surchargeCap: 37,
      ptDeductible: true,
    };
  }
  if (fy >= 2025) {
    return {
      slabs: [
        { upTo: 400000, rate: 0 },
        { upTo: 800000, rate: 5 },
        { upTo: 1200000, rate: 10 },
        { upTo: 1600000, rate: 15 },
        { upTo: 2000000, rate: 20 },
        { upTo: 2400000, rate: 25 },
        { upTo: null, rate: 30 },
      ],
      standardDeduction: 75000,
      rebateLimit: 1200000,
      rebateMax: 60000,
      rebateMarginalRelief: true,
      surchargeCap: 25,
      ptDeductible: false,
    };
  }
  if (fy === 2024) {
    return {
      slabs: [
        { upTo: 300000, rate: 0 },
        { upTo: 700000, rate: 5 },
        { upTo: 1000000, rate: 10 },
        { upTo: 1200000, rate: 15 },
        { upTo: 1500000, rate: 20 },
        { upTo: null, rate: 30 },
      ],
      standardDeduction: 75000,
      rebateLimit: 700000,
      rebateMax: 25000,
      rebateMarginalRelief: true,
      surchargeCap: 25,
      ptDeductible: false,
    };
  }
  return {
    slabs: [
      { upTo: 300000, rate: 0 },
      { upTo: 600000, rate: 5 },
      { upTo: 900000, rate: 10 },
      { upTo: 1200000, rate: 15 },
      { upTo: 1500000, rate: 20 },
      { upTo: null, rate: 30 },
    ],
    standardDeduction: 50000,
    rebateLimit: 700000,
    rebateMax: 25000,
    rebateMarginalRelief: true,
    surchargeCap: 25,
    ptDeductible: false,
  };
}

/** Tax on an income by the slabs, before rebate, surcharge and cess. */
export function slabTax(income: Decimal, slabs: Slab[]): Decimal {
  let tax = ZERO;
  let from = ZERO;
  for (const s of slabs) {
    if (income.lte(from)) break;
    const top = s.upTo === null ? income : Decimal.min(income, s.upTo);
    tax = tax.plus(top.minus(from).times(s.rate).dividedBy(100));
    if (s.upTo === null) break;
    from = new Decimal(s.upTo);
  }
  return tax;
}

const SURCHARGE = [
  { over: 50000000, rate: 37 },
  { over: 20000000, rate: 25 },
  { over: 10000000, rate: 15 },
  { over: 5000000, rate: 10 },
];

/** Tax after the rebate. New regime: just above the limit the tax can't exceed the income above it (marginal relief). Old regime: no rebate at all above the limit. */
function afterRebate(income: Decimal, tax: Decimal, r: RegimeRules): { tax: Decimal; rebate: Decimal } {
  if (income.lte(r.rebateLimit)) {
    const rebate = Decimal.min(tax, r.rebateMax);
    return { tax: tax.minus(rebate), rebate };
  }
  if (!r.rebateMarginalRelief) return { tax, rebate: ZERO };
  const excess = income.minus(r.rebateLimit);
  if (tax.gt(excess)) return { tax: excess, rebate: tax.minus(excess) };
  return { tax, rebate: ZERO };
}

/** Surcharge with marginal relief: crossing a threshold can't cost more than the income above it. */
function surchargeOn(income: Decimal, tax: Decimal, r: RegimeRules): Decimal {
  const band = SURCHARGE.find((s) => income.gt(s.over));
  if (!band) return ZERO;
  const rate = Math.min(band.rate, r.surchargeCap);
  const surcharge = tax.times(rate).dividedBy(100);
  // What the tax (with the lower band's surcharge) would be exactly at the threshold.
  const lower = SURCHARGE.find((s) => s.over < band.over);
  const atThreshold = slabTax(new Decimal(band.over), r.slabs);
  const thresholdTotal = atThreshold.plus(lower ? atThreshold.times(Math.min(lower.rate, r.surchargeCap)).dividedBy(100) : ZERO);
  const ceiling = thresholdTotal.plus(income.minus(band.over));
  return Decimal.max(ZERO, Decimal.min(surcharge, ceiling.minus(tax)));
}

export interface TaxInput {
  /** Financial year, by the year it starts in. */
  fy: number;
  regime: TaxRegime;
  /** Salary for the year from this employer (actual + projected). */
  gross: Decimal.Value;
  basic: Decimal.Value;
  hra: Decimal.Value;
  professionalTax: Decimal.Value;
  /** Employee's PF for the year; counts in 80C under the old regime. */
  employeePf: Decimal.Value;
  /** Declared (whole-year) figures; any may be left out. */
  declaration?: Partial<Record<DeclarationField, Decimal.Value>> & { metroCity?: boolean };
}

export const DECLARATION_FIELDS = [
  "rentPaid",
  "sec80C",
  "sec80CCD1B",
  "sec80D",
  "sec80E",
  "sec80G",
  "sec80TTA",
  "homeLoanInterest",
  "otherDeductions",
  "otherIncome",
  "previousEmployerSalary",
  "previousEmployerTds",
] as const;
export type DeclarationField = (typeof DECLARATION_FIELDS)[number];

export const LIMITS = { sec80C: 150000, sec80CCD1B: 50000, sec80D: 100000, sec80TTA: 10000, homeLoanInterest: 200000 } as const;

export interface TaxResult {
  regime: TaxRegime;
  grossSalary: Decimal;
  hraExemption: Decimal;
  standardDeduction: Decimal;
  professionalTax: Decimal;
  incomeFromSalary: Decimal;
  homeLoanInterest: Decimal;
  otherIncome: Decimal;
  grossTotalIncome: Decimal;
  /** Chapter VI-A, after the caps. */
  deductions: { sec80C: Decimal; sec80CCD1B: Decimal; sec80D: Decimal; sec80E: Decimal; sec80G: Decimal; sec80TTA: Decimal; other: Decimal; total: Decimal };
  taxableIncome: Decimal;
  taxOnIncome: Decimal;
  rebate: Decimal;
  surcharge: Decimal;
  cess: Decimal;
  /** Tax for the year, rounded to ₹10. */
  totalTax: Decimal;
}

/** HRA exempt under the old regime: the least of HRA received, rent less 10% of basic, and 50% (metro) / 40% of basic. */
export function hraExemption(hra: Decimal, basic: Decimal, rentPaid: Decimal, metro: boolean): Decimal {
  if (hra.lte(0) || rentPaid.lte(0)) return ZERO;
  const rentLess = Decimal.max(ZERO, rentPaid.minus(basic.times("0.1")));
  const share = basic.times(metro ? "0.5" : "0.4");
  return Decimal.min(hra, rentLess, share);
}

/** The year's tax under one regime. Money figures are rounded to the rupee; taxable income and the tax to ₹10. */
export function computeIncomeTax(input: TaxInput): TaxResult {
  const r = regimeRules(input.fy, input.regime);
  const old = input.regime === "OLD";
  const dl = input.declaration ?? {};
  const v = (k: DeclarationField) => dec(dl[k]);

  const grossSalary = dec(input.gross).plus(v("previousEmployerSalary"));
  const hra = old ? hraExemption(dec(input.hra), dec(input.basic), v("rentPaid"), Boolean(dl.metroCity)) : ZERO;
  const afterHra = Decimal.max(ZERO, grossSalary.minus(hra));
  const standardDeduction = Decimal.min(afterHra, r.standardDeduction);
  const professionalTax = r.ptDeductible ? Decimal.min(dec(input.professionalTax), 5000) : ZERO;
  const incomeFromSalary = Decimal.max(ZERO, afterHra.minus(standardDeduction).minus(professionalTax));
  const homeLoanInterest = old ? Decimal.min(v("homeLoanInterest"), LIMITS.homeLoanInterest) : ZERO;
  const otherIncome = v("otherIncome");
  const grossTotalIncome = Decimal.max(ZERO, incomeFromSalary.minus(homeLoanInterest).plus(otherIncome));

  const cap = (x: Decimal, limit: number) => Decimal.min(x, limit);
  const deductions = old
    ? {
        sec80C: cap(v("sec80C").plus(dec(input.employeePf)), LIMITS.sec80C),
        sec80CCD1B: cap(v("sec80CCD1B"), LIMITS.sec80CCD1B),
        sec80D: cap(v("sec80D"), LIMITS.sec80D),
        sec80E: v("sec80E"),
        sec80G: v("sec80G"),
        sec80TTA: cap(v("sec80TTA"), LIMITS.sec80TTA),
        other: v("otherDeductions"),
      }
    : { sec80C: ZERO, sec80CCD1B: ZERO, sec80D: ZERO, sec80E: ZERO, sec80G: ZERO, sec80TTA: ZERO, other: ZERO };
  const deductionTotal = Decimal.min(
    grossTotalIncome,
    Object.values(deductions).reduce((t, x) => t.plus(x), ZERO)
  );

  const taxableIncome = nearestTen(Decimal.max(ZERO, grossTotalIncome.minus(deductionTotal)));
  const taxOnIncome = slabTax(taxableIncome, r.slabs);
  const { tax: afterRebateTax, rebate } = afterRebate(taxableIncome, taxOnIncome, r);
  const surcharge = surchargeOn(taxableIncome, afterRebateTax, r);
  const cess = afterRebateTax.plus(surcharge).times("0.04");
  const totalTax = nearestTen(afterRebateTax.plus(surcharge).plus(cess));
  const rupee = (x: Decimal) => x.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

  return {
    regime: input.regime,
    grossSalary: rupee(grossSalary),
    hraExemption: rupee(hra),
    standardDeduction: rupee(standardDeduction),
    professionalTax: rupee(professionalTax),
    incomeFromSalary: rupee(incomeFromSalary),
    homeLoanInterest: rupee(homeLoanInterest),
    otherIncome: rupee(otherIncome),
    grossTotalIncome: rupee(grossTotalIncome),
    deductions: {
      sec80C: rupee(deductions.sec80C),
      sec80CCD1B: rupee(deductions.sec80CCD1B),
      sec80D: rupee(deductions.sec80D),
      sec80E: rupee(deductions.sec80E),
      sec80G: rupee(deductions.sec80G),
      sec80TTA: rupee(deductions.sec80TTA),
      other: rupee(deductions.other),
      total: rupee(deductionTotal),
    },
    taxableIncome,
    taxOnIncome: rupee(taxOnIncome),
    rebate: rupee(rebate),
    surcharge: rupee(surcharge),
    cess: rupee(cess),
    totalTax,
  };
}
