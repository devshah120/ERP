"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import FilterDropdown from "@/components/ui/FilterDropdown";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { todayKey } from "@/components/hr/HrKit";
import GeoMap, { type MapPerson, type MapTrail } from "./GeoMap";
import { HealthBadge, StateBadge, agoText, dateTimeText, distanceText, toMapFence, type GeofenceRow } from "./shared";

interface Person {
  employeeId: string;
  employeeCode: string;
  name: string;
  department: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  speed: number | null;
  recordedAt: string | null;
  lastSyncAt: string | null;
  device: { platform: string; appVersion: string; permission: string; servicesEnabled: boolean; trackingEnabled: boolean; battery: number | null } | null;
  health: "LIVE" | "STALE" | "OFF" | "NEVER";
  state: "INSIDE" | "OUTSIDE" | "UNKNOWN";
  insideOf: { id: string; name: string; purpose: string }[];
  nearest: { geofenceId: string; name: string; distance: number } | null;
  assigned: string[];
}

interface Monitor {
  serverTime: string;
  heartbeatMinutes: number;
  fences: GeofenceRow[];
  people: Person[];
}

interface Trail {
  day: string;
  historyKept: boolean;
  retentionDays: number;
  points: { lat: number; lng: number; accuracy: number | null; at: string; time: string }[];
  events: { id: string; eventType: "ENTRY" | "EXIT"; geofenceName: string; lat: number; lng: number; time: string }[];
}

const POLL_MS = 15_000;
const PERMISSION_TEXT: Record<string, string> = { ALWAYS: "Allowed all the time", WHILE_IN_USE: "Only while the app is open", DENIED: "Denied", DENIED_FOREVER: "Denied (blocked in settings)", UNKNOWN: "Not reported" };

