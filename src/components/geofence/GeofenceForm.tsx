"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { useToast } from "@/components/ui/Toast";
import PageHeader from "@/components/ui/PageHeader";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { haversine, polygonAreaCentroid, shapeProblem, type Shape } from "@/lib/geofence/geo";
import GeoMap, { radiusLabel, type EditShape } from "./GeoMap";
import EmployeePicker from "./EmployeePicker";
import { DAY_SHORT, toMapFence, useGeofenceOptions, type GeofenceRow, type NotifyConfig, type Schedule } from "./shared";

interface FormState {
  name: string;
  description: string;
  purpose: "WORKPLACE" | "RESTRICTED";
  branchId: string;
  status: "ACTIVE" | "INACTIVE";
  address: string;
  shape: EditShape;
  entryEnabled: boolean;
  exitEnabled: boolean;
  useSchedule: boolean;
  schedule: Schedule;
  notify: NotifyConfig;
}

const EMPTY: FormState = {
  name: "",
  description: "",
  purpose: "WORKPLACE",
  branchId: "",
  status: "ACTIVE",
  address: "",
  shape: { type: "CIRCLE", center: null, radius: 150 },
  entryEnabled: true,
  exitEnabled: true,
  useSchedule: false,
  schedule: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
  notify: { onEntry: false, onExit: true, employee: true, manager: false, userIds: [], outsideAfterMinutes: 0 },
};

function fromRow(g: GeofenceRow): FormState {
  return {
    name: g.name,
    description: g.description,
    purpose: g.purpose,
    branchId: g.branchId ?? "",
    status: g.status,
    address: g.address,
    shape: g.type === "CIRCLE" ? { type: "CIRCLE", center: { lat: g.latitude, lng: g.longitude }, radius: g.radius } : { type: "POLYGON", polygon: g.polygon },
    entryEnabled: g.entryEnabled,
    exitEnabled: g.exitEnabled,
    useSchedule: Boolean(g.schedule),
    schedule: g.schedule ?? EMPTY.schedule,
    notify: { ...EMPTY.notify, ...g.notify },
  };
}

function toShape(s: EditShape): Shape {
  return s.type === "CIRCLE" ? { type: "CIRCLE", latitude: s.center?.lat ?? NaN, longitude: s.center?.lng ?? NaN, radius: s.radius } : { type: "POLYGON", polygon: s.polygon };
}

interface Place {
  label: string;
  lat: number;
  lng: number;
  kind: string;
}

