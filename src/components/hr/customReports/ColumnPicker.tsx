"use client";

import { useMemo, useState } from "react";
import SearchBox from "@/components/ui/SearchBox";
import { IconChevronDown, IconChevronRight, IconChevronUp, IconClose, IconMenu } from "@/components/icons";
import { MAX_COLUMNS, type Catalog, type CatalogField, type ReportColumn } from "@/lib/hr/customReports/types";
import { recordSourceLabel } from "./logic";

const TYPE_LABEL: Record<string, string> = { text: "Text", number: "Number", money: "Amount", date: "Date", month: "Month", time: "Time", boolean: "Yes / No" };

/**
 * Step 3: every field of the chosen modules, with a checkbox each, and the
 * chosen columns on the right in report order (drag to reorder, rename the
 * heading, remove). A field that reads a second record list (claims next to
 * daily attendance) is greyed out with the reason.
 */
export default function ColumnPicker({
  catalog,
  modules,
  columns,
  lockedSource,
  onChange,
}: {
  catalog: Catalog;
  modules: string[];
  columns: ReportColumn[];
  /** The record list already in use by other parts of the report, if any. */
  lockedSource: string | null;
  onChange: (columns: ReportColumn[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const chosen = useMemo(() => new Set(columns.map((c) => c.key)), [columns]);
  const picked = catalog.modules.filter((m) => modules.includes(m.key));
  const q = query.trim().toLowerCase();
  const field = (k: string): CatalogField | undefined => catalog.fields[k];

  // The record list the columns themselves use, besides what filters and grouping use.
  const colSource = columns.map((c) => field(c.key)?.recordSource).find(Boolean) ?? null;
  const source = lockedSource ?? colSource;
  const blockedWhy = (f: CatalogField) =>
    f.recordSource && source && f.recordSource !== source ? `Can't be combined with ${recordSourceLabel(catalog, source)}: each lists many rows per person. Remove those fields first.` : null;

  const toggle = (k: string) => {
    if (chosen.has(k)) onChange(columns.filter((c) => c.key !== k));
    else if (columns.length < MAX_COLUMNS) onChange([...columns, { key: k, label: "", width: 0 }]);
  };
  const setAll = (keys: string[], on: boolean) => {
    if (on) {
      const add: ReportColumn[] = [];
      let src = source;
      for (const k of keys) {
        const f = field(k);
        if (!f || chosen.has(k)) continue;
        if (f.recordSource) {
          if (src && src !== f.recordSource) continue;
          src = f.recordSource;
        }
        add.push({ key: k, label: "", width: 0 });
      }
      onChange([...columns, ...add].slice(0, MAX_COLUMNS));
    } else {
      const drop = new Set(keys);
      onChange(columns.filter((c) => !drop.has(c.key)));
    }
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= columns.length || from === to) return;
    const next = [...columns];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  const allVisible = [...new Set(picked.flatMap((m) => m.fields))].filter((k) => field(k) && (!q || field(k)!.label.toLowerCase().includes(q)));

  return (
    <div className="crbColumns">
      <section className="crbPanel">
        <header className="crbPanelHead">
          <div>
            <h3 className="crbPanelTitle">Available fields</h3>
            <p className="crbPanelSub">Tick the fields to show as columns. Fields come from your own records and masters.</p>
          </div>
          <div className="crbPanelTools">
            <SearchBox value={query} onChange={setQuery} placeholder="Search field name…" width="14rem" />
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => setAll(allVisible, true)}>
              Select all
            </button>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => setAll(allVisible, false)}>
              Deselect all
            </button>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => setClosed(closed.size === picked.length ? new Set() : new Set(picked.map((m) => m.key)))}>
              {closed.size === picked.length ? "Expand all" : "Collapse all"}
            </button>
          </div>
        </header>

        <div className="crbModuleList">
          {picked.map((m) => {
            const keys = m.fields.filter((k) => field(k) && (!q || field(k)!.label.toLowerCase().includes(q)));
            if (q && keys.length === 0) return null;
            const open = q !== "" || !closed.has(m.key);
            const count = keys.filter((k) => chosen.has(k)).length;
            const all = keys.length > 0 && count === keys.length;
            return (
              <div key={m.key} className="crbModuleBlock">
                <div className="crbModuleHead">
                  <button type="button" className="crbModuleToggle" aria-expanded={open} onClick={() => setClosed((s) => (s.has(m.key) ? new Set([...s].filter((x) => x !== m.key)) : new Set([...s, m.key])))}>
                    {open ? <IconChevronDown /> : <IconChevronRight />}
                    <span className="crbModuleName">{m.label}</span>
                    <span className="crbCount">
                      {count}/{keys.length}
                    </span>
                  </button>
                  <label className="checkboxRow crbSelectAll">
                    <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = count > 0 && !all; }} onChange={(e) => setAll(keys, e.target.checked)} />
                    All
                  </label>
                </div>
                {open && (
                  <div className="crbFieldGrid">
                    {keys.map((k) => {
                      const f = field(k)!;
                      const why = chosen.has(k) ? null : blockedWhy(f);
                      return (
                        <label key={k} className={`crbField${chosen.has(k) ? " crbFieldOn" : ""}${why ? " crbFieldBlocked" : ""}`} title={why ?? f.hint ?? undefined}>
                          <input type="checkbox" checked={chosen.has(k)} disabled={Boolean(why)} onChange={() => toggle(k)} />
                          <span className="crbFieldLabel">{f.label}</span>
                          <span className="crbFieldType">{TYPE_LABEL[f.type] ?? f.type}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <aside className="crbPanel crbSelected">
        <header className="crbPanelHead">
          <div>
            <h3 className="crbPanelTitle">
              Selected columns <span className="crbBadge">{columns.length}</span>
            </h3>
            <p className="crbPanelSub">Drag to change the order. Type over a heading to rename it in the report.</p>
          </div>
          {columns.length > 0 && (
            <button type="button" className="button buttonGhost buttonSm" onClick={() => onChange([])}>
              Clear
            </button>
          )}
        </header>
        {columns.length === 0 ? (
          <p className="crbEmptyNote">No columns yet. Tick fields on the left.</p>
        ) : (
          <ol className="crbSelList">
            {columns.map((c, i) => {
              const f = field(c.key);
              return (
                <li
                  key={c.key}
                  className={`crbSelItem${dragIndex === i ? " crbDragging" : ""}${overIndex === i && dragIndex !== null && dragIndex !== i ? " crbDropTarget" : ""}`}
                  draggable
                  onDragStart={(e) => {
                    setDragIndex(i);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOverIndex(i);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIndex !== null) move(dragIndex, i);
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                >
                  <span className="crbGrip" aria-hidden>
                    <IconMenu />
                  </span>
                  <span className="crbSelNo">{i + 1}</span>
                  <input
                    className="input crbSelInput"
                    value={c.label}
                    placeholder={f?.label ?? c.key}
                    aria-label={`Heading for ${f?.label ?? c.key}`}
                    maxLength={80}
                    onChange={(e) => onChange(columns.map((x) => (x.key === c.key ? { ...x, label: e.target.value } : x)))}
                  />
                  <span className="crbSelBtns">
                    <button type="button" className="iconButton" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                      <IconChevronUp />
                    </button>
                    <button type="button" className="iconButton" aria-label="Move down" disabled={i === columns.length - 1} onClick={() => move(i, i + 1)}>
                      <IconChevronDown />
                    </button>
                    <button type="button" className="iconButton" aria-label={`Remove ${f?.label ?? c.key}`} onClick={() => onChange(columns.filter((x) => x.key !== c.key))}>
                      <IconClose />
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {columns.length > 0 && (
          <div className="crbColPreview" aria-label="Column preview">
            <div className="crbColPreviewLabel">Preview of headings</div>
            <div className="crbColPreviewRow">
              {columns.map((c) => (
                <span key={c.key} className="crbColPreviewCell">
                  {c.label || field(c.key)?.label || c.key}
                </span>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
