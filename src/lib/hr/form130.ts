import Decimal from "decimal.js";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { AuthContext } from "@/lib/auth/context";
import { amountInWords } from "@/lib/documents/numberToWords";
import { monthLabel } from "./common";
import { fyMonths, slipsBetween } from "./complianceReports";
import { establishmentOf } from "./establishment";
import { computeIncomeTax, DECLARATION_FIELDS, type TaxRegime, type TaxResult } from "./incomeTax";
import { inr, pdfText } from "./payslipPdf";
import type { Establishment } from "./registerPdf";
import { taxYear } from "./taxReports";

/*
 * The yearly certificate of tax deducted from salary: Form No. 130 under the
 * Income-tax Rules, 2026 from tax year 2026-27, Form No. 16 before it. One A4
 * page per employee: Part A (employer, employee, tax year, regime), Part B
 * (tax deducted and deposited quarter by quarter) and Part C (the
 * computation of income and tax), then the verification. Figures are what the
 * approved payslips paid in the year with the employee's tax declaration;
 * nothing is projected.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v ? String(v) : "0");
const lineAmount = (lines: { code?: string; amount?: unknown }[] | undefined, code: string) => (lines ?? []).filter((l) => l.code === code).reduce((t, l) => t.plus(d(l.amount)), ZERO);
/** The new Income-tax Act and its Form 130 apply from tax year 2026-27. */
export const FORM_130_FROM = 2026;

export interface TdsCertificate {
  employeeId: string;
  code: string;
  name: string;
  pan: string;
  designation: string;
  from: string;
  to: string;
  regime: TaxRegime;
  quarters: { quarter: string; paid: Decimal; deducted: Decimal }[];
  tax: TaxResult;
  previousTds: Decimal;
}

/** Each employee's certificate for a financial year, from the approved and paid payslips. */
export async function tdsCertificates(ctx: AuthContext, fy: number, codes?: Set<string>): Promise<TdsCertificate[]> {
  const start = new Date(Date.UTC(fy, 3, 1));
  const end = new Date(Date.UTC(fy + 1, 2, 31));
  const [rows, slips] = await Promise.all([taxYear(ctx, fy), slipsBetween(ctx.businessId, start, end, { status: { $in: ["APPROVED", "PAID"] } })]);
  const months = fyMonths(fy);
  const out: TdsCertificate[] = [];
  for (const r of rows) {
    if (codes && !codes.has(r.code)) continue;
    const mine = slips.filter((s) => String(s.employeeId) === r.id);
    if (mine.length === 0) continue;
    const quarters = ["Q1 (April–June)", "Q2 (July–September)", "Q3 (October–December)", "Q4 (January–March)"].map((quarter, q) => {
      const inQ = mine.filter((s) => months.slice(q * 3, q * 3 + 3).some((m) => m.year === s.year && m.month === s.month));
      return { quarter, paid: inQ.reduce((t, s) => t.plus(d(s.grossEarnings)), ZERO), deducted: inQ.reduce((t, s) => t.plus(lineAmount(s.deductions, "TDS")), ZERO) };
    });
    const sum = (f: (s: (typeof mine)[number]) => Decimal) => mine.reduce((t, s) => t.plus(f(s)), ZERO);
    const decl = r.declaration ? { ...Object.fromEntries(DECLARATION_FIELDS.map((f) => [f, String(r.declaration?.[f] ?? "0")])), metroCity: Boolean(r.declaration.metroCity) } : undefined;
    const tax = computeIncomeTax({
      fy,
      regime: r.regime,
      gross: sum((s) => d(s.grossEarnings)),
      basic: sum((s) => lineAmount(s.earnings, "BASIC")),
      hra: sum((s) => lineAmount(s.earnings, "HRA")),
      professionalTax: sum((s) => lineAmount(s.deductions, "PT")),
      employeePf: sum((s) => lineAmount(s.deductions, "PF")),
      declaration: decl,
    });
    const first = mine[0];
    const last = mine[mine.length - 1];
    out.push({
      employeeId: r.id,
      code: r.code,
      name: r.name,
      pan: r.pan,
      designation: last.employee?.designation ?? "",
      from: monthLabel(first.month, first.year),
      to: monthLabel(last.month, last.year),
      regime: r.regime,
      quarters,
      tax,
      previousTds: d(r.declaration?.previousEmployerTds),
    });
  }
  return out;
}

const M = 34;
const W = 595;
const H = 842;
const INK = rgb(0.05, 0.07, 0.12);
const MUTED = rgb(0.35, 0.4, 0.48);
const RULE = rgb(0.45, 0.48, 0.55);
const SHADE = rgb(0.92, 0.94, 0.96);
const rs = (v: Decimal) => inr(v.toFixed(2));

