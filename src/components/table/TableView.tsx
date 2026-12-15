"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import ColumnPicker from "@/components/table/ColumnPicker";
import Select from "@/components/ui/Select";
import { EmptyState } from "@/components/ui/States";
import { IconFilter } from "@/components/icons";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { useColumnVisibility } from "@/lib/table/useColumnVisibility";
import { activeFilters, dropdownValues, matchesFilter, type Filters } from "@/lib/table/filters";

/**
 * Filters under each column and a column picker for a hand-written table,
 * without rewriting its cells:
 *
 *   const view = useTableView("hr-arrears", COLUMNS, rows);      // all rows loaded
 *   const view = useServerTableView("hr-claims", COLUMNS);       // paged: view.params go to the API
 *   <TableTools view={view} />                                   // in the toolbar
 *   <table className="table" {...view.tableProps}>
 *     <thead><tr>…</tr><FilterRow view={view} /></thead>
 *     <tbody><NoMatches view={view} />{view.rows.map(…)}</tbody>
 *
 * COLUMNS must list every <th> in order (a checkbox or actions column too,
 * with `fixed`), because hidden columns are hidden by position. Rows whose
 * cells don't line up with the header (a colSpan) keep working as long as
 * that cell comes first.
 */
export interface ViewColumn<T = never> {
  /** Columns sharing a key (the days of a register) are shown and hidden together. */
  key: string;
  label: string;
  type?: "text" | "number" | "money" | "date" | "datetime";
  /** What the filter compares; defaults to row[key]. */
  value?: (row: T) => unknown;
  /** Choices of a dropdown filter; text columns with few different values get one by themselves. */
  options?: { value: string; label: string }[];
  /** No filter box (pictures, long notes). */
  noFilter?: boolean;
  /** A checkbox or actions column: no filter, always shown. */
  fixed?: boolean;
  /** Paged lists: the API filters this column (declared there with addColumnFilters under the same key). */
  server?: boolean;
}

export interface TableViewState {
  id: string;
  columns: (Omit<ViewColumn, "value"> & { choices: { value: string; label: string }[] | null })[];
  filters: Filters;
  setFilter: (key: string, value: string) => void;
  clear: () => void;
  activeCount: number;
  open: boolean;
  setOpen: (open: boolean) => void;
  hidden: string[];
  applyHidden: (hidden: string[]) => void;
  /** Column keys shown, for an export that follows the screen. */
  visible: string[];
  /** `visible` as the export's `columns` parameter; undefined while every column is shown. */
  columnsParam: string | undefined;
  pickerRef: RefObject<HTMLButtonElement | null>;
  tableProps: { "data-view": string };
  /** Some rows are loaded but none passes the filters. */
  noMatches: boolean;
}

type Cols<T> = (ViewColumn<T> | false | null | undefined)[];

const present = <T,>(columns: Cols<T>) => columns.filter((c): c is ViewColumn<T> => Boolean(c));

function useView<T>(id: string, columns: ViewColumn<T>[], choicesOf: (c: ViewColumn<T>) => { value: string; label: string }[] | null, noMatches: (active: Filters) => boolean): TableViewState {
  const [filters, setFilters] = useState<Filters>({});
  const [open, setOpen] = useState(false);
  const { hidden: stored, apply } = useColumnVisibility(id);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const hidden = stored.filter((k) => columns.some((c, i) => c.key === k && i > 0 && !c.fixed));
  const filterable = columns.some((c) => !c.fixed && !c.noFilter);
  const active = activeFilters(filters);
  const visible = columns.filter((c) => !c.fixed && !hidden.includes(c.key)).map((c) => c.key);

  useShortcutScope({
    onToggleFilters: filterable ? () => setOpen((o) => !o) : undefined,
    onToggleColumns: () => pickerRef.current?.click(),
  });

  return {
    id,
    columns: columns.map((c) => ({ key: c.key, label: c.label, type: c.type, noFilter: c.noFilter, fixed: c.fixed, choices: c.fixed || c.noFilter ? null : choicesOf(c) })),
    filters,
    setFilter: (key, value) => setFilters((f) => ({ ...f, [key]: value })),
    clear: () => setFilters({}),
    activeCount: Object.keys(active).length,
    open,
    setOpen,
    hidden,
    applyHidden: (next) => {
      apply(next);
      // A filter on a column nobody can see would hide rows for no visible reason.
      setFilters((f) => Object.fromEntries(Object.entries(f).filter(([k]) => !next.includes(k))));
    },
    visible,
    columnsParam: hidden.length > 0 ? [...new Set(visible)].join(",") : undefined,
    pickerRef,
    tableProps: { "data-view": id },
    noMatches: noMatches(active),
  };
}

const valueOf = <T,>(c: ViewColumn<T>, row: T) => (c.value ? c.value(row) : (row as Record<string, unknown>)[c.key]);

/** For a table whose rows are all on the screen. `view.rows` is what passes the filters. */
export function useTableView<T>(id: string, cols: Cols<T>, rows: readonly T[] | null | undefined): TableViewState & { rows: T[] } {
  const columns = present(cols);
  const all = rows ?? [];
  const pass = (active: Filters) =>
    all.filter((r) =>
      Object.entries(active).every(([k, f]) => {
        const c = columns.find((x) => x.key === k);
        return !c || matchesFilter(valueOf(c, r), f, c.type);
      })
    );
  const view = useView<T>(
    id,
    columns,
    (c) => {
      if (c.options) return c.options.map((o) => ({ value: `=${o.value}`, label: o.label }));
      if (c.type && c.type !== "text") return null;
      const values = dropdownValues(all.map((r) => valueOf(c, r)));
      return values && values.length > 1 ? values.map((v) => ({ value: `=${v}`, label: v })) : null;
    },
    (active) => all.length > 0 && Object.keys(active).length > 0 && pass(active).length === 0
  );
  return { ...view, rows: view.activeCount > 0 ? pass(activeFilters(view.filters)) : [...all] };
}

