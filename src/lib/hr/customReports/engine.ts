import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { hasPermission, type AuthContext } from "@/lib/auth/context";
import { businessTimeZone } from "@/lib/hr/common";
import { todayIn } from "@/lib/hr/calendar";
import { buildCategory, dec, type CategoryDef, type FieldSpec, type Lookups, type RowCtx } from "./fields";
import { contractorRows, employeeRows, type Env, type Grain } from "./rows";
import {
  AGG_LABELS,
  COUNT_PEOPLE,
  COUNT_ROWS,
  NO_VALUE_OPERATORS,
  aggregationsFor,
  humanize,
  monthText,
  operatorLabel,
  operatorsFor,
  resolvePeriod,
  type AggFn,
  type Aggregation,
  type Catalog,
  type CatalogField,
  type FieldType,
  type FilterGroup,
  type FilterRule,
  type ReportConfig,
  type ReportResult,
  type ResultColumn,
  type CatalogModule,
} from "./types";

/*
 * Runs a custom report: checks what the reader may see, picks the row grain,
 * loads and joins the data (rows.ts), filters, groups, adds up (decimal.js,
 * never floats), sorts and pages. Everything happens on the server; the screen
 * only receives the page it shows.
 */

type Row = Record<string, unknown>;

/** Fields that read a second record too (a worker's wage falls back to the contractor's), so they are never applied before rows are joined. */
const CROSS_SOURCE: ReadonlySet<string> = new Set(["w.dailyWage", "w.shift", "w.shiftStart", "w.shiftEnd", "w.fullDayHours"]);

/* ------------------------------------------------------------------ */
/* Access                                                              */
/* ------------------------------------------------------------------ */

const allowedModule = (ctx: AuthContext, perms: string[]) => perms.some((p) => hasPermission(ctx, p));

/** Field keys the user may read in this category: the fields of every module they can open, plus who / when. */
export function readableFields(def: CategoryDef, ctx: AuthContext): Set<string> {
  const out = new Set<string>();
  const modules = def.modules.filter((m) => allowedModule(ctx, m.permissions));
  for (const m of modules) for (const k of m.fields) out.add(k);
  if (modules.length > 0) for (const k of def.identity) out.add(k);
  return out;
}

