/** Small helpers shared by the console's list APIs. */

export function pageParams(sp: URLSearchParams, defLimit = 25, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(sp.get("limit") ?? String(defLimit), 10) || defLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "yyyy-mm-dd" (from a date input) → start / end of that UTC day; anything else → undefined. */
export function dayStart(v: string | null): Date | undefined {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function dayEnd(v: string | null): Date | undefined {
  const d = dayStart(v);
  return d ? new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1) : undefined;
}

export function dateFilter(from: string | null, to: string | null): Record<string, Date> | undefined {
  const f = dayStart(from);
  const t = dayEnd(to);
  if (!f && !t) return undefined;
  return { ...(f ? { $gte: f } : {}), ...(t ? { $lte: t } : {}) };
}

/** DD-MM-YYYY, the date format every Staffloom spreadsheet uses. */
export function ddmmyyyy(d: Date | string | null | undefined, withTime = false): string {
  if (!d) return "";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${p(x.getUTCDate())}-${p(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}`;
  return withTime ? `${date} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())} UTC` : date;
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Spreadsheet formula injection: a leading = + - @ is read as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return "﻿" + [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function csvResponse(filename: string, body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
