import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { inr, pdfText } from "@/lib/hr/payslipPdf";
import { displayValue } from "./engine";
import type { FieldType, ResultColumn } from "./types";

/*
 * A custom report as an A4 landscape PDF: title, period, filters and headline
 * figures on top, then the table, its header repeated on every page, and the
 * grand total. Column widths follow their content; text too wide is cut.
 */

export interface PdfReport {
  business: string;
  title: string;
  periodLabel: string;
  grainNote: string;
  filterNote: string;
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
  totals: Record<string, string>;
  summary: { label: string; value: string; type: FieldType }[];
}

const W = 842;
const H = 595;
const M = 28;
const SIZE = 7.5;
const ROW = 13;
const INK = rgb(0.07, 0.09, 0.15);
const MUTED = rgb(0.39, 0.45, 0.55);
const HEAD_BG = rgb(0.23, 0.29, 0.42);
const ZEBRA = rgb(0.96, 0.97, 0.98);
const NUMERIC = new Set<FieldType>(["money", "number"]);

const show = (v: unknown, type: FieldType): string => {
  const s = displayValue(v, type);
  if (!s) return "";
  if (type === "money" && /^-?\d+(\.\d+)?$/.test(s)) return inr(s);
  if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  return s;
};

function fit(text: string, font: PDFFont, size: number, width: number): string {
  let t = pdfText(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t && font.widthOfTextAtSize(`${t}..`, size) > width) t = t.slice(0, -1);
  return `${t}..`;
}

export async function renderReportPdf(r: PdfReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(r.title));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const usable = W - 2 * M;

  // Width by the widest of the heading and the first rows, then scaled to the page.
  const sample = r.rows.slice(0, 300);
  const natural = r.columns.map((c) => {
    const widest = Math.max(bold.widthOfTextAtSize(pdfText(c.label), SIZE), ...sample.map((row) => font.widthOfTextAtSize(pdfText(show(row[c.key], c.type)), SIZE)), 20);
    return Math.min(widest + 8, 180);
  });
  const sum = natural.reduce((t, w) => t + w, 0);
  const widths = natural.map((w) => (w * usable) / sum);

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const pages: PDFPage[] = [page];

  const header = () => {
    page.drawRectangle({ x: M, y: y - ROW + 3, width: usable, height: ROW, color: HEAD_BG });
    let x = M;
    r.columns.forEach((c, i) => {
      const t = fit(c.label, bold, SIZE, widths[i] - 6);
      const tx = NUMERIC.has(c.type) ? x + widths[i] - 3 - bold.widthOfTextAtSize(t, SIZE) : x + 3;
      page.drawText(t, { x: tx, y: y - ROW + 7, size: SIZE, font: bold, color: rgb(1, 1, 1) });
      x += widths[i];
    });
    y -= ROW;
  };

  page.drawText(fit(r.business, bold, 9, usable), { x: M, y: y - 9, size: 9, font: bold, color: MUTED });
  y -= 14;
  page.drawText(fit(r.title, bold, 14, usable), { x: M, y: y - 14, size: 14, font: bold, color: INK });
  y -= 20;
  page.drawText(fit(`${r.periodLabel} · ${r.grainNote}`, font, 8.5, usable), { x: M, y: y - 8.5, size: 8.5, font, color: MUTED });
  y -= 12;
  if (r.filterNote) {
    page.drawText(fit(r.filterNote, font, 8.5, usable), { x: M, y: y - 8.5, size: 8.5, font, color: MUTED });
    y -= 12;
  }
  if (r.summary.length > 0) {
    const text = r.summary.map((s) => `${s.label}: ${s.type === "money" ? inr(s.value) : s.value}`).join("    ");
    page.drawText(fit(text, bold, 8.5, usable), { x: M, y: y - 8.5, size: 8.5, font: bold, color: INK });
    y -= 14;
  }
  y -= 4;
  header();

  const drawRow = (row: Record<string, unknown>, i: number, isBold: boolean) => {
    if (y - ROW < M + 14) {
      page = doc.addPage([W, H]);
      pages.push(page);
      y = H - M;
      header();
    }
    if (i % 2 === 1 && !isBold) page.drawRectangle({ x: M, y: y - ROW + 3, width: usable, height: ROW, color: ZEBRA });
    const f = isBold ? bold : font;
    let x = M;
    r.columns.forEach((c, ci) => {
      const raw = row[c.key];
      const t = fit(typeof raw === "string" && row._subtotal && ci === 0 ? raw : show(raw, c.type), f, SIZE, widths[ci] - 6);
      const tx = NUMERIC.has(c.type) ? x + widths[ci] - 3 - f.widthOfTextAtSize(t, SIZE) : x + 3;
      page.drawText(t, { x: tx, y: y - ROW + 7, size: SIZE, font: f, color: INK });
      x += widths[ci];
    });
    y -= ROW;
  };

  r.rows.forEach((row, i) => drawRow(row, i, Boolean(row._bold)));
  if (r.rows.length === 0) {
    page.drawText("Nothing matches this report.", { x: M + 3, y: y - ROW + 7, size: SIZE, font, color: MUTED });
    y -= ROW;
  }
  if (Object.keys(r.totals).length > 0) {
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: M + usable, y: y + 2 }, thickness: 0.8, color: INK });
    drawRow({ ...r.totals, [r.columns[0].key]: r.totals[r.columns[0].key] ?? "Grand total", _subtotal: true }, 0, true);
  }

  pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: W - M - 60, y: M - 12, size: 7, font, color: MUTED }));
  return doc.save();
}
