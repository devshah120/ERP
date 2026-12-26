"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { hrReport, type HrReportPayload } from "@/lib/hr/reportCatalog";
import { REGISTER_FORMATS } from "@/lib/hr/registerFormats";
import { applyReportView, reportFilterFields, reportViewParams } from "@/lib/hr/reportView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { FilterRow, TableTools, useTableView, type ViewColumn } from "@/components/table/TableView";
import FilterDropdown from "@/components/ui/FilterDropdown";
import SearchBox from "@/components/ui/SearchBox";
import { useAuth } from "../../../AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { MonthPicker, downloadHref, fmtDate } from "@/components/hr/HrKit";
import PeriodRangePicker from "@/components/hr/PeriodRangePicker";
import { monthParam, type MonthRange, type RangePreset } from "@/lib/hr/periodRange";
import { formatMoney, formatQuantity } from "@/lib/format/number";
import { IconArrowLeft, IconDownload, IconPrint, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

/** Reports with an employee picker (the payload carries `people`). */
const PER_PERSON = new Set(["form-16-leave-book", "pf-ledger", "tax-calculation-sheet"]);

function lastMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function cell(v: unknown, type?: string) {
  if (v === null || v === undefined || v === "") return <span className="cellMuted">—</span>;
  if (type === "money") return formatMoney(String(v));
  if (type === "number") return formatQuantity(String(v));
  if (type === "date") return fmtDate(String(v));
  return String(v);
}

/** One HR report (each has its own entry under HR Reports, Statutory Forms or Labour Incentive in the sidebar). */
export default function HrReportPage() {
  const { report: key } = useParams<{ report: string }>();
  if (!hrReport(key)) notFound();
  // Keyed, so one report's filters never carry over to the next.
  return <HrReportView key={key} reportKey={key} />;
}

function HrReportView({ reportKey: key }: { reportKey: string }) {
  const def = hrReport(key)!;
  const { me } = useAuth();
  const [period, setPeriod] = useState(lastMonth());
  const [financial, setFinancial] = useState(false);
  // Salary register and breakdown can span months; they start on last month, like the others.
  const [range, setRange] = useState<{ value: MonthRange; preset: RangePreset }>(() => ({ value: { from: lastMonth(), to: lastMonth() }, preset: "last-month" }));
  const [report, setReport] = useState<HrReportPayload | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  const [groupBy, setGroupBy] = useState("DEPARTMENT");
  const [detail, setDetail] = useState(false);
  const [employeeId, setEmployeeId] = useState("");
  // Kept while the report reloads, so the chosen employee stays in the list.
  const [people, setPeople] = useState<{ id: string; label: string }[]>([]);
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const excelRef = useRef<HTMLAnchorElement>(null);

  const needs = def.needs;
  const isBreakdown = key === "salary-breakdown";
  const ranged = key === "salary-register" || isBreakdown;
  // Reports that can show one employee at a time; the report returns who can be chosen.
  const isLeaveBook = PER_PERSON.has(key);
  const scope: Record<string, string | number> = ranged
    ? { from: monthParam(range.value.from), to: monthParam(range.value.to) }
    : needs === "month" ? { year: period.year, month: period.month } : needs === "year" ? { year: period.year } : needs === "period" ? { year: period.year, fy: financial ? 1 : 0 } : needs === "fy" ? { year: period.year, fy: 1 } : {};
  const params: Record<string, string | number> = { ...scope, ...(isBreakdown ? { groupBy, detail: detail ? 1 : 0 } : {}), ...(isLeaveBook && employeeId ? { employeeId } : {}) };
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

  // Bumped by the refresh button to fetch the same report again.
  const [tick, setTick] = useState(0);
  const load = () => setTick((t) => t + 1);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    setReport(null);
    apiFetch<HrReportPayload>(`/api/hr/reports/${key}?${qs}`)
      .then((r) => {
        if (cancelled) return;
        setReport(r);
        if (r.people) setPeople(r.people);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [key, qs, tick]);

  // PF statement only: with no member whose UAN the portal would accept, there is nothing to hand over, so every export is off (the screen still lists who to fix).
  const nothingToFile = Boolean(report?.ecr && report.ecr.ready === 0);
  const nothingToFileHint = report?.ecr && report.ecr.failing > 0 ? "No member can be filed yet. Add the missing UANs on the employee records." : "There is no PF member to file for this month.";
  const ecrHref = (skip: boolean) => `/api/hr/reports/pf-statement?${new URLSearchParams({ year: String(period.year), month: String(period.month), format: "txt", ...(skip ? { skip: "1" } : {}) }).toString()}`;

  // The columns of a subtotal row would only add noise to the filter lists.
  const bodyRows = useMemo(() => report?.rows.filter((r) => !r._subtotal), [report]);
  // With and without employees the breakdown has different columns, so each keeps its own choice.
  const view = useTableView<Record<string, unknown>>(
    `hr-report-${key}${isBreakdown && detail ? "-detail" : ""}`,
    (report?.columns ?? []).map((c): ViewColumn<Record<string, unknown>> => ({ key: c.key, label: c.label, type: c.type as ViewColumn["type"] })),
    bodyRows
  );
  const reportView = { filters: view.filters, query, columns: view.hidden.length > 0 ? view.visible : undefined };
  const shown = report ? applyReportView(report, { filters: view.filters, query }) : null;
  const fields = useMemo(() => (report ? reportFilterFields(report) : []), [report]);
  const filtered = view.activeCount > 0 || query.trim() !== "";
  const clearAll = () => {
    view.clear();
    setQuery("");
  };
  const fileParams = { ...params, ...reportViewParams(reportView) };

  useShortcutScope({
    onSearch: () => searchRef.current?.focus(),
    onRefresh: load,
    onExport: () => excelRef.current?.click(),
    onPrint: () => window.print(),
  });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <div className={view.visible.length > 7 ? "printLandscape" : undefined}>
      <div className="printOnly printReportHead">
        <strong>{me?.business?.name ?? "Staffloom"}</strong>
        <span>{report?.title}</span>
      </div>
      <PageHeader
        eyebrow={
          <Link href="/hr/reports" className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <IconArrowLeft /> HR Reports
          </Link>
        }
        title={def.label}
        description={def.description}
        help={key}
        actions={
          <>
            <button type="button" className="button buttonSecondary" onClick={() => window.print()} title="Print (Ctrl + P)">
              <IconPrint /> Print
            </button>
            {/* A link can't be disabled: without an href it goes nowhere (Ctrl + E clicks it too), and aria-disabled greys it. */}
            <a
              ref={excelRef}
              href={nothingToFile ? undefined : downloadHref(`/api/hr/reports/${key}`, fileParams, "xlsx")}
              className="button buttonSecondary"
              aria-disabled={nothingToFile || undefined}
              title={nothingToFile ? nothingToFileHint : "Download what is shown (Ctrl + E)"}
            >
              <IconDownload /> Excel
            </a>
            <a
              href={nothingToFile ? undefined : downloadHref(`/api/hr/reports/${key}`, fileParams, "csv")}
              className="button buttonSecondary"
              aria-disabled={nothingToFile || undefined}
              title={nothingToFile ? nothingToFileHint : undefined}
            >
              <IconDownload /> CSV
            </a>
            <a
              href={nothingToFile ? undefined : downloadHref(`/api/hr/reports/${key}`, fileParams, "pdf")}
              target="_blank"
              rel="noopener"
              className="button buttonSecondary"
              aria-disabled={nothingToFile || undefined}
              title={nothingToFile ? nothingToFileHint : REGISTER_FORMATS[key] ? `Print as ${[REGISTER_FORMATS[key].form, REGISTER_FORMATS[key].title].filter(Boolean).join(" ")}` : "Download as PDF"}
            >
              <IconPrint /> {REGISTER_FORMATS[key] ? "Register PDF" : "PDF"}
            </a>
            {nothingToFile && (
              // Always visible so the file is easy to find; it unlocks once at least one member's line can be accepted.
              <button type="button" className="button buttonPrimary" disabled title={nothingToFileHint}>
                <IconDownload /> ECR text file
              </button>
            )}
            {report?.ecr &&
              report.ecr.ready > 0 &&
              (report.ecr.failing === 0 ? (
                <a href={ecrHref(false)} className="button buttonPrimary">
                  <IconDownload /> ECR text file
                </a>
              ) : (
                <button type="button" className="button buttonPrimary" onClick={() => setConfirmSkip(true)}>
                  <IconDownload /> ECR text file
                </button>
              ))}
          </>
        }
      />

      <div className="toolbar">
        {needs === "none" && <span className="hrMuted">As of today</span>}
        {ranged && <PeriodRangePicker value={range.value} preset={range.preset} onChange={(value, preset) => setRange({ value, preset })} />}
        {needs === "month" && !ranged && <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />}
        {needs === "period" && (
          <>
            <Select className="select" style={{ width: "auto" }} value={financial ? "FY" : "CY"} onChange={(e) => setFinancial(e.target.value === "FY")} aria-label="Year type">
              <option value="CY">Calendar year</option>
              <option value="FY">Financial year</option>
            </Select>
            <Select className="select" style={{ width: "auto" }} value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })} aria-label="Year">
              {Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 4 + i).map((y) => (
                <option key={y} value={y}>
                  {financial ? `${y}-${String((y + 1) % 100).padStart(2, "0")} (Apr–Mar)` : y}
                </option>
              ))}
            </Select>
          </>
        )}
        {needs === "fy" && (
          <Select className="select" style={{ width: "auto" }} value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })} aria-label="Financial year">
            {Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 4 + i).map((y) => (
              <option key={y} value={y}>
                FY {y}-{String((y + 1) % 100).padStart(2, "0")} (Apr–Mar)
              </option>
            ))}
          </Select>
        )}
        {needs === "year" && (
          <Select className="select" style={{ width: "auto" }} value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })} aria-label="Year">
            {Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 4 + i).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        )}
        {isBreakdown && (
          <>
            <Select className="select" style={{ width: "auto" }} value={groupBy} onChange={(e) => (view.clear(), setGroupBy(e.target.value))} aria-label="Add up by">
              <option value="DEPARTMENT">Department wise</option>
              <option value="STRUCTURE">Salary structure wise</option>
            </Select>
            <label className="checkboxRow">
              <input type="checkbox" checked={detail} onChange={(e) => (view.clear(), setDetail(e.target.checked))} />
              Show employees
            </label>
          </>
        )}
        {isLeaveBook && (
          <Select className="select" style={{ width: "auto", maxWidth: "18rem" }} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} aria-label="Employee">
            <option value="">{key === "tax-calculation-sheet" ? "First employee" : "All employees"}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        )}
        <SearchBox value={query} onChange={setQuery} placeholder="Search this report…" inputRef={searchRef} width="13rem" />
        <div className="toolbarRight">
          <TableTools view={view} note="Applies to export too" />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      {(fields.length > 0 || filtered) && (
        <section className="dirFilters" aria-label="Filters">
          <div className="dirFilterRow">
            {fields.map((f) => (
              <FilterDropdown key={f.key} label={f.label} value={view.filters[f.key] ?? ""} options={f.options} onChange={(v) => view.setFilter(f.key, v)} />
            ))}
            {filtered && (
              <div className="reportFilterState">
                <span>
                  {shown?.rows.length ?? 0} of {bodyRows?.length ?? 0} rows
                </span>
                <button type="button" className="button buttonGhost buttonSm" onClick={clearAll}>
                  Clear all
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {shown?.summary && shown.summary.length > 0 && (
        <div className="hrKpis">
          {shown.summary.map((s) => (
            <div key={s.label} className="hrKpi">
              <span className="hrKpiLabel">{s.label}</span>
              <span className="hrKpiValue">{/^-?\d+(\.\d+)?$/.test(s.value) && s.value.includes(".") ? formatMoney(s.value) : s.value}</span>
            </div>
          ))}
        </div>
      )}
      {report?.issues?.map((i) => (
        <div key={i.message} className={`banner ${i.level === "error" ? "bannerError" : "bannerWarning"}`} style={{ marginBottom: "0.75rem" }}>
          <span>{i.message}</span>
        </div>
      ))}
      {shown?.filterNote && <p className="hrMuted">{shown.filterNote}</p>}

      {error !== null && !isForbidden(error) && (
        <ErrorState title="Report unavailable" message={error instanceof ApiError ? error.message : "Could not load the report."} onRetry={load} />
      )}

      {!error && (
        <div className="tableWrap">
          <table className="table" {...view.tableProps}>
            <thead>
              <tr>
                {(report?.columns ?? []).map((c) => (
                  <th key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                    {c.label}
                  </th>
                ))}
              </tr>
              <FilterRow view={view} />
            </thead>
            <tbody>
              {!report && <SkeletonRows columns={6} rows={5} />}
              {report && report.rows.length === 0 && (
                <tr>
                  <td colSpan={Math.max(1, report.columns.length)}>
                    <EmptyState title="Nothing to report for this period" />
                  </td>
                </tr>
              )}
              {report && report.rows.length > 0 && shown?.rows.length === 0 && (
                <tr>
                  <td colSpan={Math.max(1, report.columns.length)}>
                    <EmptyState
                      compact
                      variant="search"
                      title="Nothing matches these filters"
                      actions={
                        <button type="button" className="button buttonSecondary" onClick={clearAll}>
                          Clear filters
                        </button>
                      }
                    />
                  </td>
                </tr>
              )}
              {shown?.rows.map((r, i) => (
                <tr key={i} style={r._bold ? { fontWeight: 600 } : undefined}>
                  {shown.columns.map((c) => (
                    <td key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                      {cell(r[c.key], c.type)}
                    </td>
                  ))}
                </tr>
              ))}
              {shown?.totals && shown.rows.length > 0 && (
                <tr>
                  {shown.columns.map((c, i) => (
                    <td key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                      <strong>{i === 0 ? "Total" : shown.totals?.[c.key] !== undefined ? cell(shown.totals[c.key], c.type ?? "money") : ""}</strong>
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {confirmSkip && report?.ecr && (
        <ConfirmDialog
          title={`Leave out ${report.ecr.failing} member${report.ecr.failing === 1 ? "" : "s"}?`}
          message={`The portal would refuse their lines (see “To correct”), so the file will have only the other ${report.ecr.ready}. Correct the employee records first to file everyone together, or file the rest later as a supplementary return.`}
          confirmLabel="Download without them"
          cancelLabel="Back"
          tone="primary"
          onConfirm={() => {
            window.location.assign(ecrHref(true));
            setConfirmSkip(false);
          }}
          onCancel={() => setConfirmSkip(false)}
        />
      )}
    </div>
  );
}
