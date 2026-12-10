import Decimal from "decimal.js";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

/*
 * Salary slips as real PDF files (one A4 page per payslip), for download by
 * HR and employees and for a whole payroll run at once. Same content as the
 * on-screen payslip.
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
const RULE = rgb(0.85, 0.87, 0.9);
const WHITE = rgb(1, 1, 1);
const PANEL = rgb(0.972, 0.979, 0.988);
const ZEBRA = rgb(0.976, 0.982, 0.99);
// The app's brand blue (globals.css --accent, --accent-active, --accent-soft).
const ACCENT = rgb(0.039, 0.482, 0.749);
const ACCENT_DARK = rgb(0.027, 0.337, 0.537);
const ACCENT_SOFT = rgb(0.906, 0.953, 0.984);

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
  const text = (s: string, x: number, y: number, size = 9, o: TextOpts = {}) =>
    page.drawText(prepared(s, size, o), { x, y, size, font: fontOf(o.bold), color: o.color ?? INK });
  const right = (s: string, xRight: number, y: number, size = 9, o: TextOpts = {}) => {
    const t = prepared(s, size, o);
    page.drawText(t, { x: xRight - fontOf(o.bold).widthOfTextAtSize(t, size), y, size, font: fontOf(o.bold), color: o.color ?? INK });
  };
  const center = (s: string, xMid: number, y: number, size = 9, o: TextOpts = {}) => {
    const t = prepared(s, size, o);
    page.drawText(t, { x: xMid - fontOf(o.bold).widthOfTextAtSize(t, size) / 2, y, size, font: fontOf(o.bold), color: o.color ?? INK });
  };
  /** A rounded box by its top-left corner (PDF y grows upwards, the SVG path's downwards). */
  const box = (x: number, yTop: number, w: number, h: number, o: { fill?: Color; border?: Color; r?: number }) => {
    const r = Math.min(o.r ?? 6, h / 2, w / 2);
    const k = r * 0.5523;
    const path =
      `M ${r} 0 L ${w - r} 0 C ${w - r + k} 0 ${w} ${r - k} ${w} ${r} L ${w} ${h - r} C ${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h} ` +
      `L ${r} ${h} C ${r - k} ${h} 0 ${h - r + k} 0 ${h - r} L 0 ${r} C 0 ${r - k} ${r - k} 0 ${r} 0 Z`;
    page.drawSvgPath(path, { x, y: yTop, color: o.fill, borderColor: o.border, borderWidth: o.border ? 0.7 : 0 });
  };
  const sectionLabel = (s: string, x: number, y: number) => text(s, x, y, 7.5, { bold: true, color: ACCENT });

  // Band across the top of the page.
  page.drawRectangle({ x: 0, y: A4.h - 7, width: A4.w, height: 7, color: ACCENT });

  /* Letterhead: logo, company, and the slip's title on the right */
  const headTop = A4.h - 30;
  let textX = L;
  let logoH = 0;
  if (logo) {
    const dims = logo.scale(Math.min(LOGO_BOX.w / logo.width, LOGO_BOX.h / logo.height));
    page.drawImage(logo, { x: L, y: headTop - dims.height, width: dims.width, height: dims.height });
    textX = L + dims.width + 14;
    logoH = dims.height;
  }
  const titleW = 150;
  const nameW = R - titleW - textX - 10;
  let ty = headTop - 15;
  for (const l of wrap(p.business.name || p.business.tradeName || "", f.bold, 15, nameW).slice(0, 2)) {
    text(l, textX, ty, 15, { bold: true });
    ty -= 17;
  }
  ty += 3;
  for (const l of wrap(p.business.address, f.regular, 8.5, nameW).slice(0, 2)) {
    text(l, textX, ty, 8.5, { color: MUTED });
    ty -= 11;
  }
  right("SALARY SLIP", R, headTop - 16, 17, { bold: true, color: ACCENT });
  right(`Pay period: ${p.period}`, R, headTop - 31, 9.5, { color: MUTED });
  let y = Math.min(headTop - logoH, ty + 4, headTop - 40) - 10;
  page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 1.2, color: ACCENT });
  y -= 14;

  /* Employee details panel */
  const masked = p.employee.bankAccountNumber ? `xxxx${p.employee.bankAccountNumber.slice(-4)}` : "-";
  // Payroll Settings → "Display bank name in payslip"; the account's last four digits always show.
  const bankName = opts.showBankName === false ? "" : p.employee.bankName ?? "";
  const bank = (p.employee.paymentMode ?? "BANK") === "BANK" ? `${bankName} ${masked}`.trim() : p.employee.paymentMode ?? "";
  const meta: [string, string][] = [
    ["Employee name", p.employee.name],
    ["Employee code", p.employee.code],
    ["Designation", p.employee.designation || "-"],
    ["Department", p.employee.department || "-"],
    ["Date of joining", fmtDay(p.employee.dateOfJoining)],
    ["PAN", p.employee.panNumber || "-"],
    ["UAN", p.employee.uanNumber || "-"],
    ["ESI number", p.employee.esiNumber || "-"],
    ["Bank", bank || "-"],
    ["Pay period", p.period],
  ];
  const metaRowH = 16;
  const metaRows = Math.ceil(meta.length / 2);
  const panelH = 26 + metaRows * metaRowH;
  box(L, y, W, panelH, { fill: PANEL, border: RULE });
  sectionLabel("EMPLOYEE DETAILS", L + 12, y - 15);
  const colW = (W - 24) / 2;
  const labelW = 86;
  let my = y - 32;
  for (let i = 0; i < meta.length; i += 2) {
    for (let c = 0; c < 2; c++) {
      const item = meta[i + c];
      if (!item) continue;
      const x = L + 12 + c * colW;
      text(item[0], x, my, 8, { color: MUTED });
      text(item[1], x + labelW, my, 9, { bold: item[0] === "Employee name", maxW: colW - labelW - 12 });
    }
    my -= metaRowH;
  }
  y -= panelH + 12;

  /* Summary cards */
  const earningsTotal = new Decimal(p.grossEarnings || "0").plus(p.reimbursements || "0").toFixed(2);
  const cards: { label: string; value: string; sub?: string; strong?: boolean }[] = [
    { label: "Paid days", value: `${p.payableDays} / ${p.daysInMonth}`, sub: p.lopDays ? `Loss of pay: ${p.lopDays} day(s)` : "No loss of pay" },
    { label: "Total earnings", value: `Rs. ${inr(earningsTotal)}` },
    { label: "Total deductions", value: `Rs. ${inr(p.totalDeductions)}` },
    { label: "NET PAY", value: `Rs. ${inr(p.netPay)}`, strong: true },
  ];
  const cardGap = 8;
  const cardW = (W - cardGap * (cards.length - 1)) / cards.length;
  const cardH = 52;
  cards.forEach((c, i) => {
    const x = L + i * (cardW + cardGap);
    box(x, y, cardW, cardH, c.strong ? { fill: ACCENT } : { fill: WHITE, border: RULE });
    text(c.label, x + 10, y - 15, 7.5, { bold: c.strong, color: c.strong ? ACCENT_SOFT : MUTED });
    let size = 14;
    while (size > 8 && f.bold.widthOfTextAtSize(pdfText(c.value), size) > cardW - 20) size -= 0.5;
    text(c.value, x + 10, y - 34, size, { bold: true, color: c.strong ? WHITE : INK });
    if (c.sub) text(c.sub, x + 10, y - 45, 7, { color: MUTED, maxW: cardW - 20 });
  });
  y -= cardH + 14;

  /* Earnings and deductions side by side */
  const gap = 14;
  const tableW = (W - gap) / 2;
  const rowH = 17;
  const headH = 19;
  const tables: { title: string; lines: Line[]; totalLabel: string; total: string }[] = [
    { title: "EARNINGS", lines: p.earnings, totalLabel: "Total earnings", total: earningsTotal },
    { title: "DEDUCTIONS", lines: p.deductions, totalLabel: "Total deductions", total: p.totalDeductions },
  ];
  const rows = Math.max(p.earnings.length, p.deductions.length, 1);
  const top = y;
  tables.forEach((t, idx) => {
    const x = L + idx * (tableW + gap);
    let ry = top;
    page.drawRectangle({ x, y: ry - headH, width: tableW, height: headH, color: ACCENT });
    text(t.title, x + 9, ry - 13, 8.5, { bold: true, color: WHITE });
    right("AMOUNT (Rs.)", x + tableW - 9, ry - 13, 8.5, { bold: true, color: WHITE });
    ry -= headH;
    for (let i = 0; i < rows; i++) {
      if (i % 2 === 1) page.drawRectangle({ x, y: ry - rowH, width: tableW, height: rowH, color: ZEBRA });
      const l = t.lines[i];
      if (l) {
        text(l.label, x + 9, ry - 12, 9, { maxW: tableW - 100 });
        right(inr(l.amount), x + tableW - 9, ry - 12, 9);
      } else if (i === 0) {
        text("None", x + 9, ry - 12, 9, { color: MUTED });
      }
      ry -= rowH;
    }
    page.drawRectangle({ x, y: ry - headH, width: tableW, height: headH, color: ACCENT_SOFT });
    text(t.totalLabel, x + 9, ry - 13, 9, { bold: true, color: ACCENT_DARK });
    right(inr(t.total), x + tableW - 9, ry - 13, 9, { bold: true, color: ACCENT_DARK });
    ry -= headH;
    page.drawRectangle({ x, y: ry, width: tableW, height: top - ry, borderColor: RULE, borderWidth: 0.7 });
  });
  y = top - headH * 2 - rowH * rows - 14;

  /* Net pay in words */
  const wordsX = L + 112;
  const words = wrap(p.netPayInWords, f.bold, 9, R - wordsX - 12).slice(0, 3);
  const wordsH = 12 + words.length * 12;
  box(L, y, W, wordsH, { fill: ACCENT_SOFT });
  text("Net pay in words", L + 12, y - 16, 8, { bold: true, color: ACCENT_DARK });
  words.forEach((l, i) => text(l, wordsX, y - 16 - i * 12, 9, { bold: true }));
  y -= wordsH + 20;

  /* Notes, laid out first so the leave table knows how much room it has */
  const notes: string[] = [];
  if (p.employerContributions.length > 0) {
    notes.push(`Employer contributions (not deducted from pay): ${p.employerContributions.map((l) => `${l.label} Rs. ${inr(l.amount)}`).join(", ")}`);
  }
  if (p.salaryRevisedOn && p.salaryRevisedOn.length > 0) {
    notes.push(`Salary revised on ${p.salaryRevisedOn.map((x) => fmtDay(x)).join(", ")}; earnings are paid at each rate for the days it applied.`);
  }
  notes.push(`Attendance: ${p.presentDays} present, ${p.paidLeaveDays} paid leave, ${p.holidays} holidays, ${p.weeklyOffs} weekly offs.`);
  const noteLines = notes.map((n) => wrap(n, f.regular, 8, W));
  const notesH = noteLines.reduce((h, ls) => h + ls.length * 10.5 + 3, 0);
  const footerTop = MARGIN + 24;

  /* Leave details */
  const leave = p.leaveDetails ?? [];
  if (leave.length > 0) {
    const days = (v: number | null) => (v === null ? "-" : v.toFixed(2));
    const nameColW = W * 0.34;
    const numW = (W - nameColW) / 4;
    sectionLabel("LEAVE DETAILS", L, y);
    y -= 8;
    page.drawRectangle({ x: L, y: y - rowH, width: W, height: rowH, color: ACCENT_SOFT });
    text("Leave type", L + 9, y - 12, 8.5, { bold: true, color: ACCENT_DARK });
    ["Opening", "Credited", "Availed", "Balance"].forEach((h, i) => right(h, L + nameColW + (i + 1) * numW - 9, y - 12, 8.5, { bold: true, color: ACCENT_DARK }));
    y -= rowH;
    // As many rows as the page has room for; the rest are counted in a line.
    const room = Math.max(1, Math.floor((y - footerTop - notesH - 12) / rowH));
    const shown = leave.length > room ? leave.slice(0, room - 1) : leave;
    shown.forEach((l, i) => {
      if (i % 2 === 1) page.drawRectangle({ x: L, y: y - rowH, width: W, height: rowH, color: ZEBRA });
      text(`${l.code} - ${l.name}`, L + 9, y - 12, 9, { maxW: nameColW - 14 });
      [l.opening, l.credited, l.availed, l.balance].forEach((v, k) => right(days(v), L + nameColW + (k + 1) * numW - 9, y - 12, 9, { bold: k === 3 }));
      y -= rowH;
    });
    if (shown.length < leave.length) {
      text(`${leave.length - shown.length} more leave type(s) not shown`, L + 9, y - 12, 8.5, { color: MUTED });
      y -= rowH;
    }
    page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.7, color: RULE });
    y -= 14;
  }

  /* Notes */
  for (const ls of noteLines) {
    for (const l of ls) {
      text(l, L, y, 8, { color: MUTED });
      y -= 10.5;
    }
    y -= 3;
  }

  /* Footer */
  page.drawLine({ start: { x: L, y: MARGIN + 14 }, end: { x: R, y: MARGIN + 14 }, thickness: 0.6, color: RULE });
  center("This is a computer-generated payslip and does not need a signature.", A4.w / 2, MARGIN + 2, 7.5, { color: MUTED });

  if (p.status === "DRAFT") {
    page.drawText("DRAFT", { x: 150, y: 260, size: 120, font: f.bold, color: MUTED, opacity: 0.1, rotate: degrees(35) });
  }
}

export interface PayslipPdfOptions {
  /** From Payroll Settings; default true. */
  showBankName?: boolean;
  /** The workspace's logo (Settings → Workspace), drawn in the letterhead. */
  logo?: { bytes: Uint8Array; mimeType: string } | null;
}

/** One A4 page per payslip, in the order given. */
export async function renderPayslipsPdf(slips: PayslipPrintData[], title: string, opts: PayslipPdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(title));
  doc.setCreator("NEXORA HRMS");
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