/** The certificates as one PDF, a page each. */
export async function renderTdsCertificatesPdf(certs: TdsCertificate[], fy: number, est: Establishment): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const newForm = fy >= FORM_130_FROM;
  const year = `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
  doc.setTitle(pdfText(`${newForm ? "Form 130" : "Form 16"} ${year}`));
  const usable = W - 2 * M;

  const text = (page: PDFPage, s: string, x: number, y: number, size = 8, f: PDFFont = font, color = INK) => page.drawText(pdfText(s), { x, y, size, font: f, color });
  const right = (page: PDFPage, s: string, xRight: number, y: number, size = 8, f: PDFFont = font) => text(page, s, xRight - f.widthOfTextAtSize(pdfText(s), size), y, size, f);
  const centre = (page: PDFPage, s: string, y: number, size: number, f: PDFFont = bold) => text(page, s, (W - f.widthOfTextAtSize(pdfText(s), size)) / 2, y, size, f);
  const wrapped = (s: string, f: PDFFont, size: number, width: number) => {
    const out: string[] = [];
    let line = "";
    for (const w of pdfText(s).split(/\s+/)) {
      const next = line ? `${line} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > width && line) {
        out.push(line);
        line = w;
      } else line = next;
    }
    if (line) out.push(line);
    return out;
  };
  /** A ruled table: rows of cells, widths as fractions; the first row shaded when `head`. */
  const table = (page: PDFPage, y: number, widths: number[], rows: string[][], opts: { head?: boolean; numeric?: number[]; boldLast?: boolean } = {}) => {
    const ws = widths.map((w) => w * usable);
    rows.forEach((cells, ri) => {
      const isHead = opts.head && ri === 0;
      const f = isHead || (opts.boldLast && ri === rows.length - 1) ? bold : font;
      const lines = cells.map((c, ci) => wrapped(c, f, 7.5, ws[ci] - 6));
      const h = Math.max(...lines.map((l) => l.length)) * 9.5 + 5;
      if (isHead) page.drawRectangle({ x: M, y: y - h, width: usable, height: h, color: SHADE });
      page.drawRectangle({ x: M, y: y - h, width: usable, height: h, borderColor: RULE, borderWidth: 0.5 });
      let x = M;
      lines.forEach((ls, ci) => {
        ls.forEach((l, k) => {
          if (!isHead && opts.numeric?.includes(ci)) right(page, l, x + ws[ci] - 3, y - 9.5 - k * 9.5, 7.5, f);
          else text(page, l, x + 3, y - 9.5 - k * 9.5, 7.5, f);
        });
        if (ci > 0) page.drawLine({ start: { x, y }, end: { x, y: y - h }, thickness: 0.5, color: RULE });
        x += ws[ci];
      });
      y -= h;
    });
    return y;
  };

  for (const c of certs) {
    const page = doc.addPage([W, H]);
    let y = H - M;
    centre(page, newForm ? "FORM NO. 130" : "FORM NO. 16", y - 12, 13);
    y -= 26;
    const subtitle = newForm
      ? "Certificate of tax deducted at source on income chargeable under the head \"Salaries\" (Income-tax Act, 2025 and Income-tax Rules, 2026)"
      : "Certificate under section 203 of the Income-tax Act, 1961 for tax deducted at source on salary";
    for (const l of wrapped(subtitle, font, 8, usable)) {
      centre(page, l, y - 8, 8, font);
      y -= 11;
    }
    y -= 6;

    text(page, "PART A", M, y - 9, 9, bold);
    y -= 14;
    y = table(page, y, [0.5, 0.5], [
      ["Name and address of the employer", "Name and designation of the employee"],
      [`${est.name}\n${est.address}`.replace(/\n/g, ", "), `${c.name} (${c.code})${c.designation ? `, ${c.designation}` : ""}`],
    ], { head: true });
    y = table(page, y, [0.25, 0.25, 0.25, 0.25], [
      ["PAN of the deductor", "TAN of the deductor", "PAN of the employee", newForm ? "Tax year" : "Assessment year"],
      [est.pan || "-", est.tan || "-", c.pan || "PAN NOT AVAILABLE", newForm ? year : `${fy + 1}-${String((fy + 2) % 100).padStart(2, "0")}`],
    ], { head: true });
    y = table(page, y, [0.25, 0.25, 0.5], [
      ["Period with the employer: from", "To", "Tax regime"],
      [c.from, c.to, c.regime === "NEW" ? "New regime (default)" : "Old regime (opted out of the new regime)"],
    ], { head: true });
    y -= 10;

    text(page, `PART B  Summary of amount paid / credited and tax deducted at source`, M, y - 9, 9, bold);
    y -= 14;
    const totalPaid = c.quarters.reduce((t, q) => t.plus(q.paid), ZERO);
    const totalTds = c.quarters.reduce((t, q) => t.plus(q.deducted), ZERO);
    y = table(
      page,
      y,
      [0.26, 0.26, 0.16, 0.16, 0.16],
      [
        ["Quarter", `Receipt no. of the quarterly statement (${newForm ? "Form 138" : "Form 24Q"})`, "Amount paid / credited", "Tax deducted", "Tax deposited / remitted"],
        ...c.quarters.map((q) => [q.quarter, "", rs(q.paid), rs(q.deducted), rs(q.deducted)]),
        ["Total", "", rs(totalPaid), rs(totalTds), rs(totalTds)],
      ],
      { head: true, numeric: [2, 3, 4], boldLast: true }
    );
    y -= 10;

    text(page, "PART C  Details of salary paid and tax deducted", M, y - 9, 9, bold);
    y -= 14;
    const t = c.tax;
    const balance = t.grossSalary.minus(t.hraExemption);
    const payable = t.totalTax;
    const net = payable.minus(totalTds).minus(c.previousTds);
    y = table(
      page,
      y,
      [0.07, 0.68, 0.25],
      [
        ["", "Particulars", "Amount (Rs.)"],
        ["1", "Gross salary (salary, perquisites and profits in lieu of salary)", rs(t.grossSalary)],
        ["2", "Less: allowances exempt (house rent allowance)", rs(t.hraExemption)],
        ["3", "Balance (1 - 2)", rs(balance)],
        ["4", "Less: standard deduction", rs(t.standardDeduction)],
        ["5", "Less: tax on employment (professional tax)", rs(t.professionalTax)],
        ["6", "Income chargeable under the head \"Salaries\" (3 - 4 - 5)", rs(t.incomeFromSalary)],
        ["7", "Add: any other income reported by the employee / less: interest on housing loan", rs(t.otherIncome.minus(t.homeLoanInterest))],
        ["8", "Gross total income (6 + 7)", rs(t.grossTotalIncome)],
        ["9", `Deductions (investments, insurance, NPS and others${c.regime === "NEW" ? "; mostly not allowed under the new regime" : ""})`, rs(t.deductions.total)],
        ["10", "Total taxable income (8 - 9)", rs(t.taxableIncome)],
        ["11", "Tax on total income", rs(t.taxOnIncome)],
        ["12", "Less: rebate", rs(t.rebate)],
        ["13", "Add: surcharge and health & education cess @ 4%", rs(t.surcharge.plus(t.cess))],
        ["14", "Tax payable", rs(payable)],
        ["15", `Less: tax deducted at source${c.previousTds.gt(0) ? " (including previous employer)" : ""}`, rs(totalTds.plus(c.previousTds))],
        ["16", net.gte(0) ? "Tax still payable" : "Tax refundable", rs(net.abs())],
      ],
      { head: true, numeric: [2] }
    );
    y -= 12;

    text(page, "Verification", M, y - 9, 9, bold);
    y -= 14;
    const words = amountInWords(totalTds.toFixed(2));
    const verification = `I, ${est.signatory || "____________________"}, working in the capacity of ${est.signatoryDesignation || "____________________"}, do hereby certify that a sum of Rs. ${rs(totalTds)} (${words}) has been deducted and deposited to the credit of the Central Government. I further certify that the information given above is true, complete and correct and is based on the books of account, documents, statements of tax deducted at source, tax deposited and other available records.`;
    for (const l of wrapped(verification, font, 8, usable)) {
      text(page, l, M, y - 8, 8);
      y -= 11;
    }
    y -= 26;
    text(page, `Place: ${est.location || "____________"}`, M, y, 8);
    text(page, "Date: ____________", M, y - 13, 8);
    page.drawLine({ start: { x: W - M - 190, y: y + 6 }, end: { x: W - M, y: y + 6 }, thickness: 0.5, color: INK });
    text(page, "Signature of the person responsible for deduction of tax", W - M - 190, y - 4, 7.5);
    text(page, `Full name: ${est.signatory || ""}`, W - M - 190, y - 15, 7.5);
    text(page, `Designation: ${est.signatoryDesignation || ""}`, W - M - 190, y - 26, 7.5);
    text(page, "Receipt numbers of the quarterly statements are filled in from the TRACES acknowledgements. Tax deposited is shown as deducted; match it with the challans before issuing.", M, M - 8, 6.5, font, MUTED);
  }
  if (certs.length === 0) {
    const page = doc.addPage([W, H]);
    centre(page, "No approved payslip in this year.", H / 2, 10, font);
  }
  return doc.save();
}

/** Form 130 / Form 16 for the employees of a report view (their codes), or everyone. */
export async function tdsCertificatesPdf(ctx: AuthContext, fy: number, codes?: Set<string>): Promise<Uint8Array> {
  const [certs, est] = await Promise.all([tdsCertificates(ctx, fy, codes), establishmentOf(ctx.businessId)]);
  return renderTdsCertificatesPdf(certs, fy, est);
}
