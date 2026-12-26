"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Card, fmtDate } from "@/components/hr/HrKit";
import { polygonAreaCentroid } from "@/lib/geofence/geo";
import GeoMap, { radiusLabel } from "./GeoMap";
import AssignDialog from "./AssignDialog";
import { EventBadge, PurposeBadge, StateBadge, agoText, dateTimeText, dayText, distanceText, scheduleText, toMapFence, useGeofenceOptions, type EventRow, type GeofenceRow } from "./shared";

interface Assignment {
  employeeId: string;
  employeeCode: string;
  name: string;
  department: string;
  hasLogin: boolean;
  state: string;
  since: string | null;
  distance: number | null;
  lastSyncAt: string | null;
  permission: string;
  assignedAt: string;
  assignedBy: string;
}

interface Activity {
  inside: { employeeId: string; name: string; code: string; since: string | null; sinceText: string }[];
  events: EventRow[];
}

export default function GeofenceDetail({ id }: { id: string }) {
  const { hasPermission } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const options = useGeofenceOptions();
  const [g, setG] = useState<GeofenceRow | null>(null);
  const [people, setPeople] = useState<Assignment[] | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<"people" | "activity" | "config" | "coords">("people");
  const [assigning, setAssigning] = useState(false);
  const [removing, setRemoving] = useState<Assignment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [eventFilter, setEventFilter] = useState<"" | "ENTRY" | "EXIT">("");

  const load = useCallback(async () => {
    try {
      const [geo, assigned, act] = await Promise.all([
        apiFetch<GeofenceRow>(`/api/hr/geofences/${id}`),
        apiFetch<Assignment[]>(`/api/hr/geofences/${id}/assignments`),
        apiFetch<Activity>(`/api/hr/geofences/${id}/activity`),
      ]);
      setG(geo);
      setPeople(assigned);
      setActivity(act);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load });

  const area = useMemo(() => (g?.type === "POLYGON" && g.polygon.length >= 3 ? polygonAreaCentroid(g.polygon).area : 0), [g]);

  async function setStatus(next: "ACTIVE" | "INACTIVE") {
    if (!g) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/hr/geofences/${g.id}/status`, { method: "POST", body: JSON.stringify({ status: next }) });
      if (notifyHeld(toast, res)) return;
      toast.success(next === "ACTIVE" ? "Activated" : "Deactivated", next === "INACTIVE" ? "Nobody is tracked against it until it is activated again." : undefined);
      await load();
    } catch (err) {
      toast.error("Could not change the status", err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function unassign() {
    if (!removing) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/hr/geofences/${id}/assignments/${removing.employeeId}`, { method: "DELETE" });
      if (!notifyHeld(toast, res)) toast.success(`${removing.name} removed`);
      setRemoving(null);
      await load();
    } catch (err) {
      toast.error("Could not remove", err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/hr/geofences/${id}`, { method: "DELETE" });
      if (notifyHeld(toast, res)) {
        setBusy(false);
        return;
      }
      toast.success("Geofence deleted", "Its entry and exit history stays in the reports.");
      router.push("/hr/geofencing/fences");
    } catch (err) {
      toast.error("Could not delete", err instanceof ApiError ? err.message : undefined);
      setBusy(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load the geofence."} onRetry={load} />;
  if (!g || !people || !activity) return <SkeletonBlock lines={10} />;

  const canEdit = hasPermission("hr-geofences.edit");
  const inside = people.filter((p) => p.state === "INSIDE").length;
  const outside = people.filter((p) => p.state === "OUTSIDE").length;
  const events = eventFilter ? activity.events.filter((e) => e.eventType === eventFilter) : activity.events;

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/hr/geofencing/fences">Geofences</Link>}
        title={g.name}
        description={
          <span className="gfHeadMeta">
            <span className="cellMono">{g.code}</span>
            {g.status === "ACTIVE" ? <span className="badge badgeSuccess">Active</span> : <span className="badge badgeNeutral">Inactive</span>}
            <PurposeBadge purpose={g.purpose} />
            <span>{g.type === "CIRCLE" ? `Circle · ${radiusLabel(g.radius)}` : `Polygon · ${g.polygon.length} points`}</span>
            {g.branchName && <span>{g.branchName}</span>}
          </span>
        }
        actions={
          <>
            {canEdit && (
              <>
                <button type="button" className="button buttonSecondary" onClick={() => setStatus(g.status === "ACTIVE" ? "INACTIVE" : "ACTIVE")} disabled={busy}>
                  {g.status === "ACTIVE" ? "Deactivate" : "Activate"}
                </button>
                <Link href={`/hr/geofencing/fences/${g.id}/edit`} className="button buttonSecondary">
                  Edit
                </Link>
                <button type="button" className="button buttonPrimary" onClick={() => setAssigning(true)}>
                  Assign employees
                </button>
              </>
            )}
            {hasPermission("hr-geofences.delete") && (
              <button type="button" className="button buttonGhost gfDangerText" onClick={() => setDeleting(true)}>
                Delete
              </button>
            )}
          </>
        }
      />

      <div className="hrKpis">
        <div className="hrKpi">
          <span className="hrKpiLabel">Assigned</span>
          <span className="hrKpiValue">{people.length}</span>
          <span className="hrKpiSub">{people.filter((p) => !p.hasLogin).length} without app login</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Inside now</span>
          <span className="hrKpiValue gfKpiInside">{inside}</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Outside</span>
          <span className="hrKpiValue gfKpiOutside">{outside}</span>
          <span className="hrKpiSub">{people.length - inside - outside} not known yet</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Working hours</span>
          <span className="hrKpiValue gfKpiText">{scheduleText(g.schedule)}</span>
        </div>
      </div>

      <div className="gfDetailGrid">
        <section className="card gfMapCard">
          <GeoMap fences={[toMapFence({ ...g, insideCount: inside })]} selectedFenceId={g.id} height={420} fitKey={g.id + g.updatedAt} />
          <div className="gfMapFoot">
            <span className="hrMuted cellMono">
              {g.latitude.toFixed(6)}, {g.longitude.toFixed(6)}
            </span>
            <span className="hrMuted">{g.type === "CIRCLE" ? radiusLabel(g.radius) : area >= 1_000_000 ? `${(area / 1_000_000).toFixed(2)} km²` : `${Math.round(area).toLocaleString("en-IN")} m²`}</span>
          </div>
        </section>

        <Card title="Inside now" action={<span className="hrMuted">{activity.inside.length}</span>} bodyStyle={{ padding: 0 }}>
          {activity.inside.length === 0 ? (
            <EmptyState compact title="Nobody inside right now" />
          ) : (
            <ul className="gfInsideList">
              {activity.inside.map((p) => (
                <li key={p.employeeId}>
                  <span className="gfAvatar" aria-hidden>
                    {p.name
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((w) => w[0])
                      .join("")}
                  </span>
                  <span>
                    <strong>{p.name}</strong>
                    <span className="hrMuted">
                      {p.code} · since {p.sinceText.slice(11) || "—"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="tabBar" role="tablist" aria-label="Geofence details" style={{ margin: "1.25rem 0 0.75rem" }}>
        {(
          [
            ["people", `Assigned employees (${people.length})`],
            ["activity", "Entry & exit history"],
            ["config", "Configuration"],
            ["coords", "Boundary coordinates"],
          ] as const
        ).map(([v, label]) => (
          <button key={v} type="button" role="tab" className="tabBarItem" aria-selected={tab === v} onClick={() => setTab(v)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "people" && (
        <div className="tableWrap">
          <table className="table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Now</th>
                <th>Distance</th>
                <th>Phone last seen</th>
                <th>Assigned</th>
                <th style={{ width: "1%" }} />
              </tr>
            </thead>
            <tbody>
              {people.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      title="Nobody assigned yet"
                      description="Assign the people who work here; their Staffloom app starts watching this boundary."
                      actions={
                        canEdit && (
                          <button type="button" className="button buttonPrimary" onClick={() => setAssigning(true)}>
                            Assign employees
                          </button>
                        )
                      }
                    />
                  </td>
                </tr>
              )}
              {people.map((p) => (
                <tr key={p.employeeId}>
                  <td>
                    <Link href={`/hr/employees/${p.employeeId}`} className="cellLink">
                      {p.name}
                    </Link>
                    <div className="hrMuted cellMono">
                      {p.employeeCode}
                      {p.department && ` · ${p.department}`}
                    </div>
                  </td>
                  <td>
                    <StateBadge state={p.state} />
                    {p.since && <div className="hrMuted">since {dateTimeText(p.since)}</div>}
                  </td>
                  <td>{distanceText(p.distance)}</td>
                  <td>
                    {!p.hasLogin ? (
                      <span className="badge badgeWarning">No app login</span>
                    ) : (
                      <>
                        {agoText(p.lastSyncAt)}
                        {(p.permission === "DENIED" || p.permission === "DENIED_FOREVER") && <div className="gfDangerText">Location permission denied</div>}
                        {p.permission === "WHILE_IN_USE" && <div className="hrMuted">Only while the app is open</div>}
                      </>
                    )}
                  </td>
                  <td>
                    {fmtDate(p.assignedAt)}
                    {p.assignedBy && <div className="hrMuted">by {p.assignedBy}</div>}
                  </td>
                  <td>
                    {canEdit && (
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => setRemoving(p)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "activity" && (
        <section className="card">
          <div className="cardHeader">
            <h2 className="cardTitle" style={{ margin: 0 }}>
              Latest 100 entries and exits
            </h2>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <div className="tabBar" role="tablist" aria-label="Event type">
                {(
                  [
                    ["", "All"],
                    ["ENTRY", "Entries"],
                    ["EXIT", "Exits"],
                  ] as const
                ).map(([v, l]) => (
                  <button key={v || "all"} type="button" role="tab" className="tabBarItem" aria-selected={eventFilter === v} onClick={() => setEventFilter(v)}>
                    {l}
                  </button>
                ))}
              </div>
              {hasPermission("hr-geofence-events.view") && (
                <Link href={`/hr/geofencing/events?geofenceId=${g.id}`} className="textLink">
                  Full log
                </Link>
              )}
            </div>
          </div>
          <div className="cardBody" style={{ padding: 0 }}>
            {events.length === 0 ? (
              <EmptyState compact title="No entries or exits yet" />
            ) : (
              <ol className="gfTimeline">
                {events.map((e) => (
                  <li key={e.id} data-type={e.eventType}>
                    <span className="gfTimelineDot" aria-hidden />
                    <div className="gfTimelineBody">
                      <div>
                        <strong>{e.employeeName}</strong> <EventBadge type={e.eventType} /> <span className="hrMuted cellMono">{e.employeeCode}</span>
                      </div>
                      <div className="hrMuted">
                        {e.accuracy != null && `±${e.accuracy} m`}
                        {e.initial && " · tracking started inside"}
                        {e.delayed && ` · received ${e.receivedTime.slice(11)} (offline)`}
                        {!e.withinSchedule && " · outside working hours"}
                      </div>
                    </div>
                    <time className="gfTimelineTime">
                      {e.time}
                      <span>{dayText(e.day)}</span>
                    </time>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      )}

      {tab === "config" && (
        <section className="card">
          <div className="cardBody">
            <dl className="gfDl">
              <dt>Description</dt>
              <dd>{g.description || "—"}</dd>
              <dt>Address</dt>
              <dd>{g.address || "—"}</dd>
              <dt>Detection</dt>
              <dd>{[g.entryEnabled && "Entries", g.exitEnabled && "Exits"].filter(Boolean).join(" and ")}</dd>
              <dt>Working hours</dt>
              <dd>{scheduleText(g.schedule)}</dd>
              <dt>Alerts</dt>
              <dd>
                {[
                  (g.notify.onEntry || g.purpose === "RESTRICTED") && "on arrival",
                  g.notify.onExit && "on leaving",
                  g.notify.outsideAfterMinutes > 0 && `away longer than ${g.notify.outsideAfterMinutes} min`,
                ]
                  .filter(Boolean)
                  .join(", ") || "None"}
              </dd>
              <dt>Who is told</dt>
              <dd>
                {[g.notify.employee && "the employee", g.notify.manager && "their reporting manager", ...(g.notifyUsers ?? []).map((u) => u.name)].filter(Boolean).join(", ") || "Nobody"}
              </dd>
              <dt>Created</dt>
              <dd>
                {dateTimeText(g.createdAt)}
                {g.createdByName && ` by ${g.createdByName}`}
              </dd>
              <dt>Last changed</dt>
              <dd>{dateTimeText(g.updatedAt)}</dd>
            </dl>
          </div>
        </section>
      )}

      {tab === "coords" && (
        <section className="card">
          <div className="cardBody">
            {g.type === "CIRCLE" ? (
              <dl className="gfDl">
                <dt>Centre latitude</dt>
                <dd className="cellMono">{g.latitude.toFixed(7)}</dd>
                <dt>Centre longitude</dt>
                <dd className="cellMono">{g.longitude.toFixed(7)}</dd>
                <dt>Radius</dt>
                <dd>{g.radius} m</dd>
              </dl>
            ) : (
              <table className="table miniTable">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Latitude</th>
                    <th>Longitude</th>
                  </tr>
                </thead>
                <tbody>
                  {g.polygon.map((p, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td className="cellMono">{p.lat.toFixed(7)}</td>
                      <td className="cellMono">{p.lng.toFixed(7)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {assigning && options && <AssignDialog geofence={g} options={options} onClose={() => setAssigning(false)} onDone={load} />}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          message={`Their phone stops watching ${g.name}. Entries and exits already recorded stay.`}
          confirmLabel="Remove"
          busy={busy}
          onConfirm={unassign}
          onCancel={() => setRemoving(null)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${g.name}?`}
          message="It stops being monitored and its assignments are removed. Entries and exits already recorded stay in the log and the reports."
          confirmLabel="Delete geofence"
          busy={busy}
          onConfirm={remove}
          onCancel={() => setDeleting(false)}
        />
      )}
    </>
  );
}
