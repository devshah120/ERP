import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { inr, pdfText } from "./payslipPdf";
import type { labourRunForPrint } from "./labourPayroll";

/*
 * A contractor's wage sheet (A4 landscape): a row per worker with days,
 * wages (split into the salary structure's heads when the contractor has
 * one), overtime, incentive, deduction and net pay, and a signature column.
 * The heading repeats on every page.
 */

type WageSheet = Awaited<ReturnType<typeof labourRunForPrint>>;
type Slip = WageSheet["slips"][number];

const PAGE = { w: 841.89, h: 595.28 };
const MARGIN = 28;
const ROW = 20;
const SIZE = 7.5;
const INK = rgb(0.11, 0.13, 0.17);
const MUTED = rgb(0.42, 0.45, 0.5);
const RULE = rgb(0.8, 0.82, 0.86);
const SHADE = rgb(0.95, 0.96, 0.98);

interface Column {
  label: string;
  width: number;
  /** Text columns are left aligned. */
  text?: boolean;
  value: (s: Slip, i: number) => string;
  total?: (r: WageSheet["run"]) => string;
}

const BASE_COLUMNS: Column[] = [
  { label: "#", width: 20, text: true, value: (_, i) => String(i + 1) },
  { label: "Code", width: 58, text: true, value: (s) => s.workerCode },
  { label: "Worker", width: 104, text: true, value: (s) => s.name, total: () => "Total" },
  { label: "Days", width: 32, value: (s) => String(s.payableDays), total: (r) => String(r.payableDays) },
  { label: "Day wage", width: 48, value: (s) => inr(s.dailyWage) },
  { label: "Wages", width: 60, value: (s) => inr(s.wages), total: (r) => inr(r.wages) },
  { label: "OT hrs", width: 36, value: (s) => s.overtimeHours, total: (r) => r.overtimeHours },
  { label: "OT rate", width: 42, value: (s) => inr(s.overtimeRate) },
  { label: "OT amount", width: 54, value: (s) => inr(s.overtimeAmount), total: (r) => inr(r.overtimeAmount) },
  { label: "Inc. days", width: 44, value: (s) => String(s.incentiveDays), total: (r) => String(r.incentiveDays) },
  { label: "Incentive", width: 52, value: (s) => inr(s.incentiveAmount), total: (r) => inr(r.incentiveAmount) },
  { label: "Gross", width: 62, value: (s) => inr(s.gross), total: (r) => inr(r.gross) },
  { label: "Deduction", width: 52, value: (s) => inr(s.deduction), total: (r) => inr(r.deductions) },
  { label: "Net pay", width: 62, value: (s) => inr(s.netPay), total: (r) => inr(r.net) },
];
const RIGHT = PAGE.w - MARGIN;
/** Room the signature column keeps. */
const SIGN_MIN = 56;

/**
 * The columns for this sheet: a column per salary head after Wages, with the
 * number columns narrowed to fit the page when heads are added.
 */
function columnsFor(heads: WageSheet["run"]["heads"]): Column[] {
  const at = BASE_COLUMNS.findIndex((c) => c.label === "Wages") + 1;
  const headCols: Column[] = heads.map((h) => ({ label: h.name, width: 54, value: (s) => (s.heads[h.code] !== undefined ? inr(s.heads[h.code]) : "-"), total: () => inr(h.total) }));
  const cols = [...BASE_COLUMNS.slice(0, at), ...headCols, ...BASE_COLUMNS.slice(at)];
  const room = RIGHT - MARGIN - SIGN_MIN;
  const textWidth = cols.filter((c) => c.text).reduce((t, c) => t + c.width, 0);
  const numberWidth = cols.filter((c) => !c.text).reduce((t, c) => t + c.width, 0);
  if (textWidth + numberWidth <= room) return cols;
  const scale = (room - textWidth) / numberWidth;
  return cols.map((c) => (c.text ? c : { ...c, width: c.width * scale }));
}