/** Create or edit a geofence: the boundary is drawn on the map, which is also the live preview. */
export default function GeofenceForm({ id }: { id?: string }) {
  const router = useRouter();
  const toast = useToast();
  const options = useGeofenceOptions();
  const [form, setForm] = useState<FormState | null>(id ? null : EMPTY);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assign, setAssign] = useState<Set<string>>(new Set());
  const [others, setOthers] = useState<GeofenceRow[]>([]);
  const [radiusUnit, setRadiusUnit] = useState<"m" | "km">("m");
  const [search, setSearch] = useState("");
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [focus, setFocus] = useState<{ lat: number; lng: number; zoom?: number; key: number } | null>(null);
  const focusSeq = useRef(0);

  useEffect(() => {
    if (!id) return;
    apiFetch<GeofenceRow>(`/api/hr/geofences/${id}`)
      .then((g) => {
        setForm(fromRow(g));
        if (g.radius >= 1000) setRadiusUnit("km");
      })
      .catch(setLoadError);
  }, [id]);

  // Other geofences, faintly, so a new one isn't drawn on top of an old one by mistake.
  useEffect(() => {
    apiFetch<{ items: GeofenceRow[] }>("/api/hr/geofences?pageSize=200&status=ACTIVE")
      .then((r) => setOthers(r.items.filter((g) => g.id !== id)))
      .catch(() => setOthers([]));
  }, [id]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const setNotify = <K extends keyof NotifyConfig>(k: K, v: NotifyConfig[K]) => setForm((f) => (f ? { ...f, notify: { ...f.notify, [k]: v } } : f));

  const problem = form ? shapeProblem(toShape(form.shape)) : null;
  const polygonInfo = useMemo(() => {
    if (!form || form.shape.type !== "POLYGON" || form.shape.polygon.length < 3) return null;
    const { area } = polygonAreaCentroid(form.shape.polygon);
    const pts = form.shape.polygon;
    let perimeter = 0;
    for (let i = 0; i < pts.length; i++) perimeter += haversine(pts[i], pts[(i + 1) % pts.length]);
    return { area, perimeter };
  }, [form]);

  async function runSearch() {
    if (search.trim().length < 3) return;
    setSearching(true);
    try {
      setPlaces(await apiFetch<Place[]>(`/api/hr/geofences/geocode?q=${encodeURIComponent(search.trim())}`));
    } catch (err) {
      setPlaces([]);
      toast.error("Place search failed", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSearching(false);
    }
  }

  function pickPlace(p: Place) {
    setPlaces(null);
    setFocus({ lat: p.lat, lng: p.lng, zoom: 17, key: ++focusSeq.current });
    setForm((f) => {
      if (!f) return f;
      const address = f.address || p.label.slice(0, 300);
      if (f.shape.type === "CIRCLE") return { ...f, address, shape: { ...f.shape, center: { lat: Number(p.lat.toFixed(7)), lng: Number(p.lng.toFixed(7)) } } };
      return { ...f, address };
    });
  }

  function switchType(type: "CIRCLE" | "POLYGON") {
    setForm((f) => {
      if (!f || f.shape.type === type) return f;
      if (f.shape.type === "CIRCLE") return { ...f, shape: { type: "POLYGON", polygon: [] } };
      const c = f.shape.polygon.length >= 3 ? polygonAreaCentroid(f.shape.polygon).centroid : null;
      return { ...f, shape: { type: "CIRCLE", center: c, radius: 150 } };
    });
  }

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!form || saving) return;
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const s = form.shape;
    const body = {
      name: form.name,
      description: form.description,
      purpose: form.purpose,
      branchId: form.branchId || null,
      status: form.status,
      address: form.address,
      type: s.type,
      ...(s.type === "CIRCLE" ? { latitude: s.center?.lat, longitude: s.center?.lng, radius: s.radius } : { polygon: s.polygon }),
      entryEnabled: form.entryEnabled,
      exitEnabled: form.exitEnabled,
      schedule: form.useSchedule ? form.schedule : null,
      notify: { ...form.notify, outsideAfterMinutes: form.purpose === "WORKPLACE" ? form.notify.outsideAfterMinutes : 0 },
      ...(id ? {} : { employeeIds: [...assign] }),
    };
    try {
      const saved = await apiFetch<GeofenceRow>(id ? `/api/hr/geofences/${id}` : "/api/hr/geofences", { method: id ? "PUT" : "POST", body: JSON.stringify(body) });
      if (notifyHeld(toast, saved)) {
        router.push(id ? `/hr/geofencing/fences/${id}` : "/hr/geofencing/fences");
        return;
      }
      toast.success(id ? `${saved.name} saved` : `${saved.name} created`, !id && assign.size ? `${assign.size} employees assigned` : undefined);
      router.push(`/hr/geofencing/fences/${saved.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the geofence.");
      setSaving(false);
    }
  }
  useShortcutScope({ onSave: () => save() });

  if (isForbidden(loadError)) return <AccessDenied detail={(loadError as Error).message} />;
  if (loadError) return <ErrorState message={loadError instanceof ApiError ? loadError.message : "Could not load the geofence."} />;
  if (!form || !options) return <SkeletonBlock lines={8} />;

  const s = form.shape;
  const radiusValue = s.type === "CIRCLE" ? (radiusUnit === "km" ? Number((s.radius / 1000).toFixed(3)) : s.radius) : 0;

  return (
    <form onSubmit={save} noValidate>
      <PageHeader
        eyebrow="Geofencing"
        title={id ? `Edit ${form.name || "geofence"}` : "New geofence"}
        description="Draw the boundary on the map. Click to place a circle or add polygon points; drag the handles to adjust."
        actions={
          <>
            <Link href={id ? `/hr/geofencing/fences/${id}` : "/hr/geofencing/fences"} className="button buttonGhost">
              Cancel
            </Link>
            <button type="submit" className="button buttonPrimary" data-save disabled={saving}>
              {saving && <span className="spinner" />} {id ? "Save changes" : "Create geofence"}
            </button>
          </>
        }
      />
      {error && (
        <div className="banner bannerError" role="alert" style={{ marginBottom: "1rem" }}>
          <span>{error}</span>
        </div>
      )}

      <div className="gfFormGrid">
        <div className="gfFormMain">
          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Details
              </h2>
            </div>
            <div className="cardBody gfFields">
              <div className="field gfSpan2">
                <label htmlFor="gf-name">
                  Name<span className="req" aria-hidden>*</span>
                </label>
                <input id="gf-name" className="input" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Ahmedabad head office" maxLength={120} autoFocus={!id} required />
              </div>
              <div className="field gfSpan2">
                <label htmlFor="gf-desc">Description</label>
                <textarea id="gf-desc" className="input" rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={500} placeholder="Main gate to the parking at the back" />
              </div>
              <div className="field gfSpan2">
                <span className="fieldLabel">Purpose</span>
                <div className="gfSegment" role="radiogroup" aria-label="Purpose">
                  {(
                    [
                      ["WORKPLACE", "Workplace", "Where assigned people should be. Alerts when they leave or stay away."],
                      ["RESTRICTED", "Restricted area", "Where they must not go. Alerts admins on every entry."],
                    ] as const
                  ).map(([v, label, help]) => (
                    <button key={v} type="button" role="radio" aria-checked={form.purpose === v} className="gfSegmentItem" onClick={() => set("purpose", v)}>
                      <strong>{label}</strong>
                      <span>{help}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label htmlFor="gf-branch">Branch / location</label>
                <select id="gf-branch" className="select" value={form.branchId} onChange={(e) => set("branchId", e.target.value)}>
                  <option value="">No branch</option>
                  {options.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span className="fieldLabel">Status</span>
                <label className="gfSwitch">
                  <input type="checkbox" checked={form.status === "ACTIVE"} onChange={(e) => set("status", e.target.checked ? "ACTIVE" : "INACTIVE")} />
                  <span>{form.status === "ACTIVE" ? "Active: monitored" : "Inactive: not monitored"}</span>
                </label>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Boundary
              </h2>
              <div className="tabBar" role="tablist" aria-label="Geofence type">
                <button type="button" role="tab" className="tabBarItem" aria-selected={s.type === "CIRCLE"} onClick={() => switchType("CIRCLE")}>
                  Circle
                </button>
                <button type="button" role="tab" className="tabBarItem" aria-selected={s.type === "POLYGON"} onClick={() => switchType("POLYGON")}>
                  Polygon
                </button>
              </div>
            </div>
            <div className="cardBody gfFields">
              <div className="field gfSpan2">
                <label htmlFor="gf-search">Find a place</label>
                <div className="gfSearchRow">
                  <input
                    id="gf-search"
                    className="input"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        runSearch();
                      }
                    }}
                    placeholder="Address, landmark or area"
                  />
                  <button type="button" className="button buttonSecondary" onClick={runSearch} disabled={searching || search.trim().length < 3}>
                    {searching && <span className="spinner" />} Search
                  </button>
                </div>
                {places && (
                  <ul className="gfPlaces">
                    {places.length === 0 && <li className="hrMuted">Nothing found. Try a nearby landmark, or click the map.</li>}
                    {places.map((p, i) => (
                      <li key={i}>
                        <button type="button" onClick={() => pickPlace(p)}>
                          {p.label}
                          <span className="hrMuted cellMono">
                            {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <span className="fieldHint">{process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ? "Search by Google Maps (OpenStreetMap when Google has no match)." : "Search by OpenStreetMap Nominatim."}</span>
              </div>

              {s.type === "CIRCLE" ? (
                <>
                  <div className="field">
                    <label htmlFor="gf-lat">Latitude</label>
                    <input
                      id="gf-lat"
                      className="input cellMono"
                      type="number"
                      step="0.000001"
                      value={s.center?.lat ?? ""}
                      onChange={(e) => set("shape", { ...s, center: { lat: Number(e.target.value), lng: s.center?.lng ?? 0 } })}
                      placeholder="23.022505"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="gf-lng">Longitude</label>
                    <input
                      id="gf-lng"
                      className="input cellMono"
                      type="number"
                      step="0.000001"
                      value={s.center?.lng ?? ""}
                      onChange={(e) => set("shape", { ...s, center: { lat: s.center?.lat ?? 0, lng: Number(e.target.value) } })}
                      placeholder="72.571365"
                    />
                  </div>
                  <div className="field gfSpan2">
                    <label htmlFor="gf-radius">Radius</label>
                    <div className="gfSearchRow">
                      <input
                        id="gf-radius"
                        className="input"
                        type="number"
                        min={radiusUnit === "km" ? 0.01 : 10}
                        step={radiusUnit === "km" ? 0.05 : 5}
                        value={radiusValue}
                        onChange={(e) => set("shape", { ...s, radius: Math.round(Number(e.target.value) * (radiusUnit === "km" ? 1000 : 1)) })}
                      />
                      <select className="select" style={{ width: "6rem" }} value={radiusUnit} onChange={(e) => setRadiusUnit(e.target.value as "m" | "km")} aria-label="Unit">
                        <option value="m">metres</option>
                        <option value="km">km</option>
                      </select>
                    </div>
                    <input className="gfRange" type="range" min={10} max={5000} step={10} value={Math.min(5000, s.radius)} onChange={(e) => set("shape", { ...s, radius: Number(e.target.value) })} aria-label="Radius slider" />
                    <span className="fieldHint">
                      {s.center ? `Covers ${radiusLabel(s.radius)} around the centre. Drag the centre to move it, the edge handle to resize.` : "Click the map (or search) to place the centre."} Allow for GPS accuracy: under 50 m is often unreliable indoors.
                    </span>
                  </div>
                </>
              ) : (
                <div className="field gfSpan2">
                  <span className="fieldLabel">Points</span>
                  <div className="gfPolyBar">
                    <span>
                      <strong>{s.polygon.length}</strong> point{s.polygon.length === 1 ? "" : "s"}
                      {polygonInfo && (
                        <span className="hrMuted">
                          {" "}
                          · {polygonInfo.area >= 1_000_000 ? `${(polygonInfo.area / 1_000_000).toFixed(2)} km²` : `${Math.round(polygonInfo.area).toLocaleString("en-IN")} m²`} · perimeter {radiusLabel(polygonInfo.perimeter)}
                        </span>
                      )}
                    </span>
                    <span style={{ display: "flex", gap: "0.375rem" }}>
                      <button type="button" className="button buttonGhost buttonSm" disabled={!s.polygon.length} onClick={() => set("shape", { type: "POLYGON", polygon: s.polygon.slice(0, -1) })}>
                        Undo last
                      </button>
                      <button type="button" className="button buttonGhost buttonSm" disabled={!s.polygon.length} onClick={() => set("shape", { type: "POLYGON", polygon: [] })}>
                        Clear
                      </button>
                    </span>
                  </div>
                  <span className="fieldHint">Click the map to add points in order around the boundary. Drag a point to move it, click it to remove it, click a small mid-point to add one on that edge.</span>
                  {s.polygon.length > 0 && (
                    <details className="gfCoords">
                      <summary>Coordinates</summary>
                      <ol>
                        {s.polygon.map((p, i) => (
                          <li key={i} className="cellMono">
                            {p.lat.toFixed(6)}, {p.lng.toFixed(6)}
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </div>
              )}
              <div className="field gfSpan2">
                <label htmlFor="gf-address">Address / landmark</label>
                <input id="gf-address" className="input" value={form.address} onChange={(e) => set("address", e.target.value)} maxLength={300} placeholder="Filled from the search result; edit freely" />
              </div>
              {problem && (s.type === "POLYGON" ? s.polygon.length > 0 : Boolean(s.center)) && <div className="fieldError gfSpan2">{problem}</div>}
            </div>
          </section>

          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Detection & working hours
              </h2>
            </div>
            <div className="cardBody gfFields">
              <label className="gfSwitch">
                <input type="checkbox" checked={form.entryEnabled} onChange={(e) => set("entryEnabled", e.target.checked)} />
                <span>Record entries</span>
              </label>
              <label className="gfSwitch">
                <input type="checkbox" checked={form.exitEnabled} onChange={(e) => set("exitEnabled", e.target.checked)} />
                <span>Record exits</span>
              </label>
              <label className="gfSwitch gfSpan2">
                <input type="checkbox" checked={form.useSchedule} onChange={(e) => set("useSchedule", e.target.checked)} />
                <span>Only alert within working hours</span>
              </label>
              {form.useSchedule && (
                <div className="gfSpan2 gfSchedule">
                  <div className="gfDays" role="group" aria-label="Working days">
                    {DAY_SHORT.map((d, i) => {
                      const on = form.schedule.days.includes(i);
                      return (
                        <button
                          key={d}
                          type="button"
                          className="gfDay"
                          aria-pressed={on}
                          onClick={() => set("schedule", { ...form.schedule, days: on ? form.schedule.days.filter((x) => x !== i) : [...form.schedule.days, i].sort() })}
                        >
                          {d}
                        </button>
                      );
                    })}
                  </div>
                  <div className="gfSearchRow">
                    <div className="field">
                      <label htmlFor="gf-start">From</label>
                      <input id="gf-start" className="input" type="time" value={form.schedule.start} onChange={(e) => set("schedule", { ...form.schedule, start: e.target.value })} />
                    </div>
                    <div className="field">
                      <label htmlFor="gf-end">To</label>
                      <input id="gf-end" className="input" type="time" value={form.schedule.end} onChange={(e) => set("schedule", { ...form.schedule, end: e.target.value })} />
                    </div>
                  </div>
                  <span className="fieldHint">Entries and exits are always recorded; alerts and &ldquo;remained outside&rdquo; only count inside these hours. An end before the start runs overnight.</span>
                </div>
              )}
            </div>
          </section>

          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Notifications
              </h2>
            </div>
            <div className="cardBody gfFields">
              <label className="gfSwitch">
                <input type="checkbox" checked={form.notify.onEntry || form.purpose === "RESTRICTED"} disabled={form.purpose === "RESTRICTED"} onChange={(e) => setNotify("onEntry", e.target.checked)} />
                <span>{form.purpose === "RESTRICTED" ? "Alert on entry (always, restricted area)" : "Alert when someone arrives"}</span>
              </label>
              <label className="gfSwitch">
                <input type="checkbox" checked={form.notify.onExit} onChange={(e) => setNotify("onExit", e.target.checked)} />
                <span>Alert when someone leaves</span>
              </label>
              <label className="gfSwitch">
                <input type="checkbox" checked={form.notify.employee} onChange={(e) => setNotify("employee", e.target.checked)} />
                <span>Tell the employee on their phone</span>
              </label>
              <label className="gfSwitch">
                <input type="checkbox" checked={form.notify.manager} onChange={(e) => setNotify("manager", e.target.checked)} />
                <span>Tell their reporting manager</span>
              </label>
              {form.purpose === "WORKPLACE" && (
                <div className="field">
                  <label htmlFor="gf-outside">Alert when away longer than</label>
                  <select id="gf-outside" className="select" value={form.notify.outsideAfterMinutes} onChange={(e) => setNotify("outsideAfterMinutes", Number(e.target.value))}>
                    <option value={0}>Off</option>
                    {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => (
                      <option key={m} value={m}>
                        {m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? "" : "s"}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="field gfSpan2">
                <label htmlFor="gf-users">Admins who get every alert</label>
                <select
                  id="gf-users"
                  className="select"
                  value=""
                  onChange={(e) => e.target.value && !form.notify.userIds.includes(e.target.value) && setNotify("userIds", [...form.notify.userIds, e.target.value])}
                >
                  <option value="">Add a person…</option>
                  {options.users
                    .filter((u) => !form.notify.userIds.includes(u.id))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email})
                      </option>
                    ))}
                </select>
                {form.notify.userIds.length > 0 && (
                  <div className="gfChips">
                    {form.notify.userIds.map((uid) => (
                      <span key={uid} className="gfChip">
                        {options.users.find((u) => u.id === uid)?.name ?? "User"}
                        <button type="button" aria-label="Remove" onClick={() => setNotify("userIds", form.notify.userIds.filter((x) => x !== uid))}>
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <span className="fieldHint">Alerts arrive in the bell on the web and in the Staffloom app&apos;s notifications.</span>
              </div>
            </div>
          </section>

          {!id && (
            <section className="card">
              <div className="cardHeader">
                <h2 className="cardTitle" style={{ margin: 0 }}>
                  Assign employees
                </h2>
                <span className="hrMuted">Optional, can be done later</span>
              </div>
              <div className="cardBody">
                <EmployeePicker options={options} value={assign} onChange={setAssign} />
              </div>
            </section>
          )}
        </div>

        <aside className="gfFormMap">
          <div className="card gfMapCard">
            <GeoMap
              height="100%"
              fences={others.map(toMapFence).map((f) => ({ ...f, status: "INACTIVE", badge: undefined }))}
              editor={{ shape: form.shape, onChange: (shape) => set("shape", shape) }}
              fitKey={id ? `edit-${id}-${others.length}` : `new-${Boolean(s.type === "CIRCLE" ? s.center : s.polygon.length)}`}
              focus={focus}
            />
            <div className="gfMapFoot">
              <span className="hrMuted">
                {s.type === "CIRCLE"
                  ? s.center
                    ? `Centre ${s.center.lat.toFixed(5)}, ${s.center.lng.toFixed(5)} · ${radiusLabel(s.radius)}`
                    : "Click the map to place the circle"
                  : s.polygon.length < 3
                    ? `Click the map to add points (${3 - s.polygon.length} more needed)`
                    : "Preview: the shaded area is the geofence"}
              </span>
              {!problem && <span className="badge badgeSuccess">Ready</span>}
            </div>
          </div>
        </aside>
      </div>
    </form>
  );
}
