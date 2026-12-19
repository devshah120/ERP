/*
 * How each compliance report prints as a statutory register or form (the PDF
 * from /api/hr/reports/<key>?format=pdf, src/lib/hr/registerPdf.ts): form
 * number, title, the law it is kept under, which establishment details go in
 * its heading, the rules printed under it and who signs. A report without an
 * entry still prints, under its own title, with the usual heading.
 *
 * Kept free of server imports so the report screen can read it too.
 */

/** Establishment details a register's heading can show (Payroll Settings → Establishment details). */
export type EstablishmentField = "lin" | "registration" | "principal" | "location" | "pf" | "esic" | "pan" | "tan" | "nature";

export interface RegisterFormat {
  /** "Form IV", "Form 12"; blank for a register the rules don't number. */
  form?: string;
  title: string;
  /** "[See rule 34(1)]  The Code on Wages (Central) Rules, 2026". */
  law?: string;
  /** What the period line is called: "Wage period", "Year", "Accounting year". */
  periodLabel?: string;
  header?: EstablishmentField[];
  /** Rules printed under the table. */
  notes?: string[];
  /** Signature boxes at the foot; default: the employer / authorised signatory. */
  signatures?: string[];
  /** Text of the single row an empty register gets. */
  nil?: string;
  /** Narrow registers print upright. */
  portrait?: boolean;
  /** Print the column numbers (1, 2, 3 …) under the headings, as the forms do. */
  numbered?: boolean;
}

const CODE = "The Code on Wages, 2019 and the Code on Wages (Central) Rules, 2026";
const OSH = "The Occupational Safety, Health and Working Conditions Code, 2020";
const FACTORIES = "The Factories Act, 1948 and the State Factories Rules";
const EPF = "The Employees' Provident Funds & Miscellaneous Provisions Act, 1952";
const ESI = "The Employees' State Insurance Act, 1948";
const BONUS = "The Payment of Bonus Act, 1965 / Code on Wages, 2019";
const BASIC_HEADER: EstablishmentField[] = ["lin", "registration", "principal", "location"];
const EMPLOYER = "Signature of employer / authorised signatory";

