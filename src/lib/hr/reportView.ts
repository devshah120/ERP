import Decimal from "decimal.js";
import { activeFilters, describeFilter, matchesFilter, type Filters } from "@/lib/table/filters";
import type { HrReportPayload } from "./reportCatalog";

/** What the reader chose to see of a report: filters by column, a search, and the columns. */
export interface ReportView {
  filters: Filters;
  query?: string;
  /** Column keys to show; undefined = all. The first column always stays. */
  columns?: string[];
}

export interface ReportFilterField {
  key: string;
  label: string;
  options: { value: string; label: string }[];
}

type Row = Record<string, unknown>;

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

/** The column that names the employee, and the code column that identifies them. */
function personKeys(payload: HrReportPayload) {
  const has = (k: string) => payload.columns.some((c) => c.key === k);
  return { code: ["employeeCode", "code"].find(has), name: ["name", "employeeName"].find(has) };
}

/**
 * The dropdowns above a report: department, designation, employee where the
 * report has them, and the ones the report declares (Form 16: PAN, TDS).
 */
export function reportFilterFields(payload: HrReportPayload): ReportFilterField[] {
  const fields: ReportFilterField[] = [];
  const rows = payload.rows.filter((r) => !r._subtotal);
  const distinct = (key: string) => [...new Set(rows.map((r) => text(r[key])))].filter(Boolean).sort((a, b) => a.localeCompare(b));
  for (const key of ["department", "designation"]) {
    const col = payload.columns.find((c) => c.key === key);
    const values = col ? distinct(key) : [];
    if (col && values.length > 1) {
      const options = values.map((v) => ({ value: `=${v}`, label: v }));
      if (rows.some((r) => !text(r[key]))) options.push({ value: "=", label: "Not set" });
      fields.push({ key, label: col.label, options });
    }
  }
  const { code, name } = personKeys(payload);
  // The leave book picks its employee on the server.
  if (code && name && !payload.people) {
    const people = new Map(rows.filter((r) => text(r[code])).map((r) => [text(r[code]), text(r[name])]));
    if (people.size > 1) fields.push({ key: code, label: "Employee", options: [...people].map(([c, n]) => ({ value: `=${c}`, label: `${c} · ${n}` })) });
  }
  for (const f of payload.filters ?? []) {
    const values = distinct(f.key);
    if (values.length > 0) fields.push({ key: f.key, label: f.label, options: (f.values ?? values).map((v) => ({ value: `=${v}`, label: v })) });
  }
  return fields;
}

const places = (v: string) => (v.includes(".") ? v.length - v.indexOf(".") - 1 : 0);

function sum(rows: Row[], key: string) {
  return rows.reduce((t, r) => {
    const v = text(r[key]);
    return /^-?\d+(\.\d+)?$/.test(v) ? t.plus(v) : t;
  }, new Decimal(0));
}

/** A headline figure over the rows left, or null when it can't be worked out from them. */
function headline(rule: string | undefined, rows: Row[], was: string): string | null {
  if (!rule) return null;
  if (rule === "count") return String(rows.length);
  const [kind, spec] = [rule.slice(0, rule.indexOf(":")), rule.slice(rule.indexOf(":") + 1)];
  if (kind === "sum") {
    const total = sum(rows, spec);
    return places(was) > 0 ? total.toFixed(places(was)) : total.toString();
  }
  if (kind === "distinct") return String(new Set(rows.map((r) => text(r[spec]))).size);
  const [key, is] = spec.split("=");
  return String(rows.filter((r) => (is === undefined ? text(r[key]) !== "" : text(r[key]) === is)).length);
}

/**
 * Applies the reader's filters and columns to a report. The screen and the
 * Excel/CSV download both use it, so the file holds what the screen shows:
 * totals and headline figures are worked out again from the rows left, and
 * subtotal rows (which would no longer add up) are dropped.
 */
export function applyReportView(payload: HrReportPayload, view: ReportView): HrReportPayload {
  const filters = activeFilters(view.filters);
  const query = (view.query ?? "").trim().toLowerCase();
  const typeOf = (key: string) => payload.columns.find((c) => c.key === key)?.type;
  let { rows, totals, summary, filterNote } = payload;

  if (query || Object.keys(filters).length > 0) {
    rows = rows.filter(
      (r) =>
        !r._subtotal &&
        Object.entries(filters).every(([k, f]) => matchesFilter(r[k], f, typeOf(k))) &&
        (!query || payload.columns.some((c) => text(r[c.key]).toLowerCase().includes(query)))
    );
    if (payload.columns[0]?.key === "sr") rows = rows.map((r, i) => ({ ...r, sr: i + 1 }));
    if (totals) totals = Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, sum(rows, k).toFixed(Math.max(places(v), typeOf(k) === "money" ? 2 : 0))]));
    summary = summary?.flatMap((s) => {
      const value = headline(s.of, rows, s.value);
      return value === null ? [] : [{ ...s, value }];
    });
    const label = (k: string) => payload.filters?.find((f) => f.key === k)?.label ?? payload.columns.find((c) => c.key === k)?.label ?? k;
    const words = [...Object.entries(filters).map(([k, f]) => describeFilter(label(k), f, typeOf(k))), ...(query ? [`Search “${view.query!.trim()}”`] : [])];
    filterNote = `Filtered by ${words.join("; ")}.${filterNote ? ` ${filterNote}` : ""}`;
  }

  const shown = view.columns;
  const columns = shown ? payload.columns.filter((c, i) => i === 0 || shown.includes(c.key)) : payload.columns;
  return { ...payload, rows, totals, summary, filterNote, columns };
}

/** The view as query parameters for the download link. */
export function reportViewParams(view: ReportView): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(activeFilters(view.filters)).map(([k, v]) => [`f.${k}`, v])),
    ...(view.query?.trim() ? { q: view.query.trim() } : {}),
    ...(view.columns ? { columns: view.columns.join(",") } : {}),
  };
}

export function parseReportView(sp: URLSearchParams): ReportView {
  const filters: Filters = {};
  for (const [k, v] of sp) if (k.startsWith("f.")) filters[k.slice(2)] = v.slice(0, 200);
  return { filters, query: sp.get("q")?.slice(0, 200) ?? undefined, columns: sp.has("columns") ? sp.get("columns")!.split(",") : undefined };
}
