import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { inr, pdfText } from "./payslipPdf";
import type { HrReportPayload } from "./reportCatalog";
import type { EstablishmentField, RegisterFormat } from "./registerFormats";

/*
 * An HR report printed as a statutory register: the form number, title and
 * law centred on top, the establishment's details and the period, then the
 * register as a ruled grid (headings wrapped, column numbers under them,
 * repeated on every page), a NIL line when nothing is entered, the rules the
 * register is kept under, and signature boxes. Text that is too long wraps
 * inside its cell; rows grow to fit.
 */

export interface Establishment {
  name: string;
  address: string;
  lin: string;
  registration: string;
  pf: string;
  esic: string;
  pan: string;
  tan: string;
  nature: string;
  principal: string;
  location: string;
  signatory: string;
  signatoryDesignation: string;
}

const HEADER_LABELS: Record<EstablishmentField, string> = {
  lin: "LIN",
  registration: "Registration / licence no.",
  principal: "Principal employer",
  location: "Place of work",
  pf: "PF establishment code",
  esic: "ESIC employer code",
  pan: "PAN",
  tan: "TAN",
  nature: "Nature of business",
};

const M = 24;
const INK = rgb(0.05, 0.07, 0.12);
const MUTED = rgb(0.35, 0.4, 0.48);
const RULE = rgb(0.45, 0.48, 0.55);
const HEAD_BG = rgb(0.9, 0.92, 0.95);
const NUMERIC = new Set(["money", "number"]);

const display = (v: unknown, type?: string): string => {
  if (v === null || v === undefined || v === "") return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10).split("-").reverse().join("-");
  const s = String(v);
  if (type === "money" && /^-?\d+(\.\d+)?$/.test(s)) return inr(s);
  if (/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s) && (type === "date" || type === undefined || type === "text")) return s.slice(0, 10).split("-").reverse().join("-");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return s;
};

/** Words of `text` broken into lines no wider than `width`; a word wider than a line is cut. */
function wrap(text: string, font: PDFFont, size: number, width: number, maxLines = 12): string[] {
  const out: string[] = [];
  for (const para of pdfText(text).split(/\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
        let cut = w.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
        out.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      line = w;
    }
    out.push(line);
  }
  if (out.length > maxLines) return [...out.slice(0, maxLines - 1), `${out[maxLines - 1]}..`];
  return out;
}

