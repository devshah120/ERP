import Decimal from "decimal.js";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import type { Establishment } from "./registerPdf";

/*
 * Salary slips as real PDF files (one A4 page per payslip), for download by
 * HR and employees and for a whole payroll run at once, in the layout of the
 * wage slip (Form XVI) under the Code on Wages: establishment, employee and
 * wage period details, earnings and deductions under the form's heads, net
 * wages in words and the signatures.
 */

interface Line {
  code: string;
  label: string;
  amount: string;
}

export interface PayslipPrintData {
  period: string;
  status: string;
  employee: {
    code: string;
    name: string;
    department?: string;
    designation?: string;
    dateOfJoining?: string | Date | null;
    panNumber?: string;
    uanNumber?: string;
    esiNumber?: string;
    bankName?: string;
    bankAccountNumber?: string;
    paymentMode?: string;
  };
  daysInMonth: number;
  payableDays: number;
  lopDays: number;
  presentDays: number;
  paidLeaveDays: number;
  holidays: number;
  weeklyOffs: number;
  earnings: Line[];
  deductions: Line[];
  employerContributions: Line[];
  grossEarnings: string;
  reimbursements: string;
  totalDeductions: string;
  netPay: string;
  netPayInWords: string;
  salaryRevisedOn?: string[];
  leaveDetails?: { code: string; name: string; opening: number | null; credited: number | null; availed: number; balance: number | null }[];
  business: { name: string; tradeName: string; address: string };
}

const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 36;
const LOGO_BOX = { w: 110, h: 54 };
const INK = rgb(0.11, 0.13, 0.17);
const MUTED = rgb(0.42, 0.45, 0.5);
const WHITE = rgb(1, 1, 1);
// The app's brand blue (globals.css --accent, --accent-active, --accent-soft).
const ACCENT = rgb(0.039, 0.482, 0.749);
const ACCENT_DARK = rgb(0.027, 0.337, 0.537);
const ACCENT_SOFT = rgb(0.906, 0.953, 0.984);
const GRID = rgb(0.55, 0.58, 0.64);
const SHADE = rgb(0.94, 0.95, 0.97);

/** Standard PDF fonts only speak WinAnsi; keep text printable. */
export function pdfText(s: unknown): string {
  return String(s ?? "")
    .replace(/₹/g, "Rs.")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/•/g, "*")
    .replace(/[^\x20-\x7e]/g, "?");
}

