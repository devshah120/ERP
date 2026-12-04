"use client";

import { useEffect, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { hrReport, type HrReportPayload } from "@/lib/hr/reportCatalog";
import HelpPanel from "@/components/hr/HelpPanel";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import PageHeader from "@/components/ui/PageHeader";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { MonthPicker, downloadHref, fmtDate } from "@/components/hr/HrKit";
import { formatMoney, formatQuantity } from "@/lib/format/number";
import { IconDownload, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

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

/** One HR report (each has its own entry under HR Reports, Statutory Forms or Incentive Reports in the sidebar). */
export default function HrReportPage() {
  const { report: key } = useParams<{ report: string }>();
  const def = hrReport(key);
  if (!def) notFound();
  const [period, setPeriod] = useState(lastMonth());
  const [financial, setFinancial] = useState(false);
  const [report, setReport] = useState<HrReportPayload | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  const [groupBy, setGroupBy] = useState("DEPARTMENT");
  const [detail, setDetail] = useState(false);
  const [employeeId, setEmployeeId] = useState("");
  // Kept while the report reloads, so the chosen employee stays in the list.
  const [people, setPeople] = useState<{ id: string; label: string }[]>([]);
  const [confirmSkip, setConfirmSkip] = useState(false);

  const needs = def.needs;
  const isBreakdown = key === "salary-breakdown";
  const isLeaveBook = key === "form-16-leave-book";
  const scope: Record<string, number> =
    needs === "month" ? { year: period.year, month: period.month } : needs === "year" ? { year: period.year } : needs === "period" ? { year: period.year, fy: financial ? 1 : 0 } : needs === "fy" ? { year: period.year, fy: 1 } : {};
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

  const ecrHref = (skip: boolean) => `/api/hr/reports/pf-statement?${new URLSearchParams({ year: String(period.year), month: String(period.month), format: "txt", ...(skip ? { skip: "1" } : {}) }).toString()}`;

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader
        title={def.label}
        description={def.description}
        actions={
          <>
            <a href={downloadHref(`/api/hr/reports/${key}`, params, "xlsx")} className="button buttonSecondary">
              <IconDownload /> Excel
            </a>
            <a href={downloadHref(`/api/hr/reports/${key}`, params, "csv")} className="button buttonSecondary">
              <IconDownload /> CSV
            </a>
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

      <HelpPanel key={key} topic={key} />

      <div className="toolbar">
        {needs === "none" && <span className="hrMuted">As of today</span>}
        {needs === "month" && <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />}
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
            <Select className="select" style={{ width: "auto" }} value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Add up by">
              <option value="DEPARTMENT">Department wise</option>
              <option value="STRUCTURE">Salary structure wise</option>
            </Select>
            <label className="checkboxRow">
              <input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} />
              Show employees
            </label>
          </>
        )}
        {isLeaveBook && (
          <Select className="select" style={{ width: "auto", maxWidth: "18rem" }} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} aria-label="Employee">
            <option value="">All employees</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        )}
        <div className="toolbarRight">
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      {report?.summary && (
        <div className="hrKpis">
          {report.summary.map((s) => (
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
      {report?.filterNote && <p className="hrMuted">{report.filterNote}</p>}

      {error !== null && !isForbidden(error) && (
        <ErrorState title="Report unavailable" message={error instanceof ApiError ? error.message : "Could not load the report."} onRetry={load} />
      )}

      {!error && (
        <div className="tableWrap">
          <table className="table">
            <thead>
              <tr>
                {(report?.columns ?? []).map((c) => (
                  <th key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                    {c.label}
                  </th>
                ))}
              </tr>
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
              {report?.rows.map((r, i) => (
                <tr key={i} style={r._bold ? { fontWeight: 600 } : undefined}>
                  {report.columns.map((c) => (
                    <td key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                      {cell(r[c.key], c.type)}
                    </td>
                  ))}
                </tr>
              ))}
              {report?.totals && report.rows.length > 0 && (
                <tr>
                  {report.columns.map((c, i) => (
                    <td key={c.key} className={c.type === "money" || c.type === "number" ? "numCell" : undefined}>
                      <strong>{i === 0 ? "Total" : report.totals?.[c.key] !== undefined ? cell(report.totals[c.key], c.type ?? "money") : ""}</strong>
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
    </>
  );
}
