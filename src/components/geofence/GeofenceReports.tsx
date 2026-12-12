"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import FilterDropdown from "@/components/ui/FilterDropdown";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, todayKey } from "@/components/hr/HrKit";
import { dayText, useGeofenceOptions } from "./shared";

type Kind = "employee" | "employee-day" | "geofence" | "branch" | "daily" | "weekly" | "monthly";
const KINDS: [Kind, string][] = [
  ["employee", "By employee"],
  ["employee-day", "First entry & last exit"],
  ["geofence", "By geofence"],
  ["branch", "By branch"],
  ["daily", "Daily"],
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
];

interface Report {
  title: string;
  from: string;
  to: string;
  columns: { key: string; label: string; type: string }[];
  rows: Record<string, unknown>[];
  summary: { entries: number; exits: number; employees: number; visits: number; totalMinutes: number; avgVisitMinutes: number; unpaired: number; insideNow: number; outsideNow: number };
}

const minutes = (m: number) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`) : "0m");

function daysAgo(n: number) {
  const d = new Date(`${todayKey()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function cell(v: unknown, type: string) {
  if (v === null || v === undefined || v === "") return <span className="cellMuted">—</span>;
  if (type === "date" && typeof v === "string") return dayText(v);
  if (type === "month" && typeof v === "string" && /^\d{4}-\d{2}$/.test(v)) return new Date(`${v}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
  return String(v);
}

/** Geofencing reports from the stored events; time inside only from complete entry → exit pairs. */
export default function GeofenceReports() {
  const options = useGeofenceOptions();
  const [kind, setKind] = useState<Kind>("employee");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(todayKey());
  const [employeeId, setEmployeeId] = useState("");
  const [geofenceId, setGeofenceId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [eventType, setEventType] = useState("");
  const [fences, setFences] = useState<{ id: string; name: string }[]>([]);
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{ items: { id: string; name: string }[] }>("/api/hr/geofences?pageSize=500&sortBy=name&sortDir=asc")
      .then((r) => setFences(r.items))
      .catch(() => setFences([]));
  }, []);

  const filters = { kind, from, to, employeeId, geofenceId, branchId, eventType };
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries({ kind, from, to, employeeId, geofenceId, branchId, eventType })) if (v) p.set(k, v);
      setData(await apiFetch<Report>(`/api/hr/geofences/reports?${p.toString()}`));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [kind, from, to, employeeId, geofenceId, branchId, eventType]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reloads when a filter changes
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const href = (format: "xlsx" | "csv" | "pdf") => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
    q.set("format", format);
    return `/api/hr/geofences/reports?${q.toString()}`;
  };
  const numeric = (t: string) => t === "number";

  return (
    <>
      <PageHeader
        eyebrow="Geofencing"
        title="Geofencing reports"
        description="Entries, exits and time spent inside, from the recorded events. Time inside counts only an entry followed by an exit; an unpaired event adds no time."
        actions={
          <>
            <a className="button buttonSecondary" href={href("xlsx")}>
              Excel
            </a>
            <a className="button buttonSecondary" href={href("csv")}>
              CSV
            </a>
            <a className="button buttonSecondary" href={href("pdf")}>
              PDF
            </a>
          </>
        }
      />

      <div className="tabBar" role="tablist" aria-label="Report" style={{ marginBottom: "0.75rem" }}>
        {KINDS.map(([k, l]) => (
          <button key={k} type="button" role="tab" className="tabBarItem" aria-selected={kind === k} onClick={() => setKind(k)}>
            {l}
          </button>
        ))}
      </div>

      <section className="dirFilters">
        <div className="dirFilterRow">
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="rp-from">From</label>
            <input id="rp-from" className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="rp-to">To</label>
            <input id="rp-to" className="input" type="date" value={to} min={from} max={todayKey()} onChange={(e) => setTo(e.target.value)} />
          </div>
          <FilterDropdown label="Event" value={eventType} onChange={setEventType} options={[{ value: "ENTRY", label: "Entries" }, { value: "EXIT", label: "Exits" }]} />
          <FilterDropdown label="Geofence" value={geofenceId} onChange={setGeofenceId} options={fences.map((g) => ({ value: g.id, label: g.name }))} />
          <FilterDropdown label="Employee" value={employeeId} onChange={setEmployeeId} options={(options?.employees ?? []).map((e) => ({ value: e.id, label: `${e.code} · ${e.name}` }))} />
          {options && options.branches.length > 0 && <FilterDropdown label="Branch" value={branchId} onChange={setBranchId} options={options.branches.map((b) => ({ value: b.id, label: b.name }))} />}
        </div>
      </section>

      {data && (
        <div className="hrKpis">
          <Kpi label="Entries" value={data.summary.entries} />
          <Kpi label="Exits" value={data.summary.exits} />
          <Kpi label="Employees" value={data.summary.employees} />
          <Kpi label="Time inside" value={minutes(data.summary.totalMinutes)} sub={`${data.summary.visits} complete visits`} />
          <Kpi label="Average visit" value={minutes(data.summary.avgVisitMinutes)} sub={data.summary.unpaired ? `${data.summary.unpaired} unpaired events` : "Every event paired"} />
          <Kpi label="Now" value={<span className="gfKpiInside">{data.summary.insideNow}</span>} sub={`inside · ${data.summary.outsideNow} outside`} />
        </div>
      )}

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not run the report."} onRetry={load} />}

      <div className="tableWrap" aria-busy={loading}>
        <table className="table">
          <thead>
            <tr>
              {(data?.columns ?? [{ key: "x", label: "", type: "text" }]).map((c) => (
                <th key={c.key} style={numeric(c.type) ? { textAlign: "right" } : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={6} rows={8} />}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={data.columns.length}>
                  <EmptyState variant="search" title="No activity in this period" description="Widen the dates or clear a filter." />
                </td>
              </tr>
            )}
            {data?.rows.map((r, i) => (
              <tr key={i}>
                {data.columns.map((c) => (
                  <td key={c.key} style={numeric(c.type) ? { textAlign: "right" } : undefined}>
                    {cell(r[c.key], c.type)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