/** Indian digit grouping (12,34,567.89) on the decimal string, never via floating point. */
export function inr(value: string): string {
  const [whole, fraction] = new Decimal(value || "0").toFixed(2).split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${negative ? "-" : ""}${grouped}.${fraction}`;
}

function fmtDay(v: string | Date | null | undefined): string {
  if (!v) return "-";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = pdfText(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = w;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

type Color = ReturnType<typeof rgb>;
interface TextOpts {
  bold?: boolean;
  color?: Color;
  /** Cut the text with "..." so it never runs past this width. */
  maxW?: number;
}

function drawPayslip(page: PDFPage, p: PayslipPrintData, f: Fonts, opts: PayslipPdfOptions, logo: PDFImage | null) {
  const W = A4.w - MARGIN * 2;
  const L = MARGIN;
  const R = A4.w - MARGIN;
  const fontOf = (bold?: boolean) => (bold ? f.bold : f.regular);
  const fit = (s: string, size: number, maxW: number, bold?: boolean) => {
    const font = fontOf(bold);
    let t = pdfText(s);
    if (font.widthOfTextAtSize(t, size) <= maxW) return t;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > maxW) t = t.slice(0, -1);
    return `${t.trimEnd()}...`;
  };
  const prepared = (s: string, size: number, o: TextOpts) => (o.maxW ? fit(s, size, o.maxW, o.bold) : pdfText(s));
  const text = (s: string, x: number, y: number, size = 9, o: TextOpts = {}) => page.drawText(prepared(s, size, o), { x, y, size, font: fontOf(o.bold), color: o.color ?? INK });
  const right = (s: string, xRight: number, y: number, size = 9, o: TextOpts = {}) => {
    const t = prepared(s, size, o);
    page.drawText(t, { x: xRight - fontOf(o.bold).widthOfTextAtSize(t, size), y, size, font: fontOf(o.bold), color: o.color ?? INK });
  };
  const center = (s: string, xMid: number, y: number, size = 9, o: TextOpts = {}) => {
    const t = prepared(s, size, o);
    page.drawText(t, { x: xMid - fontOf(o.bold).widthOfTextAtSize(t, size) / 2, y, size, font: fontOf(o.bold), color: o.color ?? INK });
  };
  const rule = (yy: number, x1 = L, x2 = R, t = 0.6) => page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: t, color: GRID });
  const est = opts.establishment;

  /* Heading: form number, title, rule */
  let y = A4.h - MARGIN;
  center("FORM XVI", A4.w / 2, y - 9, 9, { bold: true });
  center("WAGE SLIP", A4.w / 2, y - 25, 15, { bold: true, color: ACCENT });
  center("[See rule 34(2)]  The Code on Wages, 2019 and the Code on Wages (Central) Rules, 2026", A4.w / 2, y - 37, 7.5, { color: MUTED });
  y -= 48;

  /* Establishment: logo, name, address and registration numbers */
  const estTop = y;
  let textX = L + 8;
  let logoH = 0;
  if (logo) {
    const dims = logo.scale(Math.min(LOGO_BOX.w / logo.width, (LOGO_BOX.h - 8) / logo.height));
    page.drawImage(logo, { x: L + 8, y: estTop - 6 - dims.height, width: dims.width, height: dims.height });
    textX = L + 8 + dims.width + 12;
    logoH = dims.height + 12;
  }
  const name = est?.name || p.business.name || p.business.tradeName || "";
  const address = est?.address || p.business.address;
  let ty = estTop - 17;
  for (const l of wrap(name, f.bold, 12, R - textX - 8).slice(0, 2)) {
    text(l, textX, ty, 12, { bold: true });
    ty -= 14;
  }
  for (const l of wrap(address, f.regular, 8, R - textX - 8).slice(0, 2)) {
    text(l, textX, ty, 8, { color: MUTED });
    ty -= 10;
  }
  const ids = [est?.lin ? `LIN: ${est.lin}` : "", est?.registration ? `Registration no.: ${est.registration}` : "", est?.pf ? `PF code: ${est.pf}` : "", est?.esic ? `ESIC code: ${est.esic}` : ""].filter(Boolean).join("   ");
  if (ids) {
    text(ids, textX, ty, 7.5, { maxW: R - textX - 8 });
    ty -= 10;
  }
  y = Math.min(ty - 4, estTop - logoH);
  page.drawRectangle({ x: L, y, width: W, height: estTop - y, borderColor: GRID, borderWidth: 0.8 });

  /* Employee and wage period details: a ruled grid, label | value, two pairs a row */
  const masked = p.employee.bankAccountNumber ? `xxxx${p.employee.bankAccountNumber.slice(-4)}` : "-";
  const bankName = opts.showBankName === false ? "" : p.employee.bankName ?? "";
  const bank = (p.employee.paymentMode ?? "BANK") === "BANK" ? `${bankName} ${masked}`.trim() : p.employee.paymentMode === "CASH" ? "Cash" : p.employee.paymentMode === "CHEQUE" ? "Cheque" : p.employee.paymentMode ?? "";
  const extra = opts.employees?.get(p.employee.code);
  const meta: [string, string][] = [
    ["Name of employee", p.employee.name],
    ["Employee code", p.employee.code],
    ["Father's / husband's name", extra?.fatherName || "-"],
    ["Designation", p.employee.designation || "-"],
    ["Department", p.employee.department || "-"],
    ["Date of joining", fmtDay(p.employee.dateOfJoining)],
    ["UAN", p.employee.uanNumber || "-"],
    ["ESIC IP no.", p.employee.esiNumber || "-"],
    ["PAN", p.employee.panNumber || "-"],
    ["Bank account / mode", bank || "-"],
    ["Wage period", p.period],
    ["Days in the period", String(p.daysInMonth)],
    ["Days worked", String(p.presentDays)],
    ["Leave / holidays / off days", `${p.paidLeaveDays} / ${p.holidays} / ${p.weeklyOffs}`],
    ["Days paid", String(p.payableDays)],
    ["Loss of pay days", String(p.lopDays)],
  ];
  const rowH = 15;
  const colW = W / 2;
  const labelW = 118;
  const gridTop = y;
  for (let i = 0; i < meta.length; i += 2) {
    rule(y - rowH);
    for (let c = 0; c < 2; c++) {
      const item = meta[i + c];
      if (!item) continue;
      const x = L + c * colW;
      page.drawRectangle({ x, y: y - rowH, width: labelW, height: rowH, color: SHADE });
      text(item[0], x + 5, y - 10.5, 7.5, { color: MUTED, maxW: labelW - 8 });
      text(item[1], x + labelW + 5, y - 10.5, 8.5, { bold: item[0] === "Name of employee", maxW: colW - labelW - 10 });
    }
    y -= rowH;
  }
  page.drawRectangle({ x: L, y, width: W, height: gridTop - y, borderColor: GRID, borderWidth: 0.8 });
  page.drawLine({ start: { x: L + colW, y: gridTop }, end: { x: L + colW, y }, thickness: 0.6, color: GRID });
  [L + labelW, L + colW + labelW].forEach((x) => page.drawLine({ start: { x, y: gridTop }, end: { x, y }, thickness: 0.4, color: GRID }));
  y -= 12;

  /* Earnings and deductions in the form's heads */
  const is = (l: Line, re: RegExp) => re.test(l.code) || re.test(l.label);
  const sum = (ls: Line[]) => ls.reduce((t, l) => t.plus(l.amount || "0"), new Decimal(0));
  const taken = new Set<Line>();
  const pick = (ls: Line[], test: (l: Line) => boolean) => {
    const out = ls.filter((l) => !taken.has(l) && test(l));
    out.forEach((l) => taken.add(l));
    return out;
  };
  const basic = pick(p.earnings, (l) => l.code === "BASIC");
  const da = pick(p.earnings, (l) => l.code === "DA" || is(l, /dearness/i));
  const hra = pick(p.earnings, (l) => l.code === "HRA");
  const ot = pick(p.earnings, (l) => l.code === "OT" || is(l, /overtime/i));
  const reimb = pick(p.earnings, (l) => l.code === "REIMB");
  const otherEarn = pick(p.earnings, () => true);
  const epf = pick(p.deductions, (l) => l.code === "PF" || l.code === "VPF");
  const esi = pick(p.deductions, (l) => l.code === "ESI");
  const pt = pick(p.deductions, (l) => l.code === "PT");
  const lwf = pick(p.deductions, (l) => l.code === "LWF" || is(l, /labour welfare|\blwf\b/i));
  const tds = pick(p.deductions, (l) => l.code === "TDS");
  const adv = pick(p.deductions, (l) => l.code === "LOAN" || is(l, /advance|loan/i));
  const fines = pick(p.deductions, (l) => is(l, /fine|damage|loss/i));
  const otherDed = pick(p.deductions, () => true);
  const earnings: [string, Decimal][] = [
    ["Basic wages", sum(basic)],
    ["Dearness allowance", sum(da)],
    ["House rent allowance", sum(hra)],
    ["Overtime wages (at twice the ordinary rate)", sum(ot)],
    ["Other allowances", sum(otherEarn)],
    ...(reimb.length ? ([["Reimbursements", sum(reimb)]] as [string, Decimal][]) : []),
  ];
  const deductions: [string, Decimal][] = [
    ["Employees' provident fund", sum(epf)],
    ["Employees' state insurance", sum(esi)],
    ["Professional tax", sum(pt)],
    ["Labour welfare fund", sum(lwf)],
    ["Income tax (TDS)", sum(tds)],
    ["Advances / loans recovered", sum(adv)],
    ["Fines / deductions for damage or loss", sum(fines)],
    ["Other deductions", sum(otherDed)],
  ];
  const earningsTotal = new Decimal(p.grossEarnings || "0").plus(p.reimbursements || "0");
  const tableW = W / 2;
  const lineH = 15;
  const top = y;
  const rows = Math.max(earnings.length, deductions.length);
  [
    { title: "EARNINGS", lines: earnings, total: ["Gross wages", earningsTotal] as [string, Decimal] },
    { title: "DEDUCTIONS", lines: deductions, total: ["Total deductions", new Decimal(p.totalDeductions || "0")] as [string, Decimal] },
  ].forEach((t, idx) => {
    const x = L + idx * tableW;
    let ry = top;
    page.drawRectangle({ x, y: ry - lineH, width: tableW, height: lineH, color: ACCENT });
    text(t.title, x + 6, ry - 10.5, 8, { bold: true, color: WHITE });
    right("Rs.", x + tableW - 6, ry - 10.5, 8, { bold: true, color: WHITE });
    ry -= lineH;
    for (let i = 0; i < rows; i++) {
      const l = t.lines[i];
      if (l) {
        text(l[0], x + 6, ry - 10.5, 8, { maxW: tableW - 80 });
        right(inr(l[1].toFixed(2)), x + tableW - 6, ry - 10.5, 8.5);
      }
      rule(ry - lineH, x, x + tableW, 0.4);
      ry -= lineH;
    }
    page.drawRectangle({ x, y: ry - lineH, width: tableW, height: lineH, color: SHADE });
    text(t.total[0], x + 6, ry - 10.5, 8.5, { bold: true });
    right(inr(t.total[1].toFixed(2)), x + tableW - 6, ry - 10.5, 8.5, { bold: true });
    ry -= lineH;
    page.drawRectangle({ x, y: ry, width: tableW, height: top - ry, borderColor: GRID, borderWidth: 0.8 });
    page.drawLine({ start: { x: x + tableW - 70, y: top - lineH }, end: { x: x + tableW - 70, y: ry }, thickness: 0.4, color: GRID });
  });
  y = top - lineH * (rows + 2);

  /* Net wages and in words */
  const netH = 34;
  page.drawRectangle({ x: L, y: y - netH, width: W, height: netH, color: ACCENT_SOFT, borderColor: GRID, borderWidth: 0.8 });
  text("NET WAGES PAYABLE", L + 8, y - 14, 9, { bold: true, color: ACCENT_DARK });
  right(`Rs. ${inr(p.netPay)}`, R - 8, y - 14, 12, { bold: true, color: ACCENT_DARK });
  text(`In words: ${p.netPayInWords}`, L + 8, y - 27, 8, { maxW: W - 16 });
  y -= netH + 12;

  /* What "other" holds, employer contributions and revisions */
  const detail = (ls: Line[]) => ls.map((l) => `${l.label} ${inr(l.amount)}`).join(", ");
  const notes: string[] = [];
  if (otherEarn.length) notes.push(`Other allowances: ${detail(otherEarn)}.`);
  if (otherDed.length) notes.push(`Other deductions: ${detail(otherDed)}.`);
  if (fines.length) notes.push(`Fines / damage or loss: ${detail(fines)}.`);
  if (p.employerContributions.length > 0) notes.push(`Employer's contributions (not deducted from wages): ${detail(p.employerContributions)}.`);
  if (p.salaryRevisedOn && p.salaryRevisedOn.length > 0) notes.push(`Wages revised on ${p.salaryRevisedOn.map((x) => fmtDay(x)).join(", ")}; paid at each rate for the days it applied.`);
  const noteLines = notes.flatMap((n) => wrap(n, f.regular, 7.5, W));
  const footerTop = MARGIN + 58;

  /* Leave details, as many rows as there is room for */
  const leave = p.leaveDetails ?? [];
  if (leave.length > 0) {
    const days = (v: number | null) => (v === null ? "-" : v.toFixed(2));
    const nameColW = W * 0.4;
    const numW = (W - nameColW) / 4;
    page.drawRectangle({ x: L, y: y - lineH, width: W, height: lineH, color: SHADE });
    text("Leave", L + 6, y - 10.5, 8, { bold: true });
    ["Opening", "Credited", "Availed", "Balance"].forEach((h, i) => right(h, L + nameColW + (i + 1) * numW - 6, y - 10.5, 8, { bold: true }));
    y -= lineH;
    const room = Math.max(1, Math.floor((y - footerTop - noteLines.length * 9.5 - 10) / lineH));
    const shown = leave.length > room ? leave.slice(0, room) : leave;
    shown.forEach((l) => {
      text(`${l.code} - ${l.name}`, L + 6, y - 10.5, 8, { maxW: nameColW - 10 });
      [l.opening, l.credited, l.availed, l.balance].forEach((v, k) => right(days(v), L + nameColW + (k + 1) * numW - 6, y - 10.5, 8, { bold: k === 3 }));
      rule(y - lineH, L, R, 0.4);
      y -= lineH;
    });
    page.drawRectangle({ x: L, y, width: W, height: lineH * (shown.length + 1), borderColor: GRID, borderWidth: 0.8 });
    y -= 10;
  }
  for (const l of noteLines) {
    if (y < footerTop + 4) break;
    text(l, L, y - 7.5, 7.5, { color: MUTED });
    y -= 9.5;
  }

  /* Signatures */
  const sy = MARGIN + 30;
  page.drawLine({ start: { x: L, y: sy }, end: { x: L + 190, y: sy }, thickness: 0.6, color: INK });
  page.drawLine({ start: { x: R - 190, y: sy }, end: { x: R, y: sy }, thickness: 0.6, color: INK });
  text(est?.signatory ? `${est.signatory}${est.signatoryDesignation ? `, ${est.signatoryDesignation}` : ""}` : "Signature of employer / authorised signatory", L, sy - 10, 7.5, { maxW: 190 });
  if (est?.signatory) text("Employer / authorised signatory", L, sy - 19, 7, { color: MUTED });
  text("Signature / thumb impression of employee", R - 190, sy - 10, 7.5);
  center("Issued under the Code on Wages, 2019. Keep this slip with your records.", A4.w / 2, MARGIN - 4, 6.5, { color: MUTED });

  if (p.status === "DRAFT") {
    page.drawText("DRAFT", { x: 150, y: 260, size: 120, font: f.bold, color: MUTED, opacity: 0.1, rotate: degrees(35) });
  }
}