/** Cuts text that is wider than its column. */
function fit(text: string, font: PDFFont, width: number): string {
  let t = pdfText(text);
  if (font.widthOfTextAtSize(t, SIZE) <= width) return t;
  while (t && font.widthOfTextAtSize(`${t}..`, SIZE) > width) t = t.slice(0, -1);
  return `${t}..`;
}

export async function renderWageSheetPdf(data: WageSheet): Promise<Uint8Array> {
  const { run, slips, business } = data;
  const COLUMNS = columnsFor(run.heads);
  const SIGN_X = MARGIN + COLUMNS.reduce((t, c) => t + c.width, 0);
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(`Wage sheet ${run.contractor.name} ${run.period}`));
  doc.setCreator("Staffloom HRMS");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page!: PDFPage;
  let y = 0;
  const text = (s: string, x: number, size = SIZE, font = regular, color = INK) => page.drawText(pdfText(s), { x, y, size, font, color });
  const right = (s: string, size: number, font: PDFFont) => text(s, RIGHT - font.widthOfTextAtSize(pdfText(s), size), size, font);
  const rule = (at: number) => page.drawLine({ start: { x: MARGIN, y: at }, end: { x: RIGHT, y: at }, thickness: 0.5, color: RULE });
  const cells = (value: (c: Column) => string, font: PDFFont) => {
    let x = MARGIN;
    for (const c of COLUMNS) {
      const t = fit(value(c), font, c.width - 5);
      text(t, c.text ? x + 3 : x + c.width - 3 - font.widthOfTextAtSize(t, SIZE), SIZE, font);
      x += c.width;
    }
  };

  const newPage = () => {
    page = doc.addPage([PAGE.w, PAGE.h]);
    if (run.status === "DRAFT" || run.status === "CANCELLED") {
      page.drawText(run.status, { x: 220, y: 220, size: 90, font: bold, color: rgb(0.93, 0.94, 0.96) });
    }
    y = PAGE.h - MARGIN - 10;
    text(business.name, MARGIN, 13, bold);
    right(`Wage sheet: ${run.period}`, 12, bold);
    y -= 13;
    text(business.address, MARGIN, 8, regular, MUTED);
    right(run.runNumber, 8, regular);
    y -= 15;
    const { name, firmName, code, panNumber } = run.contractor;
    text(`Contractor: ${name}${firmName ? `, ${firmName}` : ""} (${code})${panNumber ? `   PAN: ${panNumber}` : ""}`, MARGIN, 9, bold);
    if (run.salaryStructure) right(`Wages split by: ${run.salaryStructure.name}`, 8, regular);
    y -= 18;
    page.drawRectangle({ x: MARGIN, y: y - 5, width: RIGHT - MARGIN, height: 16, color: SHADE });
    cells((c) => c.label, bold);
    text("Signature", SIGN_X + 6, SIZE, bold);
    y -= ROW;
  };

  newPage();
  slips.forEach((s, i) => {
    if (y < MARGIN + 30) newPage();
    cells((c) => c.value(s, i), regular);
    rule(y - 6);
    y -= ROW;
  });

  // Totals, payment and signatures stay together.
  if (y < MARGIN + 80) newPage();
  page.drawRectangle({ x: MARGIN, y: y - 5, width: RIGHT - MARGIN, height: 16, color: SHADE });
  cells((c) => c.total?.(run) ?? "", bold);
  y -= 24;
  if (run.paidOn) {
    text(`Paid on ${run.paidOn.split("-").reverse().join("/")} by ${run.paymentMode.toLowerCase()}${run.paymentReference ? `, reference ${run.paymentReference}` : ""}`, MARGIN, 8.5);
  }
  y -= 34;
  text("Prepared by", MARGIN, 8.5, regular, MUTED);
  text("Approved by", MARGIN + 300, 8.5, regular, MUTED);
  right("Contractor's signature", 8.5, regular);
  return doc.save();
}
