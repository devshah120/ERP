"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { hrReport, type HrReportPayload } from "@/lib/hr/reportCatalog";
import { applyReportView, reportViewParams } from "@/lib/hr/reportView";
import { dayColumn, type LeaveDay } from "@/lib/hr/leaveCalendarView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Select from "@/components/ui/Select";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { AttCode, MonthPicker, WEEKDAY_SHORT, downloadHref, todayKey } from "@/components/hr/HrKit";
import { LeaveBadge } from "@/components/hr/LeaveCalendar";
import { IconDownload, IconPrint, IconRefresh } from "@/components/icons";

type Row = Record<string, unknown> & {
  employeeId: string;
  employeeCode: string;
  name: string;
  department: string;
  /** By date. */
  leave: Record<string, LeaveDay>;
  leaveDays: number;
  pendingDays: number;
};

/** The Leave calendar report. Its own screen because the days read better as a grid than as 31 report columns. */
export default function LeaveCalendarReportPage() {
  return (
    <Suspense fallback={null}>
      <LeaveCalendarReport />
    </Suspense>
  );
}

/** ?year=&month= in the link (the dashboard's calendar sends them), else this month. */
function startPeriod(params: { get(name: string): string | null }) {
  const [year, month] = [Number(params.get("year")), Number(params.get("month"))];
  if (Number.isInteger(year) && year >= 2000 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12) return { year, month };
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

/** How many of these people are away on a day, pending requests included. */
const away = (list: Row[], date: string) => list.filter((r) => r.leave[date]).length;

function LeaveCalendarReport() {
  const def = hrReport("leave-calendar")!;
  const { me } = useAuth();
  const params = useSearchParams();
  const [period, setPeriod] = useState(() => startPeriod(params));
  const [department, setDepartment] = useState(params.get("department") ?? "");
  const [onlyLeave, setOnlyLeave] = useState(false);
  const [query, setQuery] = useState("");
  const [report, setReport] = useState<HrReportPayload | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const excelRef = useRef<HTMLAnchorElement>(null);
  const load = () => setTick((t) => t + 1);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    setReport(null);
    apiFetch<HrReportPayload>(`/api/hr/reports/leave-calendar?year=${period.year}&month=${period.month}`)
      .then((r) => {
        if (!cancelled) setReport(r);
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
  }, [period, tick]);

  // The download applies the same view on the server, so the file holds what the screen shows.
  const view = { filters: { ...(department ? { department: `=${department}` } : {}), ...(onlyLeave ? { hasLeave: "=Yes" } : {}) }, query };
  const shown = report ? applyReportView(report, view) : null;
  const rows = (shown?.rows ?? []) as Row[];
  const groups = [...new Set(rows.map((r) => r.department))];
  const departments = useMemo(
    () => [...new Set([...(report?.rows ?? []).map((r) => String(r.department)), ...(department ? [department] : [])])].sort((a, b) => a.localeCompare(b)),
    [report, department]
  );
  const days = useMemo(
    () =>
      Array.from({ length: new Date(Date.UTC(period.year, period.month, 0)).getUTCDate() }, (_, i) => {
        const d = new Date(Date.UTC(period.year, period.month - 1, i + 1));
        return { date: d.toISOString().slice(0, 10), day: i + 1, weekday: d.getUTCDay() };
      }),
    [period]
  );
  const today = todayKey();
  const fileParams = { year: period.year, month: period.month, ...reportViewParams(view) };
  const filtered = Boolean(department || onlyLeave || query.trim());
  const clearAll = () => {
    setDepartment("");
    setOnlyLeave(false);
    setQuery("");
  };

  useShortcutScope({
    onSearch: () => searchRef.current?.focus(),
    onRefresh: load,
    onExport: () => excelRef.current?.click(),
    onPrint: () => window.print(),
  });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <div className="printLandscape">
      <div className="printOnly printReportHead">
        <strong>{me?.business?.name ?? "Staffloom"}</strong>
        <span>{report?.title}</span>
      </div>
      <PageHeader
        title={def.label}
        description={def.description}
        actions={
          <>
            <button type="button" className="button buttonSecondary" onClick={() => window.print()} title="Print (Ctrl + P)">
              <IconPrint /> Print
            </button>
            <a ref={excelRef} href={downloadHref("/api/hr/reports/leave-calendar", fileParams, "xlsx")} className="button buttonSecondary" title="Download what is shown (Ctrl + E)">
              <IconDownload /> Excel
            </a>
            <a href={downloadHref("/api/hr/reports/leave-calendar", fileParams, "csv")} className="button buttonSecondary">
              <IconDownload /> CSV
            </a>
          </>
        }
      />

      <div className="toolbar">
        <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        <Select className="select" style={{ width: "auto" }} value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </Select>
        <SearchBox value={query} onChange={setQuery} placeholder="Search employee…" inputRef={searchRef} width="13rem" />
        <label className="checkboxRow">
          <input type="checkbox" checked={onlyLeave} onChange={(e) => setOnlyLeave(e.target.checked)} />
          Only people with leave
        </label>
        <div className="toolbarRight">
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      {shown?.summary && (
        <div className="hrKpis">
          {shown.summary.map((s) => (
            <div key={s.label} className="hrKpi">
              <span className="hrKpiLabel">{s.label}</span>
              <span className="hrKpiValue">{s.value}</span>
            </div>
          ))}
        </div>
      )}

      <div className="hrLegend">
        <span>
          <i className="leaveCode">CL</i> On leave (leave type)
        </span>
        <span>
          <i className="leaveCode">CL½</i> Half day
        </span>
        <span>
          <i className="leaveCode" data-pending>
            CL
          </i>{" "}
          Waiting for approval
        </span>
        <span>
          <AttCode code="H" /> Holiday
        </span>
        <span>
          <AttCode code="WO" /> Weekly off
        </span>
      </div>

      {error !== null && <ErrorState title="Report unavailable" message={error instanceof ApiError ? error.message : "Could not load the report."} onRetry={load} />}
      {!report && !error && <SkeletonBlock height="20rem" />}
      {report && report.rows.length === 0 && <EmptyState title="Nobody was on the rolls this month" />}
      {report && report.rows.length > 0 && rows.length === 0 && (
        <EmptyState
          variant="search"
          title="Nothing matches these filters"
          actions={
            <button type="button" className="button buttonSecondary" onClick={clearAll}>
              Clear filters
            </button>
          }
        />
      )}
      {rows.length > 0 && (
        <div className="regWrap">
          <table className="regTable leaveCalTable">
            <thead>
              <tr>
                <th className="regName">Employee</th>
                {days.map((d) => (
                  <th key={d.date} className={d.weekday === 0 ? "regWeekend" : undefined} data-today={d.date === today || undefined} title={WEEKDAY_SHORT[d.weekday]}>
                    {d.day}
                    <div style={{ fontWeight: 400, fontSize: "0.625rem" }}>{WEEKDAY_SHORT[d.weekday].charAt(0)}</div>
                  </th>
                ))}
                <th title="Approved leave days">Leave</th>
                <th title="Days waiting for approval">Pending</th>
              </tr>
            </thead>
            {groups.map((g) => {
              const list = rows.filter((r) => r.department === g);
              return (
                <tbody key={g}>
                  <tr className="leaveCalGroup">
                    <th scope="rowgroup" className="regName">
                      {g} <span className="hrMuted">({list.length})</span>
                    </th>
                    {days.map((d) => {
                      const n = away(list, d.date);
                      return (
                        <td key={d.date} title={n > 0 ? `${n} of ${list.length} away` : undefined}>
                          {n || ""}
                        </td>
                      );
                    })}
                    <td>{list.reduce((t, r) => t + r.leaveDays, 0)}</td>
                    <td>{list.reduce((t, r) => t + r.pendingDays, 0)}</td>
                  </tr>
                  {list.map((r) => (
                    <tr key={r.employeeId}>
                      <td className="regName">
                        <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                          {r.name}
                        </Link>
                        <div className="hrMuted">{r.employeeCode}</div>
                      </td>
                      {days.map((d) => {
                        const leave = r.leave[d.date];
                        const rest = String(r[dayColumn(d.date)] ?? "");
                        return <td key={d.date}>{leave ? <LeaveBadge leave={leave} /> : rest ? <AttCode code={rest} /> : null}</td>;
                      })}
                      <td className="regTotal">{r.leaveDays}</td>
                      <td className="regTotal">{r.pendingDays}</td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
            {groups.length > 1 && (
              <tfoot>
                <tr className="leaveCalGroup">
                  <th scope="row" className="regName">
                    {filtered ? "Everyone shown" : "Everyone"} <span className="hrMuted">({rows.length})</span>
                  </th>
                  {days.map((d) => (
                    <td key={d.date}>{away(rows, d.date) || ""}</td>
                  ))}
                  <td>{shown?.totals?.leaveDays}</td>
                  <td>{shown?.totals?.pendingDays}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