export interface PayslipPdfOptions {
  /** From Payroll Settings; default true. */
  showBankName?: boolean;
  /** The workspace's logo (Settings → Workspace), drawn in the letterhead. */
  logo?: { bytes: Uint8Array; mimeType: string } | null;
  /** Payroll Settings → Establishment details (name, address, LIN, signatory) for the form's heading and signature. */
  establishment?: Establishment;
  /** By employee code: what the payslip's snapshot doesn't carry. */
  employees?: Map<string, { fatherName?: string }>;
}

/** One A4 page per payslip, in the order given. */
export async function renderPayslipsPdf(slips: PayslipPrintData[], title: string, opts: PayslipPdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(title));
  doc.setCreator("Staffloom HRMS");
  const fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  let logo: PDFImage | null = null;
  if (opts.logo) {
    try {
      logo = opts.logo.mimeType === "image/jpeg" ? await doc.embedJpg(opts.logo.bytes) : await doc.embedPng(opts.logo.bytes);
    } catch {
      logo = null; // An image pdf-lib can't read prints the slip without a logo rather than failing it.
    }
  }
  for (const s of slips) drawPayslip(doc.addPage([A4.w, A4.h]), s, fonts, opts, logo);
  return doc.save();
}

/** A safe download filename: "Payslip-EMP-000001-October-2026.pdf". */
export function pdfFilename(...parts: string[]): string {
  return `${parts.map((p) => p.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")).filter(Boolean).join("-")}.pdf`;
}

export function pdfResponse(bytes: Uint8Array, filename: string): Response {
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
