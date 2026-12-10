"use client";

import { useRef } from "react";
import Pagination from "@/components/ui/Pagination";
import { EmptyState, SkeletonRows } from "@/components/ui/States";
import { IconSortAsc, IconSortDesc, IconSortNone } from "@/components/icons";
import type { ReportResult } from "@/lib/hr/customReports/types";
import { formatValue, isNumeric } from "./client";

/**
 * The report as a table: click a heading to sort (on the server, over every
 * row), drag a heading's edge to resize, page through the rows. Subtotal rows
 * are bold; the grand total closes the table.
 */
export default function ReportTable({
  result,
  loading,
  sort,
  onSort,
  widths,
  onResize,
  onPage,
  onPageSize,
}: {
  result: ReportResult | null;
  loading: boolean;
  sort: { field: string; dir: "asc" | "desc" } | null;
  onSort: (field: string) => void;
  widths: Record<string, number>;
  onResize: (key: string, width: number) => void;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const drag = useRef<{ key: string; startX: number; startW: number } | null>(null);

  const startResize = (e: React.PointerEvent, key: string) => {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement as HTMLElement;
    drag.current = { key, startX: e.clientX, startW: th.getBoundingClientRect().width };
    const move = (ev: PointerEvent) => {
      if (!drag.current) return;
      const w = Math.max(60, Math.min(900, Math.round(drag.current.startW + ev.clientX - drag.current.startX)));
      onResize(drag.current.key, w);
    };
    const up = () => {
      drag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const columns = result?.columns ?? [];
  const hasTotals = result && Object.keys(result.totals).length > 0 && result.rows.length > 0;

  return (
    <div className="crbTableCard">
      <div className="tableWrap crbTableWrap" aria-busy={loading}>
        <table className="table crbTable" style={{ tableLayout: Object.keys(widths).length > 0 ? "fixed" : undefined }}>
          <colgroup>
            {columns.map((c) => (
              <col key={c.key} style={widths[c.key] ? { width: `${widths[c.key]}px` } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((c) => {
                const active = sort?.field === c.key;
                return (
                  <th key={c.key} className={isNumeric(c.type) ? "numCell" : undefined} aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"}>
                    <button type="button" className="crbSortBtn" onClick={() => onSort(c.key)} title="Sort by this column">
                      <span className="crbThLabel">{c.label}</span>
                      <span className="crbSortIcon" aria-hidden>
                        {active ? sort!.dir === "asc" ? <IconSortAsc /> : <IconSortDesc /> : <IconSortNone />}
                      </span>
                    </button>
                    <span className="crbResize" role="separator" aria-orientation="vertical" aria-label={`Resize ${c.label}`} onPointerDown={(e) => startResize(e, c.key)} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {!result && <SkeletonRows columns={Math.max(columns.length, 5)} rows={6} />}
            {result && result.rows.length === 0 && (
              <tr>
                <td colSpan={Math.max(1, columns.length)}>
                  <EmptyState compact variant="search" title="No records match" description="Try a different period, or loosen the filters." />
                </td>
              </tr>
            )}
            {result?.rows.map((r, i) => (
              <tr key={i} className={r._subtotal ? "crbSubtotal" : undefined}>
                {columns.map((c, ci) => {
                  const raw = r[c.key];
                  const text = r._subtotal && ci === 0 && typeof raw === "string" && !/^-?\d/.test(raw) ? raw : formatValue(raw, c.type);
                  return (
                    <td key={c.key} className={isNumeric(c.type) ? "numCell" : undefined} title={text.length > 24 ? text : undefined}>
                      {text === "" ? <span className="cellMuted">—</span> : text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {hasTotals && (
            <tfoot>
              <tr className="crbGrandTotal">
                {columns.map((c, i) => (
                  <td key={c.key} className={isNumeric(c.type) ? "numCell" : undefined}>
                    {result.totals[c.key] !== undefined ? formatValue(result.totals[c.key], c.type === "money" ? "money" : "number") : i === 0 ? "Grand total" : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {result && result.total > 0 && <Pagination page={result.page} pageSize={result.pageSize} total={result.total} onPage={onPage} onPageSize={onPageSize} />}
    </div>
  );
}