export default function LiveMonitor() {
  const params = useSearchParams();
  const [data, setData] = useState<Monitor | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [state, setState] = useState(params.get("state") ?? "");
  const [health, setHealth] = useState("");
  const [geofenceId, setGeofenceId] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(params.get("employee"));
  const [trailDay, setTrailDay] = useState(todayKey());
  const [trail, setTrail] = useState<Trail | null>(null);
  const [showTrail, setShowTrail] = useState(false);
  const [focus, setFocus] = useState<{ lat: number; lng: number; zoom?: number; key: number } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [paused, setPaused] = useState(false);
  const inFlight = useRef(false);
  const focusSeq = useRef(0);

  const load = useCallback(
    async (background = false) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const p = new URLSearchParams();
        if (geofenceId) p.set("geofenceId", geofenceId);
        setData(await apiFetch<Monitor>(`/api/hr/geofences/monitor?${p.toString()}`, undefined, { background }));
        setUpdatedAt(Date.now());
        setError(null);
      } catch (err) {
        if (!background) setError(err);
      } finally {
        inFlight.current = false;
      }
    },
    [geofenceId]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load and on filter change
    load();
  }, [load]);

  // Live: poll while the tab is visible and not paused.
  useEffect(() => {
    if (paused) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load(true);
    }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      clearInterval(t);
      clearInterval(tick);
    };
  }, [load, paused]);
  useShortcutScope({ onRefresh: () => load() });

  useEffect(() => {
    if (!selected || !showTrail) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clears the trail when hidden
      setTrail(null);
      return;
    }
    let cancelled = false;
    apiFetch<Trail>(`/api/hr/geofences/monitor/${selected}?date=${trailDay}`)
      .then((t) => !cancelled && setTrail(t))
      .catch(() => !cancelled && setTrail(null));
    return () => {
      cancelled = true;
    };
  }, [selected, showTrail, trailDay, updatedAt]);

  const people = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.people ?? []).filter((p) => (!state || p.state === state) && (!health || p.health === health) && (!q || p.name.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q) || p.department.toLowerCase().includes(q)));
  }, [data, state, health, query]);

  const counts = useMemo(() => {
    const c = { INSIDE: 0, OUTSIDE: 0, UNKNOWN: 0 };
    for (const p of data?.people ?? []) c[p.state] += 1;
    return c;
  }, [data]);

  const mapPeople: MapPerson[] = people
    .filter((p) => p.latitude != null && p.longitude != null)
    .map((p) => ({ id: p.employeeId, name: p.name, lat: p.latitude!, lng: p.longitude!, accuracy: p.accuracy, state: p.state, health: p.health, detail: `${p.insideOf.map((g) => g.name).join(", ") || (p.nearest ? `${distanceText(p.nearest.distance)} from ${p.nearest.name}` : "")} · ${agoText(p.recordedAt, now)}` }));

  const mapTrail: MapTrail | null = trail && showTrail ? { points: trail.points, events: trail.events.map((e) => ({ lat: e.lat, lng: e.lng, eventType: e.eventType, label: `${e.eventType === "ENTRY" ? "Entered" : "Left"} ${e.geofenceName} at ${e.time}` })) } : null;

  const sel = data?.people.find((p) => p.employeeId === selected) ?? null;

  function pick(p: Person) {
    setSelected(p.employeeId);
    if (p.latitude != null && p.longitude != null) setFocus({ lat: p.latitude, lng: p.longitude, zoom: 17, key: ++focusSeq.current });
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader
        eyebrow="Geofencing"
        title="Live monitoring"
        description="Last known position of every employee assigned to an active geofence. Visible only to people with the Live location monitoring right."
        actions={
          <div className="gfLiveStatus">
            <span className="gfLiveDot" data-paused={paused || undefined} aria-hidden />
            <span>{paused ? "Paused" : updatedAt ? `Updated ${agoText(new Date(updatedAt).toISOString(), now)}` : "Connecting…"}</span>
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => setPaused((v) => !v)}>
              {paused ? "Resume" : "Pause"}
            </button>
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => load()}>
              Refresh
            </button>
          </div>
        }
      />

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load locations."} onRetry={() => load()} />}
      {!data && !error && <SkeletonBlock lines={10} />}

      {data && (
        <div className="gfLive">
          <aside className="gfLiveList card">
            <div className="gfLiveFilters">
              <SearchBox value={query} onChange={setQuery} placeholder="Search employee…" width="100%" />
              <div className="gfChipsRow" role="group" aria-label="Where">
                {(
                  [
                    ["", `All ${data.people.length}`],
                    ["INSIDE", `Inside ${counts.INSIDE}`],
                    ["OUTSIDE", `Outside ${counts.OUTSIDE}`],
                    ["UNKNOWN", `Unknown ${counts.UNKNOWN}`],
                  ] as const
                ).map(([v, l]) => (
                  <button key={v || "all"} type="button" className="gfFilterChip" data-state={v} aria-pressed={state === v} onClick={() => setState(v)}>
                    {l}
                  </button>
                ))}
              </div>
              <div className="gfSearchRow">
                <FilterDropdown label="Geofence" value={geofenceId} onChange={setGeofenceId} options={data.fences.map((g) => ({ value: g.id, label: g.name }))} />
                <FilterDropdown
                  label="Phone"
                  value={health}
                  onChange={setHealth}
                  options={[
                    { value: "LIVE", label: "Live" },
                    { value: "STALE", label: "No recent update" },
                    { value: "OFF", label: "Location off" },
                    { value: "NEVER", label: "Never connected" },
                  ]}
                />
              </div>
            </div>
            {people.length === 0 ? (
              <EmptyState compact variant={data.people.length ? "search" : undefined} title={data.people.length ? "Nobody matches" : "Nobody is tracked yet"} description={data.people.length ? undefined : "Assign employees to an active geofence; they appear here once their app checks in."} />
            ) : (
              <ul className="gfPeople">
                {people.map((p) => (
                  <li key={p.employeeId}>
                    <button type="button" className="gfPerson" aria-current={p.employeeId === selected || undefined} onClick={() => pick(p)}>
                      <span className="gfAvatar" data-state={p.state} aria-hidden>
                        {p.name
                          .split(/\s+/)
                          .slice(0, 2)
                          .map((w) => w[0])
                          .join("")}
                      </span>
                      <span className="gfPersonMain">
                        <strong>{p.name}</strong>
                        <span className="hrMuted">
                          {p.insideOf.length ? p.insideOf.map((g) => g.name).join(", ") : p.nearest ? `${distanceText(p.nearest.distance)} · ${p.nearest.name}` : p.employeeCode}
                        </span>
                      </span>
                      <span className="gfPersonSide">
                        <StateBadge state={p.state} />
                        <span className="hrMuted">{agoText(p.recordedAt, now)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>

          <section className="gfLiveMap card gfMapCard">
            <GeoMap fences={data.fences.map(toMapFence)} people={mapPeople} trail={mapTrail} selectedPersonId={selected} onPersonClick={(id) => setSelected(id)} fitKey={`${geofenceId}-${data.fences.length}`} focus={focus} height="100%" />
            {sel && (
              <div className="gfPersonCard">
                <div className="gfPersonCardHead">
                  <div>
                    <strong>{sel.name}</strong>
                    <div className="hrMuted cellMono">
                      {sel.employeeCode}
                      {sel.department && ` · ${sel.department}`}
                    </div>
                  </div>
                  <button type="button" className="button buttonGhost buttonSm" onClick={() => setSelected(null)} aria-label="Close">
                    ×
                  </button>
                </div>
                <div className="gfPersonCardBadges">
                  <StateBadge state={sel.state} />
                  <HealthBadge health={sel.health} />
                </div>
                <dl className="gfDl gfDlCompact">
                  <dt>Current geofence</dt>
                  <dd>{sel.insideOf.map((g) => g.name).join(", ") || "None"}</dd>
                  <dt>Position</dt>
                  <dd className="cellMono">{sel.latitude != null ? `${sel.latitude.toFixed(6)}, ${sel.longitude!.toFixed(6)}` : "—"}</dd>
                  <dt>Accuracy</dt>
                  <dd>{sel.accuracy != null ? `±${Math.round(sel.accuracy)} m` : "—"}</dd>
                  <dt>Reading taken</dt>
                  <dd>{dateTimeText(sel.recordedAt)}</dd>
                  <dt>Last sync</dt>
                  <dd>
                    {dateTimeText(sel.lastSyncAt)} <span className="hrMuted">({agoText(sel.lastSyncAt, now)})</span>
                  </dd>
                  <dt>Location permission</dt>
                  <dd>{sel.device ? PERMISSION_TEXT[sel.device.permission] ?? sel.device.permission : "—"}</dd>
                  {sel.device && (
                    <>
                      <dt>Phone</dt>
                      <dd>
                        {[sel.device.platform, sel.device.appVersion && `app ${sel.device.appVersion}`, sel.device.battery != null && `battery ${Math.round(sel.device.battery)}%`, !sel.device.servicesEnabled && "GPS off"].filter(Boolean).join(" · ") || "—"}
                      </dd>
                    </>
                  )}
                  <dt>Assigned to</dt>
                  <dd>{sel.assigned.join(", ")}</dd>
                </dl>
                <div className="gfTrailBar">
                  <label className="gfSwitch">
                    <input type="checkbox" checked={showTrail} onChange={(e) => setShowTrail(e.target.checked)} />
                    <span>Show trail</span>
                  </label>
                  {showTrail && <input className="input" type="date" value={trailDay} max={todayKey()} onChange={(e) => setTrailDay(e.target.value)} aria-label="Trail date" />}
                </div>
                {showTrail && trail && (
                  <p className="hrMuted" style={{ margin: 0 }}>
                    {!trail.historyKept
                      ? "The location trail is off (Tracking Settings keep no history); only entries and exits are shown."
                      : `${trail.points.length} readings, ${trail.events.length} entries / exits. Trail kept ${trail.retentionDays} days.`}
                  </p>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
