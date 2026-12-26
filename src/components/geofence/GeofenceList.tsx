"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import FilterDropdown from "@/components/ui/FilterDropdown";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { fmtDate } from "@/components/hr/HrKit";
import { IconPlus } from "@/components/icons";
import AssignDialog from "./AssignDialog";
import { PurposeBadge, sizeText, useGeofenceOptions, type GeofenceRow } from "./shared";

type Row = GeofenceRow & { branchName: string; assignedCount: number; insideCount: number };
type SortKey = "name" | "code" | "type" | "radius" | "status" | "createdAt";

export default function GeofenceList() {
  const { hasPermission } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const options = useGeofenceOptions();
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [purpose, setPurpose] = useState("");
  const [branchId, setBranchId] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<{ items: Row[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [assigning, setAssigning] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const h = setTimeout(() => {
      setApplied(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(h);
  }, [query]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sortBy, sortDir });
      if (applied) p.set("query", applied);
      if (status) p.set("status", status);
      if (type) p.set("type", type);
      if (purpose) p.set("purpose", purpose);
      if (branchId) p.set("branchId", branchId);
      setData(await apiFetch<{ items: Row[]; total: number }>(`/api/hr/geofences?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [page, pageSize, applied, status, type, purpose, branchId, sortBy, sortDir]);

  useEffect(() => {
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load, onNew: hasPermission("hr-geofences.create") ? () => router.push("/hr/geofencing/fences/new") : undefined });

  function sort(k: SortKey) {
    if (sortBy === k) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(k);
      setSortDir(k === "createdAt" ? "desc" : "asc");
    }
    setPage(1);
  }

  async function toggleStatus(r: Row) {
    setBusyId(r.id);
    try {
      const next = r.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
      const res = await apiFetch(`/api/hr/geofences/${r.id}/status`, { method: "POST", body: JSON.stringify({ status: next }) });
      if (!notifyHeld(toast, res)) toast.success(next === "ACTIVE" ? `${r.name} activated` : `${r.name} deactivated`);
      await load();
    } catch (err) {
      toast.error("Could not change the status", err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/hr/geofences/${deleting.id}`, { method: "DELETE" });
      if (!notifyHeld(toast, res)) toast.success(`${deleting.name} deleted`, "Its entry and exit history stays in the reports.");
      setDeleting(null);
      await load();
    } catch (err) {
      toast.error("Could not delete", err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const filtered = Boolean(applied || status || type || purpose || branchId);
  const cols = 9;
  const canEdit = hasPermission("hr-geofences.edit");
  const th = (k: SortKey, label: string) => (
    <th aria-sort={sortBy === k ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="gfSortBtn" onClick={() => sort(k)}>
        {label}
        <span aria-hidden>{sortBy === k ? (sortDir === "asc" ? "▲" : "▼") : ""}</span>
      </button>
    </th>
  );

  return (
    <>
      <PageHeader
        eyebrow="Geofencing"
        title="Geofences"
        count={data?.total ?? null}
        description="Circles and polygons drawn around offices, sites and restricted areas. Assigned employees are tracked against them by the Staffloom app."
        actions={
          hasPermission("hr-geofences.create") && (
            <Link href="/hr/geofencing/fences/new" className="button buttonPrimary">
              <IconPlus /> New geofence
            </Link>
          )
        }
      />

      <section className="dirFilters">
        <div className="dirFilterRow">
          <FilterDropdown label="Status" value={status} onChange={(v) => (setStatus(v), setPage(1))} options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
          <FilterDropdown label="Type" value={type} onChange={(v) => (setType(v), setPage(1))} options={[{ value: "CIRCLE", label: "Circle" }, { value: "POLYGON", label: "Polygon" }]} />
          <FilterDropdown label="Purpose" value={purpose} onChange={(v) => (setPurpose(v), setPage(1))} options={[{ value: "WORKPLACE", label: "Workplace" }, { value: "RESTRICTED", label: "Restricted" }]} />
          {options && options.branches.length > 0 && <FilterDropdown label="Branch" value={branchId} onChange={(v) => (setBranchId(v), setPage(1))} options={options.branches.map((b) => ({ value: b.id, label: b.name }))} />}
          <div className="dirSearch">
            <SearchBox value={query} onChange={setQuery} placeholder="Search name, code, address…" width="100%" />
          </div>
        </div>
      </section>

      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              {th("name", "Geofence")}
              {th("type", "Type")}
              <th>Location</th>
              {th("radius", "Size")}
              <th style={{ textAlign: "right" }}>Assigned</th>
              <th style={{ textAlign: "right" }}>Inside now</th>
              {th("status", "Status")}
              {th("createdAt", "Created")}
              <th style={{ width: "1%" }} />
            </tr>
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={cols} rows={6} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load geofences."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.items.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState
                    variant={filtered ? "search" : undefined}
                    title={filtered ? "No geofences match these filters" : "No geofences yet"}
                    description={filtered ? undefined : "Create one by drawing a circle or a polygon on the map."}
                    actions={
                      !filtered &&
                      hasPermission("hr-geofences.create") && (
                        <Link href="/hr/geofencing/fences/new" className="button buttonPrimary">
                          <IconPlus /> New geofence
                        </Link>
                      )
                    }
                  />
                </td>
              </tr>
            )}
            {data?.items.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/hr/geofencing/fences/${r.id}`} className="cellLink">
                    {r.name}
                  </Link>
                  <div className="hrMuted cellMono">
                    {r.code} {r.purpose === "RESTRICTED" && <PurposeBadge purpose={r.purpose} />}
                  </div>
                </td>
                <td>
                  <span className="gfTypeTag" data-type={r.type}>
                    {r.type === "CIRCLE" ? "Circle" : "Polygon"}
                  </span>
                </td>
                <td style={{ maxWidth: "16rem" }}>
                  <div className="gfEllipsis" title={r.address}>
                    {r.branchName || r.address || <span className="cellMuted">—</span>}
                  </div>
                  <div className="hrMuted cellMono">
                    {r.latitude.toFixed(5)}, {r.longitude.toFixed(5)}
                  </div>
                </td>
                <td>{sizeText(r)}</td>
                <td style={{ textAlign: "right" }}>{r.assignedCount}</td>
                <td style={{ textAlign: "right" }}>{r.insideCount > 0 ? <strong className="gfKpiInside">{r.insideCount}</strong> : <span className="cellMuted">0</span>}</td>
                <td>{r.status === "ACTIVE" ? <span className="badge badgeSuccess">Active</span> : <span className="badge badgeNeutral">Inactive</span>}</td>
                <td>{fmtDate(r.createdAt)}</td>
                <td>
                  <div className="gfRowActions">
                    <Link href={`/hr/geofencing/fences/${r.id}`} className="button buttonGhost buttonSm">
                      View
                    </Link>
                    {canEdit && (
                      <>
                        <Link href={`/hr/geofencing/fences/${r.id}/edit`} className="button buttonGhost buttonSm">
                          Edit
                        </Link>
                        <button type="button" className="button buttonGhost buttonSm" onClick={() => setAssigning(r)}>
                          Assign
                        </button>
                        <button type="button" className="button buttonGhost buttonSm" onClick={() => toggleStatus(r)} disabled={busyId === r.id}>
                          {busyId === r.id && <span className="spinner" />}
                          {r.status === "ACTIVE" ? "Deactivate" : "Activate"}
                        </button>
                      </>
                    )}
                    {hasPermission("hr-geofences.delete") && (
                      <button type="button" className="button buttonGhost buttonSm gfDangerText" onClick={() => setDeleting(r)}>
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
      </div>

      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          message={`It stops being monitored and its ${deleting.assignedCount} assignment${deleting.assignedCount === 1 ? "" : "s"} are removed. Entries and exits already recorded stay in the log and the reports.`}
          confirmLabel="Delete geofence"
          busy={busy}
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      )}
      {assigning && options && <AssignDialog geofence={assigning} options={options} onClose={() => setAssigning(null)} onDone={load} />}
    </>
  );
}
