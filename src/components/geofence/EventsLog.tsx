"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import Pagination from "@/components/ui/Pagination";
import FilterDropdown from "@/components/ui/FilterDropdown";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { downloadHref, todayKey } from "@/components/hr/HrKit";
import { EventBadge, dayText, useGeofenceOptions, type EventRow } from "./shared";

function daysAgo(n: number) {
  const d = new Date(`${todayKey()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Every confirmed entry and exit, filtered, with Excel / CSV download. */
export default function EventsLog() {
  const params = useSearchParams();
  const options = useGeofenceOptions();
  const [from, setFrom] = useState(params.get("from") ?? daysAgo(6));
  const [to, setTo] = useState(params.get("to") ?? todayKey());
  const [employeeId, setEmployeeId] = useState(params.get("employeeId") ?? "");
  const [geofenceId, setGeofenceId] = useState(params.get("geofenceId") ?? "");
  const [branchId, setBranchId] = useState("");
  const [eventType, setEventType] = useState(params.get("eventType") ?? "");
  const [fences, setFences] = useState<{ id: string; name: string }[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<{ items: EventRow[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    apiFetch<{ items: { id: string; name: string }[] }>("/api/hr/geofences?pageSize=500&sortBy=name&sortDir=asc")
      .then((r) => setFences(r.items))
      .catch(() => setFences([]));
  }, []);

  const filters = { from, to, employeeId, geofenceId, branchId, eventType };
  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      for (const [k, v] of Object.entries({ from, to, employeeId, geofenceId, branchId, eventType })) if (v) p.set(k, v);
      setData(await apiFetch<{ items: EventRow[]; total: number }>(`/api/hr/geofences/events?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [page, pageSize, from, to, employeeId, geofenceId, branchId, eventType]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reloads when a filter or the page changes
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const cols = 7;
  const reset = (fn: () => void) => {
    fn();
    setPage(1);
  };

  return (
    <>
      <PageHeader
        eyebrow="Geofencing"
        title="Entry / exit log"
        count={data?.total ?? null}
        description="Every entry and exit the server confirmed from the phones' readings, in the time it happened (corrected for the phone's clock)."
        actions={
          <>
            <a className="button buttonSecondary" href={downloadHref("/api/hr/geofences/events", filters, "xlsx")}>
              Excel
            </a>
            <a className="button buttonSecondary" href={downloadHref("/api/hr/geofences/events", filters, "csv")}>
              CSV
            </a>
          </>
        }
      />

      <section className="dirFilters">
        <div className="dirFilterRow">
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="ev-from">From</label>
            <input id="ev-from" className="input" type="date" value={from} max={to} onChange={(e) => reset(() => setFrom(e.target.value))} />
          </div>
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="ev-to">To</label>
            <input id="ev-to" className="input" type="date" value={to} min={from} max={todayKey()} onChange={(e) => reset(() => setTo(e.target.value))} />
          </div>
          <FilterDropdown label="Event" value={eventType} onChange={(v) => reset(() => setEventType(v))} options={[{ value: "ENTRY", label: "Entries" }, { value: "EXIT", label: "Exits" }]} />
          <FilterDropdown label="Geofence" value={geofenceId} onChange={(v) => reset(() => setGeofenceId(v))} options={fences.map((g) => ({ value: g.id, label: g.name }))} />
          <FilterDropdown label="Employee" value={employeeId} onChange={(v) => reset(() => setEmployeeId(v))} options={(options?.employees ?? []).map((e) => ({ value: e.id, label: `${e.code} · ${e.name}` }))} />
          {options && options.branches.length > 0 && <FilterDropdown label="Branch" value={branchId} onChange={(v) => reset(() => setBranchId(v))} options={options.branches.map((b) => ({ value: b.id, label: b.name }))} />}
        </div>
      </section>

      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Event</th>
              <th>Employee</th>
              <th>Geofence</th>
              <th>Location</th>
              <th>Received</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={cols} rows={8} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load events."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.items.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState variant="search" title="No entries or exits in this period" description="Widen the dates or clear a filter." />
                </td>
              </tr>
            )}
            {data?.items.map((e) => (
              <tr key={e.id}>
                <td>
                  <strong>{e.time}</strong>
                  <div className="hrMuted">{dayText(e.day)}</div>
                </td>
                <td>
                  <EventBadge type={e.eventType} />
                </td>
                <td>
                  <Link href={`/hr/employees/${e.employeeId}`} className="cellLink">
                    {e.employeeName}
                  </Link>
                  <div className="hrMuted cellMono">
                    {e.employeeCode}
                    {e.department && ` · ${e.department}`}
                  </div>
                </td>
                <td>
                  <Link href={`/hr/geofencing/fences/${e.geofenceId}`} className="cellLink">
                    {e.geofenceName}
                  </Link>
                  <div className="hrMuted">{e.branchName || e.geofenceCode}</div>
                </td>
                <td>
                  <a className="cellMono textLink" href={`https://www.openstreetmap.org/?mlat=${e.latitude}&mlon=${e.longitude}#map=18/${e.latitude}/${e.longitude}`} target="_blank" rel="noreferrer">
                    {e.latitude.toFixed(5)}, {e.longitude.toFixed(5)}
                  </a>
                  <div className="hrMuted">{e.accuracy != null ? `±${e.accuracy} m` : ""}</div>
                </td>
                <td className="hrMuted">{e.receivedTime.slice(11)}</td>
                <td>
                  <div className="gfNotes">
                    {e.initial && <span className="badge badgeNeutral">Tracking started inside</span>}
                    {e.delayed && <span className="badge badgeWarning">Sent later (offline)</span>}
                    {!e.withinSchedule && <span className="badge badgeNeutral">Outside working hours</span>}
                    {Math.abs(e.clockSkewMinutes) >= 2 && <span className="badge badgeWarning" title="The phone's clock was off; the time shown is corrected.">Phone clock off by {Math.abs(e.clockSkewMinutes)} min</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
      </div>
    </>
  );
}
