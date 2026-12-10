import { z } from "zod";

/*
 * Custom Report Builder: what a saved report is and the rules every part of
 * the builder shares. Pure and client-safe, so the builder screen and the
 * server validate a report the same way. The fields themselves come from the
 * server (fields.ts), built from the workspace's own masters.
 */

export const REPORT_CATEGORIES = ["EMPLOYEE", "CONTRACTOR"] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export const CATEGORY_LABELS: Record<ReportCategory, string> = { EMPLOYEE: "Employee Reports", CONTRACTOR: "Contractor Reports" };

export const DISPLAY_TYPES = ["SUMMARY", "DETAILED"] as const;
export type DisplayType = (typeof DISPLAY_TYPES)[number];
export const DISPLAY_LABELS: Record<DisplayType, string> = { SUMMARY: "Summary", DETAILED: "Detailed" };

export const VISIBILITIES = ["PRIVATE", "SHARED"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** How a value is shown, filtered and added up. Lists of fixed choices are "text" with `options`. */
export type FieldType = "text" | "number" | "money" | "date" | "month" | "time" | "boolean";

export const OPERATORS = ["eq", "neq", "contains", "notContains", "gt", "gte", "lt", "lte", "between", "empty", "notEmpty"] as const;
export type Operator = (typeof OPERATORS)[number];
export const OPERATOR_LABELS: Record<Operator, string> = {
  eq: "Equals",
  neq: "Not equals",
  contains: "Contains",
  notContains: "Does not contain",
  gt: "Greater than",
  gte: "Greater than or equal",
  lt: "Less than",
  lte: "Less than or equal",
  between: "Between",
  empty: "Is empty",
  notEmpty: "Is not empty",
};

/** The operators that make sense for a type: no "greater than" on names, no "contains" on amounts. */
export function operatorsFor(type: FieldType, hasOptions = false): Operator[] {
  if (type === "boolean") return ["eq", "empty", "notEmpty"];
  if (type === "number" || type === "money") return ["eq", "neq", "gt", "gte", "lt", "lte", "between", "empty", "notEmpty"];
  if (type === "date" || type === "month" || type === "time") return ["eq", "neq", "gt", "lt", "between", "empty", "notEmpty"];
  if (hasOptions) return ["eq", "neq", "empty", "notEmpty"];
  return ["eq", "neq", "contains", "notContains", "empty", "notEmpty"];
}

/** Date operators read better as before / after. */
export function operatorLabel(op: Operator, type: FieldType): string {
  if (type === "date" || type === "month" || type === "time") {
    if (op === "gt") return "After";
    if (op === "lt") return "Before";
    if (op === "eq") return "On";
    if (op === "neq") return "Not on";
  }
  return OPERATOR_LABELS[op];
}

export const NO_VALUE_OPERATORS: ReadonlySet<Operator> = new Set(["empty", "notEmpty"]);

export const AGG_FNS = ["sum", "avg", "min", "max", "count", "distinct"] as const;
export type AggFn = (typeof AGG_FNS)[number];
export const AGG_LABELS: Record<AggFn, string> = { sum: "Sum", avg: "Average", min: "Minimum", max: "Maximum", count: "Count", distinct: "Distinct count" };

/** Calculations allowed on a type: amounts and days add up; names and dates are only counted. */
export function aggregationsFor(type: FieldType): AggFn[] {
  return type === "number" || type === "money" ? ["sum", "avg", "min", "max", "count", "distinct"] : ["count", "distinct"];
}

/** Special aggregation targets: every row, and every distinct employee / worker. */
export const COUNT_ROWS = "@rows";
export const COUNT_PEOPLE = "@people";

export const PERIOD_KINDS = ["THIS_MONTH", "LAST_MONTH", "MONTH", "MONTHS", "THIS_FY", "LAST_FY", "FY", "DATES", "ALL"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const PERIOD_LABELS: Record<PeriodKind, string> = {
  THIS_MONTH: "This month",
  LAST_MONTH: "Last month",
  MONTH: "A month",
  MONTHS: "Range of months",
  THIS_FY: "This financial year",
  LAST_FY: "Last financial year",
  FY: "A financial year",
  DATES: "Date range",
  ALL: "All dates",
};

/** Most months a report that lists employee-months (attendance, payslips) may cover. */
export const MAX_PERIOD_MONTHS = 36;
export const MAX_GROUP_BY = 3;
export const MAX_COLUMNS = 80;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31");
const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12");

export const periodSchema = z.object({
  kind: z.enum(PERIOD_KINDS),
  /** MONTH: "YYYY-MM"; MONTHS: from/to "YYYY-MM"; DATES: from/to "YYYY-MM-DD"; FY: from = start year "YYYY". */
  from: z.string().trim().max(10).optional(),
  to: z.string().trim().max(10).optional(),
});
export type ReportPeriod = z.infer<typeof periodSchema>;

export const ruleSchema = z.object({
  field: z.string().trim().min(1).max(120),
  op: z.enum(OPERATORS),
  value: z.string().max(200).optional().default(""),
  value2: z.string().max(200).optional().default(""),
});
export type FilterRule = z.infer<typeof ruleSchema>;

export const filterGroupSchema = z.object({
  /** ALL: every rule must hold (AND). ANY: one is enough (OR). Groups are joined with AND. */
  match: z.enum(["ALL", "ANY"]).default("ALL"),
  rules: z.array(ruleSchema).max(30).default([]),
});
export type FilterGroup = z.infer<typeof filterGroupSchema>;

export const columnSchema = z.object({
  key: z.string().trim().min(1).max(120),
  /** A heading of the user's own; blank = the field's name. */
  label: z.string().trim().max(80).optional().default(""),
  /** Width in pixels the user dragged the column to; 0 = automatic. */
  width: z.number().int().min(0).max(1200).optional().default(0),
});
export type ReportColumn = z.infer<typeof columnSchema>;

export const aggregationSchema = z.object({ field: z.string().trim().min(1).max(120), fn: z.enum(AGG_FNS) });
export type Aggregation = z.infer<typeof aggregationSchema>;

export const reportConfigSchema = z.object({
  name: z.string().trim().min(1, "Give the report a name").max(120),
  description: z.string().trim().max(500).optional().default(""),
  category: z.enum(REPORT_CATEGORIES),
  modules: z.array(z.string().trim().min(1).max(60)).max(60).default([]),
  columns: z.array(columnSchema).min(1, "Choose at least one column").max(MAX_COLUMNS),
  displayType: z.enum(DISPLAY_TYPES).default("DETAILED"),
  period: periodSchema.default({ kind: "THIS_MONTH" }),
  filters: z.array(filterGroupSchema).max(10).default([]),
  groupBy: z.array(z.string().trim().min(1).max(120)).max(MAX_GROUP_BY).default([]),
  aggregations: z.array(aggregationSchema).max(60).default([]),
  sort: z.object({ field: z.string().trim().max(120), dir: z.enum(["asc", "desc"]) }).nullable().optional().default(null),
  /** Employee reports: list people who have left too (records such as claims always show). Contractor reports: inactive contractors and workers. */
  includeExited: z.boolean().default(false),
  visibility: z.enum(VISIBILITIES).default("PRIVATE"),
});
export type ReportConfig = z.infer<typeof reportConfigSchema>;

/** A report being built: the name may still be blank while previewing. */
export const draftConfigSchema = reportConfigSchema.extend({ name: z.string().trim().max(120).default("") });

export const runRequestSchema = z.object({
  config: draftConfigSchema,
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(500).default(50),
});

export const exportRequestSchema = z.object({
  config: draftConfigSchema,
  format: z.enum(["xlsx", "csv", "pdf"]),
});

/* ------------------------------------------------------------------ */
/* What the server sends                                               */
/* ------------------------------------------------------------------ */

export interface CatalogField {
  key: string;
  label: string;
  type: FieldType;
  /** Fixed choices (statuses, types): filters offer them as a list. */
  options?: string[];
  /** Grouping makes sense (department, month, status…), not on amounts or free text. */
  groupable: boolean;
  /** "base" = one value per employee / contractor / worker; "month" = per month; "record" = per record of the module. */
  level: "base" | "month" | "record";
  /** The record list this field reads, when level is "record" (only one record list per report). */
  recordSource?: string;
  hint?: string;
}

export interface CatalogModule {
  key: string;
  label: string;
  /** The heading it is listed under: Employees, Time & Leave, Payroll… */
  section: string;
  description: string;
  fields: string[];
  /** Can't be combined with other modules (a holiday list has no employee). */
  standalone?: boolean;
  /** A filter added when the module is picked, e.g. Late Coming → late minutes > 0. */
  suggestedFilter?: FilterRule;
}

export interface Catalog {
  category: ReportCategory;
  modules: CatalogModule[];
  fields: Record<string, CatalogField>;
  /** Modules the user can't open, by label, to explain why they are missing. */
  locked: { label: string; section: string }[];
  /** Name of the people counted by COUNT_PEOPLE: Employees or Workers. */
  peopleLabel: string;
  /** Record list key → its name, for explaining why two can't be combined. */
  recordSources: Record<string, string>;
}

export interface ResultColumn {
  key: string;
  label: string;
  type: FieldType;
  width?: number;
}

export interface ReportResult {
  title: string;
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
  /** Rows after filters (before paging); in a summary, the number of groups. */
  total: number;
  page: number;
  pageSize: number;
  totals: Record<string, string>;
  summary: { label: string; value: string; type: FieldType }[];
  /** Records the report was built from, before grouping. */
  recordCount: number;
  periodLabel: string;
  /** One line saying what a row is ("One row per employee per month"). */
  grainNote: string;
  /** The filters in words ("Filtered by Department equals Sales."), or "". */
  filterNote: string;
  issues: { level: "error" | "warning"; message: string }[];
}

export interface SavedReportSummary {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  displayType: DisplayType;
  visibility: Visibility;
  modules: string[];
  columnCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  mine: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

/* ------------------------------------------------------------------ */
/* Period                                                              */
/* ------------------------------------------------------------------ */

export interface YM {
  year: number;
  month: number;
}

export interface ResolvedPeriod {
  /** UTC midnight; null = no limit. */
  from: Date | null;
  to: Date | null;
  label: string;
  /** Every month the period touches; null when the period is open-ended. */
  months: YM[] | null;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthKey = (m: YM) => `${m.year}-${String(m.month).padStart(2, "0")}`;
export const monthText = (m: YM) => `${MONTH_SHORT[m.month - 1]} ${m.year}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0));
const fyOf = (d: Date) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
const fmt = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

function monthsBetween(from: Date, to: Date): YM[] {
  const out: YM[] = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth() + 1;
  const endN = to.getUTCFullYear() * 12 + to.getUTCMonth();
  while (y * 12 + (m - 1) <= endN && out.length <= 600) {
    out.push({ year: y, month: m });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

function parseYm(v: string | undefined): YM | null {
  const r = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(v ?? "");
  return r ? { year: Number(r[1]), month: Number(r[2]) } : null;
}

function parseYmd(v: string | undefined): Date | null {
  if (!ymd.safeParse(v).success) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The dates a period covers, `today` being the workspace's today (UTC midnight). Throws a readable message for an incomplete period. */
export function resolvePeriod(p: ReportPeriod, today: Date): ResolvedPeriod {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth() + 1;
  const range = (from: Date, to: Date, label: string): ResolvedPeriod => {
    if (from > to) throw new Error("The period ends before it starts");
    return { from, to, label, months: monthsBetween(from, to) };
  };
  const month = (ym: YM) => range(utc(ym.year, ym.month, 1), lastDay(ym.year, ym.month), monthText(ym));
  const fy = (start: number) => range(utc(start, 4, 1), utc(start + 1, 3, 31), `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`);
  switch (p.kind) {
    case "THIS_MONTH":
      return month({ year: y, month: m });
    case "LAST_MONTH":
      return month(m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 });
    case "MONTH": {
      const v = parseYm(p.from);
      if (!v) throw new Error("Choose the month");
      return month(v);
    }
    case "MONTHS": {
      const a = parseYm(p.from);
      const b = parseYm(p.to);
      if (!a || !b) throw new Error("Choose the first and last month");
      return range(utc(a.year, a.month, 1), lastDay(b.year, b.month), `${monthText(a)} to ${monthText(b)}`);
    }
    case "THIS_FY":
      return fy(fyOf(today));
    case "LAST_FY":
      return fy(fyOf(today) - 1);
    case "FY": {
      const start = Number(p.from);
      if (!Number.isInteger(start) || start < 2000 || start > 2100) throw new Error("Choose the financial year");
      return fy(start);
    }
    case "DATES": {
      const a = parseYmd(p.from);
      const b = parseYmd(p.to);
      if (!a || !b) throw new Error("Choose the start and end dates");
      return range(a, b, `${fmt(a)} to ${fmt(b)}`);
    }
    case "ALL":
      return { from: null, to: null, label: "All dates", months: null };
  }
}

/** "FULL_TIME" → "Full time": how stored codes are shown and filtered. */
export function humanize(code: string): string {
  const s = String(code ?? "").trim();
  if (!s) return "";
  if (!/^[A-Z0-9_]+$/.test(s)) return s;
  const words = s.toLowerCase().split("_").filter(Boolean).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export { ym as monthParamSchema, ymd as dateParamSchema };