/**
 * For a paged list: the API filters, so pages and counts stay right. Only
 * columns marked `server` get a box. `params` settle 300 ms after typing;
 * `onChange` is where the screen goes back to page 1.
 */
export function useServerTableView(id: string, cols: Cols<never>, onChange?: () => void): TableViewState & { params: Record<string, string> } {
  const columns = present(cols).map((c) => ({ ...c, noFilter: c.noFilter || !c.server }));
  const view = useView<never>(id, columns, (c) => c.options?.map((o) => ({ value: `=${o.value}`, label: o.label })) ?? null, () => false);
  const current = new URLSearchParams(Object.entries(activeFilters(view.filters)).map(([key, f]) => [`f.${key}`, f.trim()])).toString();
  const [settled, setSettled] = useState("");
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  });
  useEffect(() => {
    if (current === settled) return;
    const t = setTimeout(() => {
      setSettled(current);
      changed.current?.();
    }, 300);
    return () => clearTimeout(t);
  }, [current, settled]);
  const [params, setParams] = useState<{ key: string; value: Record<string, string> }>({ key: "", value: {} });
  // Same object until the filters change, so it can be a useCallback dependency.
  if (params.key !== settled) setParams({ key: settled, value: Object.fromEntries(new URLSearchParams(settled)) });
  return { ...view, params: params.value };
}

/** The Filters and Columns buttons. `note` is the column picker's footnote (e.g. "Applies to export too"). */
export function TableTools({ view, note = "Remembered on this device" }: { view: TableViewState; note?: string }) {
  const filterable = view.columns.some((c) => !c.fixed && !c.noFilter);
  const options = view.columns
    .filter((c, i) => !c.fixed && view.columns.findIndex((x) => x.key === c.key) === i)
    .map((c) => ({ key: c.key, label: c.label, required: c.key === view.columns.find((x) => !x.fixed)?.key }));
  const hiddenAt = view.columns.flatMap((c, i) => (view.hidden.includes(c.key) ? [i + 1] : []));
  return (
    <>
      {filterable && (
        <button type="button" className="button buttonSecondary" aria-pressed={view.open} onClick={() => view.setOpen(!view.open)} title="Filter by column (Ctrl + Shift + F)">
          <IconFilter /> Filters
          {view.activeCount > 0 && <span className="columnPickerCount">{view.activeCount}</span>}
        </button>
      )}
      {view.activeCount > 0 && (
        <button type="button" className="button buttonGhost" onClick={view.clear}>
          Clear
        </button>
      )}
      <ColumnPicker options={options} hidden={view.hidden} onApply={view.applyHidden} buttonRef={view.pickerRef} note={note} />
      {hiddenAt.length > 0 && (
        <style>{`${hiddenAt.map((n) => `table[data-view="${view.id}"] > * > tr > :nth-child(${n}):not([colspan])`).join(",")}{display:none}`}</style>
      )}
    </>
  );
}

/** One filter box: a dropdown, a from–to date pair or a text box. */
function FilterBox({ view, column }: { view: TableViewState; column: TableViewState["columns"][number] }) {
  const value = view.filters[column.key] ?? "";
  const set = (v: string) => view.setFilter(column.key, v);
  if (column.choices) {
    return (
      <Select className="filterRowSelect" value={value} onChange={(e) => set(e.target.value)} aria-label={`Filter by ${column.label}`}>
        <option value="">All</option>
        {column.choices.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  }
  if (column.type === "date" || column.type === "datetime") {
    const [from = "", to = ""] = value.split("..");
    return (
      <span className="filterRowDates">
        <input type="date" value={from} max={to || undefined} onChange={(e) => set(`${e.target.value}..${to}`)} aria-label={`${column.label} from`} title="From" />
        <input type="date" value={to} min={from || undefined} onChange={(e) => set(`${from}..${e.target.value}`)} aria-label={`${column.label} to`} title="To" />
      </span>
    );
  }
  const numeric = column.type === "number" || column.type === "money";
  return (
    <input
      value={value}
      onChange={(e) => set(e.target.value)}
      placeholder={numeric ? "e.g. >100" : "Filter"}
      title={numeric ? "A number, or >100, <=50, 10-20" : undefined}
      aria-label={`Filter by ${column.label}`}
    />
  );
}

/** The row of filter boxes; the last row of <thead>. */
export function FilterRow({ view }: { view: TableViewState }) {
  if (!view.open) return null;
  return (
    <tr className="filterRow">
      {view.columns.map((c, i) => (
        <th key={`${c.key}-${i}`}>{c.fixed || c.noFilter ? null : <FilterBox view={view} column={c} />}</th>
      ))}
    </tr>
  );
}

/** Shown in place of rows when the filters leave none. */
export function NoMatches({ view }: { view: TableViewState }) {
  if (!view.noMatches) return null;
  return (
    <tr>
      <td colSpan={view.columns.length}>
        <EmptyState
          compact
          variant="search"
          title="Nothing matches these filters"
          actions={
            <button type="button" className="button buttonSecondary" onClick={view.clear}>
              Clear filters
            </button>
          }
        />
      </td>
    </tr>
  );
}
