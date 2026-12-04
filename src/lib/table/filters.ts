import Decimal from "decimal.js";

/**
 * One column filter, as text, the same on the screen, in the URL and on the
 * server:
 *   text      "abc" contains · "=Abc" exactly (what a dropdown sends) · "=" blank
 *   number    "5" · ">100" · "<=50" · "10-20"
 *   date      "2026-04-01..2026-04-30", either side may be left out
 * A half-typed filter (">" alone) matches everything rather than nothing.
 */
export type FilterType = "text" | "number" | "money" | "date" | "datetime" | string | undefined;

export type Filters = Record<string, string>;

const NUMBER = /^-?\d+(\.\d+)?$/;
const isNumeric = (type: FilterType) => type === "number" || type === "money";
const isDate = (type: FilterType) => type === "date" || type === "datetime";

function localDay(value: string, type: FilterType): string {
  // A plain date is stored as UTC midnight; a moment belongs to the viewer's day.
  if (type === "date" || !value.includes("T")) return value.slice(0, 10);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function matchesNumber(value: string, filter: string): boolean {
  const f = filter.replace(/[,\s₹]/g, "");
  const range = /^(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)$/.exec(f);
  const cmp = /^(>=|<=|>|<|=)?(-?\d+(?:\.\d+)?)$/.exec(f);
  if (!range && !cmp) return true;
  const n = value.replace(/,/g, "");
  if (!NUMBER.test(n)) return false;
  const v = new Decimal(n);
  if (range) return v.gte(range[1]) && v.lte(range[2]);
  const [, op, to] = cmp!;
  if (op === ">") return v.gt(to);
  if (op === ">=") return v.gte(to);
  if (op === "<") return v.lt(to);
  if (op === "<=") return v.lte(to);
  return v.eq(to);
}

export function matchesFilter(raw: unknown, filter: string, type?: FilterType): boolean {
  const f = filter.trim();
  if (!f) return true;
  const value = raw === null || raw === undefined ? "" : String(raw).trim();
  if (f === "=") return value === "";
  if (isDate(type)) {
    const [from, to = from] = f.includes("..") ? f.split("..") : [f];
    const day = localDay(value, type);
    if (!day) return false;
    return (!from || day >= from) && (!to || day <= to);
  }
  if (isNumeric(type)) return matchesNumber(value, f);
  if (f.startsWith("=")) return value.toLowerCase() === f.slice(1).trim().toLowerCase();
  return value.toLowerCase().includes(f.toLowerCase());
}

/** The filters that actually narrow something ("" is no filter, ".." an empty date range). */
export function activeFilters(filters: Filters): Filters {
  return Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim() !== "" && v !== ".."));
}

/** Words for a filter, for a chip or a report's note: "Department: Sales". */
export function describeFilter(label: string, filter: string, type?: FilterType): string {
  if (filter === "=") return `${label}: blank`;
  if (isDate(type)) {
    const day = (s: string) => s.split("-").reverse().join("/");
    const [from, to = from] = filter.split("..");
    if (from && to) return from === to ? `${label}: ${day(from)}` : `${label}: ${day(from)} to ${day(to)}`;
    return from ? `${label}: from ${day(from)}` : `${label}: up to ${day(to)}`;
  }
  if (isNumeric(type)) return `${label}: ${filter}`;
  return filter.startsWith("=") ? `${label}: ${filter.slice(1)}` : `${label} has “${filter}”`;
}

/**
 * The distinct values of a column when a dropdown suits it better than typing:
 * a few values, shared by several rows. Null otherwise.
 */
export function dropdownValues(values: unknown[], max = 25): string[] | null {
  const texts = values.map((v) => (v === null || v === undefined ? "" : String(v).trim())).filter(Boolean);
  const distinct = [...new Set(texts)];
  if (distinct.length === 0 || distinct.length > max || distinct.some((v) => v.length > 60)) return null;
  if (distinct.length > 3 && distinct.length * 2 > texts.length) return null;
  return distinct.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
