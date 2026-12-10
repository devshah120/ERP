import {
  NO_VALUE_OPERATORS,
  aggregationsFor,
  operatorsFor,
  COUNT_PEOPLE,
  COUNT_ROWS,
  type Catalog,
  type FilterRule,
  type ReportCategory,
  type ReportConfig,
} from "@/lib/hr/customReports/types";

/*
 * Rules the builder screen applies as the user goes, mirroring the server's
 * (which checks everything again): what fields the chosen modules offer, and
 * keeping the report free of fields from modules no longer chosen.
 */

export function recordSourceLabel(catalog: Catalog, key: string): string {
  return catalog.recordSources[key] ?? key;
}

export function blankConfig(category: ReportCategory): ReportConfig {
  return {
    name: "",
    description: "",
    category,
    modules: [],
    columns: [],
    displayType: "DETAILED",
    period: { kind: "THIS_MONTH" },
    filters: [],
    groupBy: [],
    aggregations: [],
    sort: null,
    includeExited: false,
    visibility: "PRIVATE",
  };
}

/** Field keys the chosen modules offer. */
export function availableFields(catalog: Catalog, modules: string[]): Set<string> {
  const out = new Set<string>();
  for (const m of catalog.modules) if (modules.includes(m.key)) for (const k of m.fields) if (catalog.fields[k]) out.add(k);
  return out;
}

/** Every field the report reads, wherever it is used. */
export function usedFields(c: ReportConfig): string[] {
  return [...new Set([...c.columns.map((x) => x.key), ...c.filters.flatMap((g) => g.rules.map((r) => r.field)), ...c.groupBy, ...c.aggregations.map((a) => a.field)])];
}

/** The record lists the report reads (more than one can't be combined). */
export function recordSourcesOf(catalog: Catalog, keys: string[]): string[] {
  return [...new Set(keys.map((k) => catalog.fields[k]?.recordSource).filter((s): s is string => Boolean(s)))];
}

/** The record list used by filters / grouping / calculations (not the columns), which locks other record fields in the column picker. */
export function lockedSourceFor(catalog: Catalog, c: ReportConfig): string | null {
  const keys = [...c.filters.flatMap((g) => g.rules.map((r) => r.field)), ...c.groupBy, ...c.aggregations.map((a) => a.field)];
  return recordSourcesOf(catalog, keys)[0] ?? null;
}

/** Drops whatever reads a field that is no longer offered. */
export function prune(catalog: Catalog, c: ReportConfig): ReportConfig {
  const ok = availableFields(catalog, c.modules);
  return {
    ...c,
    columns: c.columns.filter((x) => ok.has(x.key)),
    filters: c.filters.map((g) => ({ ...g, rules: g.rules.filter((r) => ok.has(r.field)) })).filter((g) => g.rules.length > 0),
    groupBy: c.groupBy.filter((k) => ok.has(k) && catalog.fields[k]?.groupable),
    aggregations: c.aggregations.filter((a) => a.field === COUNT_ROWS || a.field === COUNT_PEOPLE || (ok.has(a.field) && aggregationsFor(catalog.fields[a.field].type).includes(a.fn))),
    sort: c.sort && (ok.has(c.sort.field) || c.sort.field.includes(":")) ? c.sort : null,
  };
}

const sameRule = (a: FilterRule, b: FilterRule) => a.field === b.field && a.op === b.op && a.value === b.value;

/** Picks or drops a module, adding or removing its suggested filter and keeping stand-alone modules alone. */
export function toggleModule(catalog: Catalog, c: ReportConfig, key: string): { config: ReportConfig; note?: string } {
  const mod = catalog.modules.find((m) => m.key === key);
  if (!mod) return { config: c };
  let note: string | undefined;
  let modules: string[];
  let filters = c.filters;
  if (c.modules.includes(key)) {
    modules = c.modules.filter((m) => m !== key);
    if (mod.suggestedFilter) filters = filters.map((g) => ({ ...g, rules: g.rules.filter((r) => !sameRule(r, mod.suggestedFilter!)) })).filter((g) => g.rules.length > 0);
  } else {
    const standalone = catalog.modules.filter((m) => m.standalone).map((m) => m.key);
    if (mod.standalone) {
      if (c.modules.length > 0) note = `${mod.label} is listed on its own, so the other modules were cleared.`;
      modules = [key];
    } else {
      if (c.modules.some((m) => standalone.includes(m))) note = "The holiday list can't be combined with other modules, so it was cleared.";
      modules = [...c.modules.filter((m) => !standalone.includes(m)), key];
    }
    if (mod.suggestedFilter && !filters.some((g) => g.rules.some((r) => sameRule(r, mod.suggestedFilter!)))) {
      filters = [...filters, { match: "ALL", rules: [{ ...mod.suggestedFilter }] }];
    }
  }
  return { config: prune(catalog, { ...c, modules, filters }), note };
}

/** First problem with the filters, or null. */
export function filterProblem(catalog: Catalog, c: ReportConfig): string | null {
  for (const g of c.filters) {
    for (const r of g.rules) {
      const f = catalog.fields[r.field];
      if (!f) return "A filter uses a field that is no longer available";
      if (!operatorsFor(f.type, Boolean(f.options?.length)).includes(r.op)) return `Choose a condition for ${f.label}`;
      if (NO_VALUE_OPERATORS.has(r.op)) continue;
      if (!r.value.trim() || (r.op === "between" && !r.value2.trim())) return `Enter a value for the filter on ${f.label}`;
      if ((f.type === "number" || f.type === "money") && (!/^-?\d+(\.\d+)?$/.test(r.value.trim()) || (r.op === "between" && !/^-?\d+(\.\d+)?$/.test(r.value2.trim())))) return `Enter a number for ${f.label}`;
    }
  }
  return null;
}

/** First reason the report can't run, or null. */
export function configProblem(catalog: Catalog | null, c: ReportConfig): string | null {
  if (!catalog) return "Loading fields…";
  if (c.modules.length === 0) return "Choose at least one module";
  if (c.columns.length === 0) return "Choose at least one column";
  const sources = recordSourcesOf(catalog, usedFields(c));
  if (sources.length > 1) return `${sources.map((s) => recordSourceLabel(catalog, s)).join(" and ")} each list many rows per person and can't be in one report. Remove one of them.`;
  const p = c.period;
  if (p.kind === "MONTH" && !p.from) return "Choose the month";
  if (p.kind === "MONTHS" && (!p.from || !p.to)) return "Choose the first and last month";
  if (p.kind === "DATES" && (!p.from || !p.to)) return "Choose the start and end dates";
  if (p.kind === "FY" && !p.from) return "Choose the financial year";
  return filterProblem(catalog, c);
}

/** The part of the report that changes its figures (not column widths), to know when to fetch again. */
export function runKey(c: ReportConfig): string {
  return JSON.stringify({ ...c, name: "", description: "", visibility: "", columns: c.columns.map((x) => [x.key, x.label]) });
}