export async function renderRegisterPdf(input: {
  report: HrReportPayload;
  format: RegisterFormat;
  establishment: Establishment;
  /** "October 2026", "2026", "2026-27". */
  period: string;
}): Promise<Uint8Array> {
  const { report: r, format: f, establishment: est } = input;
  const columns = r.columns;
  const landscape = !f.portrait || columns.length > 8;
  const W = landscape ? 842 : 595;
  const H = landscape ? 595 : 842;
  const usable = W - 2 * M;
  const size = columns.length > 22 ? 5.6 : columns.length > 16 ? 6.2 : columns.length > 10 ? 6.8 : 7.5;
  const lineH = size + 2;

  const doc = await PDFDocument.create();
  doc.setTitle(pdfText([f.form, f.title].filter(Boolean).join(" ")));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Column widths: the longer of a heading's longest word and its content, then scaled to the page.
  const sample = r.rows.slice(0, 400);
  const natural = columns.map((c) => {
    const headWord = Math.max(...pdfText(c.label).split(/\s+/).map((w) => bold.widthOfTextAtSize(w, size)), 14);
    const content = Math.max(0, ...sample.map((row) => font.widthOfTextAtSize(pdfText(display(row[c.key], c.type)), size)));
    return Math.max(headWord, Math.min(content, 150)) + 6;
  });
  const total = natural.reduce((t, w) => t + w, 0);
  const widths = natural.map((w) => (w * usable) / total);

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;

  const centred = (text: string, at: number, s: number, fnt: PDFFont, color = INK) => {
    for (const line of wrap(text, fnt, s, usable, 3)) {
      page.drawText(line, { x: (W - fnt.widthOfTextAtSize(line, s)) / 2, y: at - s, size: s, font: fnt, color });
      at -= s + 2;
    }
    return at;
  };

  const headCells = columns.map((c, i) => wrap(c.label, bold, size, widths[i] - 4, 6));
  const headH = Math.max(...headCells.map((l) => l.length)) * lineH + 4;

  const tableHeader = () => {
    page.drawRectangle({ x: M, y: y - headH, width: usable, height: headH, color: HEAD_BG, borderColor: RULE, borderWidth: 0.5 });
    let x = M;
    headCells.forEach((lines, i) => {
      let ty = y - 3;
      for (const line of lines) {
        page.drawText(line, { x: x + (widths[i] - bold.widthOfTextAtSize(line, size)) / 2, y: ty - size, size, font: bold, color: INK });
        ty -= lineH;
      }
      if (i > 0) page.drawLine({ start: { x, y }, end: { x, y: y - headH }, thickness: 0.5, color: RULE });
      x += widths[i];
    });
    y -= headH;
    if (f.numbered) {
      const nH = lineH + 2;
      page.drawRectangle({ x: M, y: y - nH, width: usable, height: nH, borderColor: RULE, borderWidth: 0.5 });
      let nx = M;
      columns.forEach((_, i) => {
        const t = String(i + 1);
        page.drawText(t, { x: nx + (widths[i] - font.widthOfTextAtSize(t, size)) / 2, y: y - nH + 3, size, font, color: MUTED });
        if (i > 0) page.drawLine({ start: { x: nx, y }, end: { x: nx, y: y - nH }, thickness: 0.5, color: RULE });
        nx += widths[i];
      });
      y -= nH;
    }
  };

  const newPage = (first: boolean) => {
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M;
    if (first) {
      if (f.form) y = centred(f.form, y, 11, bold);
      y = centred(f.title.toUpperCase(), y, 12, bold);
      if (f.law) y = centred(f.law, y, 7.5, font, MUTED);
      y -= 6;
      // Establishment block: two columns of "Label: value".
      const name = est.name || "";
      const items: [string, string][] = [
        ["Name of establishment", name],
        ["Address", est.address],
        ...(f.header ?? []).map((k): [string, string] => [HEADER_LABELS[k], est[k] || (k === "principal" ? name : "")]),
        [f.periodLabel ?? "Period", input.period],
      ];
      const colW = usable / 2;
      for (let i = 0; i < items.length; i += 2) {
        let lowest = y;
        for (let j = 0; j < 2 && i + j < items.length; j++) {
          const [label, value] = items[i + j];
          const labelText = `${label}: `;
          const lw = bold.widthOfTextAtSize(pdfText(labelText), 7.5);
          const lines = wrap(value || "________________", font, 7.5, colW - lw - 10, 2);
          const x0 = M + j * colW;
          page.drawText(pdfText(labelText), { x: x0, y: y - 7.5, size: 7.5, font: bold, color: INK });
          lines.forEach((line, k) => page.drawText(line, { x: x0 + lw, y: y - 7.5 - k * 9.5, size: 7.5, font, color: INK }));
          lowest = Math.min(lowest, y - lines.length * 9.5);
        }
        y = lowest - 1;
      }
      y -= 6;
    } else {
      page.drawText(pdfText(`${[f.form, f.title].filter(Boolean).join(" - ")}  ·  ${est.name}  ·  ${input.period}`), { x: M, y: y - 7, size: 7, font, color: MUTED });
      y -= 12;
    }
    tableHeader();
  };

  const bottom = M + 14;
  const drawRow = (row: Record<string, unknown>, isBold: boolean) => {
    const fnt = isBold ? bold : font;
    const cells = columns.map((c, i) => wrap(display(row[c.key], c.type), fnt, size, widths[i] - 4));
    const rowH = Math.max(1, ...cells.map((l) => l.length)) * lineH + 3;
    if (y - rowH < bottom) newPage(false);
    page.drawRectangle({ x: M, y: y - rowH, width: usable, height: rowH, borderColor: RULE, borderWidth: 0.5 });
    let x = M;
    cells.forEach((lines, i) => {
      let ty = y - 2;
      const right = NUMERIC.has(columns[i].type ?? "");
      for (const line of lines) {
        const tx = right ? x + widths[i] - 2 - fnt.widthOfTextAtSize(line, size) : x + 2;
        page.drawText(line, { x: tx, y: ty - size, size, font: fnt, color: INK });
        ty -= lineH;
      }
      if (i > 0) page.drawLine({ start: { x, y }, end: { x, y: y - rowH }, thickness: 0.5, color: RULE });
      x += widths[i];
    });
    y -= rowH;
  };

  newPage(true);
  for (const row of r.rows) drawRow(row, Boolean(row._bold));
  if (r.rows.length === 0) {
    const text = f.nil ?? "NIL";
    const rowH = lineH + 6;
    page.drawRectangle({ x: M, y: y - rowH, width: usable, height: rowH, borderColor: RULE, borderWidth: 0.5 });
    page.drawText(pdfText(text), { x: (W - bold.widthOfTextAtSize(pdfText(text), size + 1)) / 2, y: y - rowH + 4, size: size + 1, font: bold, color: INK });
    y -= rowH;
  }
  if (r.totals && Object.keys(r.totals).length > 0) {
    drawRow({ ...r.totals, [columns[0].key]: r.totals[columns[0].key] ?? "Total" }, true);
  }

  // Rules, then signatures, kept together on the last page when they fit.
  const notes = f.notes ?? [];
  const noteLines = notes.flatMap((n, i) => wrap(`${i + 1}. ${n}`, font, 7, usable, 6));
  const signatures = f.signatures ?? ["Signature of employer / authorised signatory"];
  const needed = (notes.length ? noteLines.length * 9 + 16 : 0) + 58;
  if (y - needed < M) newPage(false);
  y -= 10;
  if (notes.length) {
    page.drawText("Compliance notes:", { x: M, y: y - 7.5, size: 7.5, font: bold, color: INK });
    y -= 11;
    for (const line of noteLines) {
      page.drawText(line, { x: M, y: y - 7, size: 7, font, color: MUTED });
      y -= 9;
    }
    y -= 6;
  }
  const boxW = usable / Math.max(signatures.length + 1, 2);
  page.drawText("Date: ____________", { x: M, y: y - 34, size: 7.5, font, color: INK });
  page.drawText(pdfText(`Place: ${est.location || "____________"}`), { x: M, y: y - 46, size: 7.5, font, color: INK });
  signatures.forEach((s, i) => {
    const x = M + boxW * (i + 1);
    page.drawLine({ start: { x: x + 10, y: y - 30 }, end: { x: x + boxW - 10, y: y - 30 }, thickness: 0.5, color: INK });
    const lines = wrap(s, font, 7, boxW - 20, 2);
    if (i === signatures.length - 1 && est.signatory) lines.unshift(pdfText(`${est.signatory}${est.signatoryDesignation ? `, ${est.signatoryDesignation}` : ""}`));
    lines.forEach((line, k) => page.drawText(line, { x: x + 10, y: y - 39 - k * 9, size: 7, font, color: INK }));
  });

  pages.forEach((p, i) => {
    const t = `Page ${i + 1} of ${pages.length}`;
    p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 6.5), y: M - 12, size: 6.5, font, color: MUTED });
  });
  return doc.save();
}