export const REGISTER_FORMATS: Record<string, RegisterFormat> = {
  /* ---------------- General registers (Code on Wages) ---------------- */
  "wage-employee-register": {
    form: "Form A",
    title: "Employee Register",
    law: `[See section 50]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
  },
  "wages-register": {
    form: "Form B",
    title: "Register of Wages",
    law: `[See sections 15 to 17 and 50]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
    notes: ["Wages are paid not later than the 7th day after the wage period (Sec. 17).", "Total deductions do not exceed 50% of wages (Sec. 18)."],
  },
  "deduction-register": {
    form: "Form C",
    title: "Register of Loans / Recoveries and Deductions",
    law: `[See sections 18 to 21]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
    notes: ["Total deductions in a wage period may not exceed 50% of the wages (Sec. 18(2)).", "Fines may not exceed 3% of the wages of the wage period (Sec. 19(3))."],
  },
  "muster-roll": {
    form: "Form D",
    title: "Muster Roll / Attendance Register",
    law: `${CODE} / ${OSH}`,
    periodLabel: "For the month of",
    header: BASIC_HEADER,
    notes: ["P present, A absent, HD half day (HD1 / HD2: first / second half worked), L paid leave, LOP leave without pay, OD on duty, WO weekly off, H holiday, - working day not marked (paid as present), x not on the rolls."],
  },
  "fines-register": {
    title: "Register of Fines and Deductions",
    law: `[See section 19]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
    nil: "NIL: no fine was imposed in this period.",
    notes: [
      "A fine is imposed only for an act or omission in the list of acts and omissions approved by the appropriate Government and displayed at the workplace.",
      "No fine before the employee has been given an opportunity of showing cause against it. Fines in a wage period may not exceed 3% of the wages payable for it.",
      "No fine is imposed on an employee under 15 years of age, recovered in instalments or after 90 days from the act or omission.",
      "Fines realised are credited to a fund used only for the benefit of the employees.",
    ],
    signatures: ["Prepared by", "Verified by", EMPLOYER],
  },
  "damage-loss-register": {
    title: "Register of Deductions for Damage or Loss",
    law: `[See sections 18 and 21]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
    nil: "NIL: no deduction for damage or loss in this period.",
    notes: [
      "A deduction for damage to or loss of goods expressly entrusted to the employee, or for loss of money they are required to account for, only where it is directly attributable to their neglect or default.",
      "No deduction before the employee has been given an opportunity of showing cause; the amount may not exceed the damage or loss caused.",
      "With all other deductions it may not exceed 50% of the wages of a wage period; recover the balance in instalments.",
    ],
    signatures: ["Prepared by", "Verified by", EMPLOYER],
  },
  "advance-register": {
    form: "Form IV",
    title: "Register of Advances",
    law: `[See rule 34(1)]  ${CODE}`,
    periodLabel: "Period",
    header: BASIC_HEADER,
    numbered: true,
    nil: "NIL: no advance was given or outstanding in this period.",
    notes: ["Advances are recovered in instalments; with all other deductions a wage period's recovery may not exceed 50% of the wages (Sec. 18)."],
    signatures: ["Prepared by", "Verified by", EMPLOYER],
  },
  "overtime-register": {
    title: "Register of Overtime",
    law: `[See section 14]  ${CODE}`,
    periodLabel: "Wage period",
    header: BASIC_HEADER,
    numbered: true,
    nil: "NIL: no overtime was worked in this period.",
    notes: ["Overtime is paid at not less than twice the normal rate of wages (Sec. 14)."],
  },
  "wage-code-check": { title: "Code on Wages Compliance Check", law: CODE, periodLabel: "Wage period", header: ["lin"] },

  /* ---------------- Factories Act ---------------- */
  "form-10": { form: "Form 10", title: "Overtime Muster Roll for Exempted Workers", law: FACTORIES, periodLabel: "Month", header: ["registration", "location"], numbered: true },
  "form-12": {
    form: "Form 12",
    title: "Register of Adult Workers",
    law: `[See section 62 and rule 93]  ${FACTORIES}`,
    periodLabel: "As on",
    header: ["registration", "lin", "location"],
    numbered: true,
    notes: ["The register is kept up to date and produced to the Inspector on demand. A worker under 18 is entered only with a certificate of fitness."],
    signatures: ["Signature of manager / occupier"],
  },
  "form-15": {
    form: "Form 15",
    title: "Register of Leave with Wages",
    law: `[See section 79 and rule 108]  ${FACTORIES} (Form 18 & 19 / Form XX under other State Rules)`,
    periodLabel: "Calendar year",
    header: ["registration", "lin", "location"],
    numbered: true,
    notes: [
      "A worker who has worked 240 days or more in a calendar year earns one day of leave for every 20 days worked in that year (Sec. 79).",
      "Lay-off days, maternity leave up to 12 weeks and leave enjoyed count as days worked for the 240 days.",
      "Leave not taken is carried forward, up to 30 days; leave refused is added to next year's balance without limit.",
    ],
    signatures: ["Signature of manager / occupier"],
  },
  "form-16-leave-book": { form: "Form 16", title: "Leave Book", law: FACTORIES, periodLabel: "Calendar year", header: ["registration"], portrait: false },

  /* ---------------- Bonus ---------------- */
  "bonus-register": {
    title: "Register of Bonus Paid",
    law: `[Form C]  ${BONUS}`,
    periodLabel: "Accounting year",
    header: ["lin", "registration", "location"],
    numbered: true,
    notes: [
      "Bonus is payable to an employee drawing wages up to ₹21,000 a month who has worked at least 30 days in the accounting year; it is computed on wages up to ₹7,000 (or the minimum wage, if higher).",
      "Minimum bonus 8.33%, maximum 20% of wages; paid within 8 months of the close of the accounting year.",
      "Puja / customary bonus and interim bonus paid during the year are deducted from the bonus payable.",
    ],
    signatures: ["Prepared by", "Verified by", EMPLOYER],
  },

  /* ---------------- PF ---------------- */
  "pf-statement": { title: "PF Electronic Challan cum Return (ECR) Statement", law: EPF, periodLabel: "Wage month", header: ["pf"] },
  "pf-kyc": { title: "PF Number & KYC Report", law: EPF, periodLabel: "As on", header: ["pf"] },
  "pf-coverage": { title: "PF Covered / Exempted Summary", law: EPF, periodLabel: "Wage month", header: ["pf"] },
  "pf-left-employees": { title: "PF Report: Left Employees", law: EPF, periodLabel: "Month", header: ["pf"] },
  "pf-form-2": { form: "Form 2 (Revised)", title: "Nomination and Declaration Form", law: `[Paragraphs 33 and 61]  ${EPF}`, periodLabel: "As on", header: ["pf"] },
  "pf-form-5": { form: "Form 5", title: "Return of Employees Qualifying for Membership", law: `[Paragraph 36(2)(a)]  ${EPF}`, periodLabel: "Month", header: ["pf"], numbered: true },
  "pf-form-10c": { form: "Form 10C", title: "Pension Withdrawal Benefit / Scheme Certificate", law: EPF, periodLabel: "Period", header: ["pf"] },
  "pf-form-19": { form: "Form 19", title: "Final Settlement of Provident Fund", law: EPF, periodLabel: "Period", header: ["pf"] },
  "pf-ledger": { form: "Form 3A", title: "Member's Annual Contribution Card", law: `[Paragraphs 35 and 42]  ${EPF}`, periodLabel: "Financial year", header: ["pf"] },
  "pf-summary": { title: "Company PF Summary (Monthly Challans)", law: EPF, periodLabel: "Financial year", header: ["pf"] },
  "pf-form-6a": { form: "Form 6A", title: "Consolidated Annual Contribution Statement", law: `[Paragraph 43]  ${EPF}`, periodLabel: "Currency period", header: ["pf", "nature"], numbered: true, signatures: ["Signature of employer (with office seal)"] },

  /* ---------------- ESI ---------------- */
  "esi-statement": { title: "ESIC Monthly Contribution Return", law: ESI, periodLabel: "Contribution month", header: ["esic"] },
  "esic-register": { form: "Form 7", title: "Register of Employees (ESI)", law: `[Regulation 32]  ${ESI}`, periodLabel: "As on", header: ["esic"], numbered: true },
  "esi-company-summary": { title: "Company ESI Summary (Monthwise)", law: ESI, periodLabel: "Period", header: ["esic"] },
  "esi-coverage": { title: "ESI Number & Covered / Exempted Report", law: ESI, periodLabel: "Wage month", header: ["esic"] },
  "esi-form-5": {
    form: "Form 5",
    title: "Return of Contributions",
    law: `[Regulation 26]  ${ESI}`,
    periodLabel: "Contribution period",
    header: ["esic", "nature"],
    numbered: true,
    signatures: ["Signature of employer"],
  },

  /* ---------------- PT ---------------- */
  "pt-return": { form: "Form 5", title: "Professional Tax Return", periodLabel: "Month", header: ["registration"] },
  "pt-summary": { title: "Professional Tax Summary (Monthwise)", periodLabel: "Period", header: ["registration"] },

  /* ---------------- Income tax ---------------- */
  "form-16": { form: "Form 130 / Form 16", title: "Certificate of Tax Deducted at Source on Salary", periodLabel: "Tax year" },
  "form-24q": { form: "Form 24Q", title: "Quarterly Statement of TDS from Salaries", law: "Income-tax Act, 1961 / Income-tax Act, 2025", periodLabel: "Financial year", header: ["tan", "pan"] },
};

/** The register heading of a report, falling back to its own title. */
export function registerFormat(key: string, title: string): RegisterFormat {
  return REGISTER_FORMATS[key] ?? { title };
}