/** What the builder offers this user: only modules and fields they may read. */
export async function catalogFor(ctx: AuthContext, category: ReportConfig["category"]): Promise<Catalog> {
  const def = await buildCategory(ctx.businessId, category);
  const readable = readableFields(def, ctx);
  const allowed = def.modules.filter((m) => allowedModule(ctx, m.permissions));
  const modules: CatalogModule[] = allowed.map((m) => ({ key: m.key, label: m.label, section: m.section, description: m.description, standalone: m.standalone, suggestedFilter: m.suggestedFilter, fields: m.fields.filter((k) => def.fields.has(k)) }));
  // Without the master module, who a row is about still has to be choosable.
  if (category === "EMPLOYEE" && modules.length > 0 && !modules.some((m) => m.key === "employee")) {
    modules.unshift({ key: "employee-basic", section: "Employees", label: "Employee (basic)", description: "Who each row is about: code, name, department and designation.", fields: def.identity.filter((k) => k.startsWith("emp.")) });
  }
  const fields: Record<string, CatalogField> = {};
  for (const k of readable) {
    const s = def.fields.get(k);
    if (!s) continue;
    const kind = def.sources[s.source]?.kind ?? "base";
    fields[k] = { key: k, label: s.label, type: s.type, options: s.options ? [...s.options] : undefined, groupable: Boolean(s.groupable), level: kind, recordSource: kind === "record" ? s.source : undefined, hint: s.hint };
  }
  return {
    category,
    modules,
    fields,
    locked: def.modules.filter((m) => !allowedModule(ctx, m.permissions)).map((m) => ({ label: m.label, section: m.section })),
    peopleLabel: def.peopleLabel,
    recordSources: Object.fromEntries(Object.values(def.sources).filter((x) => x.kind === "record").map((x) => [x.key, x.label])),
  };
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

const blank = (v: unknown) => v === null || v === undefined || v === "";
const NUM = /^-?\d+(\.\d+)?$/;

function checkRule(rule: FilterRule, spec: FieldSpec) {
  const allowed = operatorsFor(spec.type, Boolean(spec.options?.length));
  if (!allowed.includes(rule.op)) throw AppError.badRequest(`"${operatorLabel(rule.op, spec.type)}" can't be used on ${spec.label}`, "BAD_FILTER");
  if (NO_VALUE_OPERATORS.has(rule.op)) return;
  const values = rule.op === "between" ? [rule.value, rule.value2] : [rule.value];
  for (const v of values) {
    const t = (v ?? "").trim();
    if (!t) throw AppError.badRequest(`Enter a value for the filter on ${spec.label}`, "BAD_FILTER");
    if ((spec.type === "number" || spec.type === "money") && !NUM.test(t)) throw AppError.badRequest(`Enter a number for the filter on ${spec.label}`, "BAD_FILTER");
    if (spec.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw AppError.badRequest(`Enter a date for the filter on ${spec.label}`, "BAD_FILTER");
    if (spec.type === "month" && !/^\d{4}-\d{2}$/.test(t)) throw AppError.badRequest(`Choose a month for the filter on ${spec.label}`, "BAD_FILTER");
  }
}

function cmp(a: unknown, b: string, type: FieldType): number {
  if (type === "number" || type === "money") return dec(a).comparedTo(dec(b));
  const x = String(a);
  return x < b ? -1 : x > b ? 1 : 0;
}

export function testRule(v: unknown, type: FieldType, rule: FilterRule): boolean {
  if (rule.op === "empty") return blank(v);
  if (rule.op === "notEmpty") return !blank(v);
  const val = (rule.value ?? "").trim();
  if (type === "boolean") {
    if (blank(v)) return false;
    const want = /^(true|yes|1)$/i.test(val);
    return Boolean(v) === want;
  }
  if (blank(v)) return rule.op === "neq" || rule.op === "notContains";
  if (type === "text") {
    const a = String(v).toLowerCase();
    const b = val.toLowerCase();
    if (rule.op === "eq") return a === b;
    if (rule.op === "neq") return a !== b;
    if (rule.op === "contains") return a.includes(b);
    if (rule.op === "notContains") return !a.includes(b);
    return false;
  }
  if (rule.op === "eq") return cmp(v, val, type) === 0;
  if (rule.op === "neq") return cmp(v, val, type) !== 0;
  if (rule.op === "gt") return cmp(v, val, type) > 0;
  if (rule.op === "gte") return cmp(v, val, type) >= 0;
  if (rule.op === "lt") return cmp(v, val, type) < 0;
  if (rule.op === "lte") return cmp(v, val, type) <= 0;
  if (rule.op === "between") {
    const lo = val;
    const hi = (rule.value2 ?? "").trim();
    const [a, b] = cmp(lo, hi, type) <= 0 ? [lo, hi] : [hi, lo];
    return cmp(v, a, type) >= 0 && cmp(v, b, type) <= 0;
  }
  return false;
}

function groupPasses(g: FilterGroup, value: (k: string) => unknown, typeOf: (k: string) => FieldType): boolean {
  if (g.rules.length === 0) return true;
  const test = (r: FilterRule) => testRule(value(r.field), typeOf(r.field), r);
  return g.match === "ANY" ? g.rules.some(test) : g.rules.every(test);
}

const FMT_OP = (r: FilterRule, spec: FieldSpec) => {
  const show = (v: string) => (spec.type === "month" && /^\d{4}-\d{2}$/.test(v) ? monthText({ year: Number(v.slice(0, 4)), month: Number(v.slice(5)) }) : spec.type === "boolean" ? (/^(true|yes|1)$/i.test(v) ? "Yes" : "No") : v);
  if (NO_VALUE_OPERATORS.has(r.op)) return `${spec.label} ${operatorLabel(r.op, spec.type).toLowerCase()}`;
  if (r.op === "between") return `${spec.label} between ${show(r.value)} and ${show(r.value2)}`;
  return `${spec.label} ${operatorLabel(r.op, spec.type).toLowerCase()} ${show(r.value)}`;
};

export function describeFilters(groups: FilterGroup[], fields: Map<string, FieldSpec>): string {
  const parts = groups
    .filter((g) => g.rules.length > 0)
    .map((g) => {
      const words = g.rules.map((r) => (fields.get(r.field) ? FMT_OP(r, fields.get(r.field)!) : r.field));
      const joined = words.join(g.match === "ANY" ? " OR " : " AND ");
      return words.length > 1 && groups.length > 1 ? `(${joined})` : joined;
    });
  return parts.join(" AND ");
}

/* ------------------------------------------------------------------ */
/* Aggregation & sorting                                               */
/* ------------------------------------------------------------------ */

function aggregate(values: unknown[], fn: AggFn, type: FieldType): string {
  const present = values.filter((v) => !blank(v));
  if (fn === "count") return String(present.length);
  if (fn === "distinct") return String(new Set(present.map((v) => String(v))).size);
  const nums = present.map((v) => dec(v));
  const places = type === "money" ? 2 : null;
  const out = (d: Decimal) => (places !== null ? d.toFixed(places) : d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString());
  if (nums.length === 0) return places !== null ? "0.00" : "0";
  if (fn === "sum") return out(nums.reduce((t, n) => t.plus(n), new Decimal(0)));
  if (fn === "avg") return out(nums.reduce((t, n) => t.plus(n), new Decimal(0)).div(nums.length));
  if (fn === "min") return out(Decimal.min(...nums));
  return out(Decimal.max(...nums));
}

function compare(a: unknown, b: unknown, type: FieldType): number {
  const ea = blank(a);
  const eb = blank(b);
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1; // blanks last
  if (type === "number" || type === "money") return dec(a).comparedTo(dec(b));
  if (type === "boolean") return Number(Boolean(b)) - Number(Boolean(a));
  return String(a).localeCompare(String(b), "en-IN", { numeric: true, sensitivity: "base" });
}

/* ------------------------------------------------------------------ */
/* Grain                                                               */
/* ------------------------------------------------------------------ */

function grainFor(def: CategoryDef, sources: Set<string>): Grain {
  const records = [...sources].filter((s) => def.sources[s]?.kind === "record");
  if (records.length > 1) {
    const names = records.map((s) => def.sources[s].label).join(" and ");
    throw AppError.badRequest(`${names} each list many rows per person, so they can't be in one report. Keep one of them, or use the per-employee totals (e.g. "Total outstanding advance", "Assets held now").`, "GRAIN_CONFLICT");
  }
  if (sources.has("holiday") && [...sources].some((s) => s !== "holiday" && s !== "period")) {
    throw AppError.badRequest("The holiday list is not per employee: report it on its own, with only holiday fields and the month.", "GRAIN_CONFLICT");
  }
  if (records.length === 1) return { kind: "record", source: records[0] };
  const months = [...sources].some((s) => def.sources[s]?.kind === "month");
  if (def.category === "EMPLOYEE") return months ? { kind: "month", dims: ["E", "M"] } : { kind: "base", dims: ["E"] };
  if (months) return { kind: "month", dims: ["C", "W", "M"] };
  const c = sources.has("contractor");
  const w = sources.has("worker");
  return { kind: "base", dims: c && w ? ["C", "W"] : w ? ["W"] : ["C"] };
}

function grainNote(def: CategoryDef, g: Grain): string {
  if (g.kind === "record") {
    const label = def.sources[g.source]?.label.toLowerCase() ?? "record";
    return g.source === "holiday" ? "One row per holiday" : `One row per entry in ${label}`;
  }
  if (def.category === "EMPLOYEE") return g.kind === "month" ? "One row per employee per month" : "One row per employee";
  if (g.kind === "month") return "One row per worker per contractor per month";
  const d = g.dims.join("");
  return d === "CW" ? "One row per worker per contractor" : d === "W" ? "One row per worker" : "One row per contractor";
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

export interface RunOptions {
  page: number;
  pageSize: number;
  /** Every row (exports); paging is ignored. */
  all?: boolean;
}

/** Detailed rows carry `_subtotal` / `_bold` marks, which exports use. */
export type RunOutput = ReportResult;

export async function runReport(ctx: AuthContext, config: ReportConfig, opts: RunOptions): Promise<RunOutput> {
  const def = await buildCategory(ctx.businessId, config.category);
  const readable = readableFields(def, ctx);
  const issues: ReportResult["issues"] = [];
  const known = (k: string) => def.fields.has(k);
  const ok = (k: string) => known(k) && readable.has(k);
  const dropped = new Set<string>();
  const keep = (k: string) => {
    if (ok(k)) return true;
    if (known(k)) dropped.add(def.fields.get(k)!.label);
    return false;
  };

  const columns = config.columns.filter((c) => keep(c.key));
  const filters: FilterGroup[] = config.filters.map((g) => ({ match: g.match, rules: g.rules.filter((r) => keep(r.field)) })).filter((g) => g.rules.length > 0);
  const groupBy = [...new Set(config.groupBy.filter((k) => keep(k) && def.fields.get(k)!.groupable))];
  const aggs: Aggregation[] = config.aggregations.filter((a) => a.field === COUNT_ROWS || a.field === COUNT_PEOPLE || (keep(a.field) && aggregationsFor(def.fields.get(a.field)!.type).includes(a.fn)));
  if (dropped.size > 0) issues.push({ level: "warning", message: `Left out because you don't have access to them: ${[...dropped].join(", ")}.` });
  if (columns.length === 0) throw AppError.badRequest("Choose at least one column you have access to", "NO_COLUMNS");
  for (const g of filters) for (const r of g.rules) checkRule(r, def.fields.get(r.field)!);

  const summaryMode = config.displayType === "SUMMARY";
  const usedKeys = new Set<string>([...columns.map((c) => c.key), ...filters.flatMap((g) => g.rules.map((r) => r.field)), ...groupBy, ...aggs.map((a) => a.field).filter((k) => known(k))]);
  if (config.sort?.field && known(config.sort.field) && readable.has(config.sort.field)) usedKeys.add(config.sort.field);
  const sources = new Set([...usedKeys].map((k) => def.fields.get(k)!.source));
  const grain = grainFor(def, sources);

  const tz = await businessTimeZone(ctx.businessId);
  const today = todayIn(tz);
  let period;
  try {
    period = resolvePeriod(config.period, today);
  } catch (e) {
    throw AppError.badRequest((e as Error).message, "BAD_PERIOD");
  }
  if (grain.kind === "month" && period.months && period.months.length > 36) {
    throw AppError.badRequest("A month-by-month report can cover up to 36 months. Choose a shorter period.", "PERIOD_TOO_LONG");
  }

  const restricted = !ctx.permissions.includes("*") && ctx.branchIds.length > 0;
  const env: Env = { ctx, businessId: ctx.businessId, period, today, includeExited: config.includeExited, branches: restricted ? new Set(ctx.branchIds.map(String)) : null };

  // Filter groups that only read one base record are applied while loading (fewer rows to join).
  const typeOf = (k: string) => def.fields.get(k)!.type;
  const pushdown = (source: string) => {
    const groups = filters.filter((g) => g.rules.every((r) => def.fields.get(r.field)!.source === source && !CROSS_SOURCE.has(r.field)));
    return (r: RowCtx, L: Lookups) => groups.every((g) => groupPasses(g, (k) => def.fields.get(k)!.get(r, L), typeOf));
  };
  const loaded =
    def.category === "EMPLOYEE"
      ? await employeeRows(env, sources, grain, pushdown("emp"))
      : await contractorRows(env, sources, grain, pushdown("contractor"), pushdown("worker"));
  const { rows: ctxRows, lookups } = loaded;

  // Values of every field the report reads, then the filters.
  const specs = [...usedKeys].map((k) => def.fields.get(k)!);
  let rows: Row[] = ctxRows.map((r) => {
    const out: Row = { _p: def.personOf(r) };
    for (const s of specs) out[s.key] = s.get(r, lookups);
    return out;
  });
  const recordCountBefore = rows.length;
  if (filters.length > 0) rows = rows.filter((row) => filters.every((g) => groupPasses(g, (k) => row[k], typeOf)));

  const label = (k: string) => columns.find((c) => c.key === k)?.label || def.fields.get(k)?.label || k;
  const aggLabel = (a: Aggregation) =>
    a.field === COUNT_ROWS ? "Records" : a.field === COUNT_PEOPLE ? def.peopleLabel : a.fn === "sum" ? `Total ${label(a.field)}` : `${AGG_LABELS[a.fn]} of ${label(a.field)}`;
  const aggType = (a: Aggregation): FieldType => (a.field === COUNT_ROWS || a.field === COUNT_PEOPLE || a.fn === "count" || a.fn === "distinct" ? "number" : typeOf(a.field));
  const aggValue = (set: Row[], a: Aggregation) =>
    a.field === COUNT_ROWS ? String(set.length) : a.field === COUNT_PEOPLE ? String(new Set(set.map((r) => r._p).filter(Boolean)).size) : aggregate(set.map((r) => r[a.field]), a.fn, typeOf(a.field));
  const aggKey = (a: Aggregation) => `${a.fn}:${a.field}`;

  const hasPeople = def.category === "EMPLOYEE" ? grain.kind !== "record" || grain.source !== "holiday" : grain.kind !== "base" || grain.dims.includes("W");
  // Headline figures: what the user asked to add up, or rows / people and every amount.
  const summaryAggs: Aggregation[] =
    aggs.length > 0
      ? aggs
      : [
          { field: COUNT_ROWS, fn: "count" as AggFn },
          ...(hasPeople && grain.kind !== "base" ? [{ field: COUNT_PEOPLE, fn: "distinct" as AggFn }] : []),
          ...columns.filter((c) => def.fields.get(c.key)!.total === "sum").map((c) => ({ field: c.key, fn: "sum" as AggFn })),
        ];
  const summary = summaryAggs.slice(0, 12).map((a) => ({ label: aggLabel(a), value: aggValue(rows, a), type: aggType(a) }));

  let outColumns: ResultColumn[];
  let outRows: Row[];
  let totals: Record<string, string> = {};
  const sortField = config.sort?.field;
  const dir = config.sort?.dir === "desc" ? -1 : 1;

  if (summaryMode) {
    const groupCols: ResultColumn[] = groupBy.map((k) => ({ key: k, label: label(k), type: typeOf(k), width: columns.find((c) => c.key === k)?.width || undefined }));
    const aggCols: ResultColumn[] = summaryAggs.map((a) => ({ key: aggKey(a), label: aggLabel(a), type: aggType(a) }));
    outColumns = [...groupCols, ...aggCols];
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify(groupBy.map((g) => r[g] ?? null));
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    outRows = [...groups.values()].map((set) => {
      const out: Row = {};
      for (const g of groupBy) out[g] = set[0][g] ?? null;
      for (const a of summaryAggs) out[aggKey(a)] = aggValue(set, a);
      return out;
    });
    if (groupBy.length === 0 && outRows.length === 0) outRows = [Object.fromEntries(summaryAggs.map((a) => [aggKey(a), aggValue([], a)]))];
    const sortCol = outColumns.find((c) => c.key === sortField);
    outRows.sort((a, b) => {
      if (sortCol) {
        const c = compare(a[sortCol.key], b[sortCol.key], sortCol.type) * dir;
        if (c !== 0) return c;
      }
      for (const g of groupCols) {
        const c = compare(a[g.key], b[g.key], g.type);
        if (c !== 0) return c;
      }
      return 0;
    });
    if (groupBy.length > 0) for (const a of summaryAggs) totals[aggKey(a)] = aggValue(rows, a);
  } else {
    outColumns = columns.map((c) => ({ key: c.key, label: label(c.key), type: typeOf(c.key), width: c.width || undefined }));
    const sortCol = sortField && def.fields.has(sortField) && readable.has(sortField) ? { key: sortField, type: typeOf(sortField) } : { key: columns[0].key, type: typeOf(columns[0].key) };
    rows.sort((a, b) => {
      for (const g of groupBy) {
        const c = compare(a[g], b[g], typeOf(g));
        if (c !== 0) return c;
      }
      return compare(a[sortCol.key], b[sortCol.key], sortCol.type) * dir;
    });
    // A column's total: the calculation asked for it, else a plain sum of amounts and days.
    const totalFn = new Map<string, AggFn>();
    for (const c of columns) {
      const asked = aggs.find((a) => a.field === c.key);
      if (asked) totalFn.set(c.key, asked.fn);
      else if (def.fields.get(c.key)!.total === "sum") totalFn.set(c.key, "sum");
    }
    const totalsOf = (set: Row[]) => Object.fromEntries([...totalFn].map(([k, fn]) => [k, aggregate(set.map((r) => r[k]), fn, typeOf(k))]));
    totals = totalFn.size > 0 && rows.length > 0 ? totalsOf(rows) : {};
    const strip = (r: Row): Row => Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null]));
    if (groupBy.length > 0) {
      outRows = [];
      let start = 0;
      const keyOf = (r: Row) => JSON.stringify(groupBy.map((g) => r[g] ?? null));
      for (let i = 1; i <= rows.length; i++) {
        if (i === rows.length || keyOf(rows[i]) !== keyOf(rows[start])) {
          const set = rows.slice(start, i);
          outRows.push(...set.map(strip));
          const name = groupBy.map((g) => displayValue(set[0][g], typeOf(g)) || "Not set").join(" · ");
          outRows.push({ ...totalsOf(set), [columns[0].key]: `Subtotal: ${name} (${set.length})`, _subtotal: true, _bold: true });
          start = i;
        }
      }
    } else {
      outRows = rows.map(strip);
    }
  }

  const total = outRows.length;
  const pageSize = opts.all ? Math.max(total, 1) : opts.pageSize;
  const page = opts.all ? 1 : Math.min(Math.max(1, opts.page), Math.max(1, Math.ceil(total / pageSize)));
  const pageRows = opts.all ? outRows : outRows.slice((page - 1) * pageSize, page * pageSize);
  const note = describeFilters(filters, def.fields);

  return {
    title: config.name || "Custom report",
    columns: outColumns,
    rows: pageRows,
    total,
    page,
    pageSize,
    totals,
    summary,
    recordCount: rows.length,
    periodLabel: grain.kind === "base" && !sources.has("leaveBal") ? "As of today" : period.label,
    grainNote: grainNote(def, grain) + (recordCountBefore !== rows.length ? ` · ${rows.length.toLocaleString("en-IN")} of ${recordCountBefore.toLocaleString("en-IN")} match the filters` : ""),
    issues,
    filterNote: note ? `Filtered by ${note}.` : "",
  };
}

/** How a value reads in a file or a subtotal label. */
export function displayValue(v: unknown, type: FieldType): string {
  if (blank(v)) return "";
  if (type === "boolean") return v ? "Yes" : "No";
  if (type === "month" && /^\d{4}-\d{2}$/.test(String(v))) return monthText({ year: Number(String(v).slice(0, 4)), month: Number(String(v).slice(5)) });
  return String(v);
}

export { humanize };
