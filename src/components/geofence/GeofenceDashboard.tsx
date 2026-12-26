"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import { ErrorState, SkeletonBlock, EmptyState } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, Card } from "@/components/hr/HrKit";
import EChart from "@/components/charts/EChart";
import { IconPlus, IconRefresh } from "@/components/icons";
import GeoMap from "./GeoMap";
import { EventBadge, PurposeBadge, dayText, sizeText, toMapFence, type GeofenceRow } from "./shared";

interface Dashboard {
  today: string;
  totals: { geofences: number; active: number; inactive: number; circles: number; polygons: number; restricted: number };
  people: { assigned: number; tracked: number; inside: number; outside: number; inRestricted: number; unknown: number };
  todayEvents: { entries: number; exits: number };
  health: { LIVE: number; STALE: number; OFF: number; NEVER: number };
  trend: { day: string; entries: number; exits: number }[];
  recent: { id: string; eventType: "ENTRY" | "EXIT"; time: string; day: string; employeeId: string; employeeName: string; employeeCode: string; geofenceId: string; geofenceName: string; purpose: string; delayed: boolean; initial: boolean }[];
  fences: (GeofenceRow & { insideCount: number; assignedCount: number })[];
}

function cssVar(name: string, fallback: string) {
  if (typeof window === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export default function GeofenceDashboard() {
  const { hasPermission } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    try {
      setData(await apiFetch<Dashboard>("/api/hr/geofences/dashboard", undefined, { background }));
      setError(null);
    } catch (err) {
      if (!background) setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load
    load();
    // Quiet refresh while the screen is open.
    const t = setInterval(() => document.visibilityState === "visible" && load(true), 30_000);
    return () => clearInterval(t);
  }, [load]);
  useShortcutScope({ onRefresh: () => load() });

  const chart = useMemo(() => {
    if (!data) return null;
    const ink = cssVar("--text-secondary", "#64748b");
    const grid = cssVar("--border-subtle", "#eef0f3");
    const surface = cssVar("--surface", "#ffffff");
    const bar = (name: string, color: string, values: number[]) => ({
      name,
      type: "bar" as const,
      data: values,
      barMaxWidth: 14,
      barGap: "15%",
      itemStyle: { color, borderRadius: [4, 4, 0, 0], borderColor: surface, borderWidth: 1 },
      emphasis: { focus: "series" as const },
    });
    return {
      grid: { left: 32, right: 12, top: 30, bottom: 26 },
      legend: { top: 0, right: 0, icon: "roundRect", itemWidth: 10, itemHeight: 10, textStyle: { color: ink, fontSize: 12 } },
      tooltip: { trigger: "axis" as const, axisPointer: { type: "shadow" as const } },
      xAxis: {
        type: "category" as const,
        data: data.trend.map((t) => dayText(t.day).slice(0, 6)),
        axisLine: { lineStyle: { color: grid } },
        axisTick: { show: false },
        axisLabel: { color: ink, fontSize: 11 },
      },
      yAxis: { type: "value" as const, minInterval: 1, splitLine: { lineStyle: { color: grid } }, axisLabel: { color: ink, fontSize: 11 } },
      series: [bar("Entries", cssVar("--chart-1", "#2a78d6"), data.trend.map((t) => t.entries)), bar("Exits", cssVar("--chart-2", "#eb6834"), data.trend.map((t) => t.exits))],
    };
  }, [data]);

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const canCreate = hasPermission("hr-geofences.create");
  const fences = data?.fences ?? [];
  const mapFences = fences.map(toMapFence);
  const trendEmpty = !data || data.trend.every((t) => !t.entries && !t.exits);

  return (
    <>
      <PageHeader
        eyebrow="Geofencing"
        title="Geofencing overview"
        description={data ? `Who is where today, ${dayText(data.today)}. Entries and exits are worked out by the server from each phone's readings.` : "Boundaries, people inside and today's entries and exits."}
        actions={
          <>
            <button type="button" className="button buttonSecondary buttonIcon" onClick={() => load()} disabled={loading} aria-label="Refresh" title="Refresh (Ctrl + R)">
              {loading ? <span className="spinner" /> : <IconRefresh />}
            </button>
            {hasPermission("hr-geofence-monitor.view") && (
              <Link href="/hr/geofencing/monitor" className="button buttonSecondary">
                Live map
              </Link>
            )}
            {canCreate && (
              <Link href="/hr/geofencing/fences/new" className="button buttonPrimary">
                <IconPlus /> New geofence
              </Link>
            )}
          </>
        }
      />

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the dashboard."} onRetry={() => load()} />}
      {!data && !error && (
        <div className="hrGrid">
          <SkeletonBlock lines={4} />
          <SkeletonBlock lines={4} />
          <SkeletonBlock lines={4} />
        </div>
      )}

      {data && data.totals.geofences === 0 && (
        <EmptyState
          title="No geofences yet"
          description="Draw a circle or a polygon around an office, a site or a client location, then assign the people who work there. Their Staffloom app does the rest."
          actions={
            canCreate && (
              <Link href="/hr/geofencing/fences/new" className="button buttonPrimary">
                <IconPlus /> Create the first geofence
              </Link>
            )
          }
        />
      )}

      {data && data.totals.geofences > 0 && (
        <>
          <div className="hrKpis">
            <Kpi label="Geofences" value={data.totals.geofences} sub={`${data.totals.active} active · ${data.totals.inactive} inactive`} href="/hr/geofencing/fences" />
            <Kpi label="Assigned employees" value={data.people.assigned} sub={`${data.people.tracked} on active geofences`} />
            <Kpi label="Inside now" value={<span className="gfKpiInside">{data.people.inside}</span>} sub={data.people.inRestricted ? `${data.people.inRestricted} in a restricted area` : "In at least one geofence"} href="/hr/geofencing/monitor?state=INSIDE" />
            <Kpi label="Outside assigned" value={<span className="gfKpiOutside">{data.people.outside}</span>} sub={`${data.people.unknown} not known yet`} href="/hr/geofencing/monitor?state=OUTSIDE" />
            <Kpi label="Entries today" value={data.todayEvents.entries} href={`/hr/geofencing/events?from=${data.today}&to=${data.today}&eventType=ENTRY`} />
            <Kpi label="Exits today" value={data.todayEvents.exits} href={`/hr/geofencing/events?from=${data.today}&to=${data.today}&eventType=EXIT`} />
          </div>

          <div className="gfDashGrid">
            <section className="card gfMapCard">
              <div className="cardHeader">
                <h2 className="cardTitle" style={{ margin: 0 }}>
                  All geofences
                </h2>
                <div className="gfLegend">
                  <span data-kind="work">Workplace</span>
                  <span data-kind="restricted">Restricted</span>
                  <span data-kind="inactive">Inactive</span>
                </div>
              </div>
              <GeoMap fences={mapFences} height={440} selectedFenceId={selected} onFenceClick={(id) => (selected === id ? router.push(`/hr/geofencing/fences/${id}`) : setSelected(id))} fitKey={fences.length} />
              {selected && (
                <div className="gfMapFoot">
                  {(() => {
                    const g = fences.find((f) => f.id === selected);
                    if (!g) return null;
                    return (
                      <>
                        <div>
                          <strong>{g.name}</strong> <PurposeBadge purpose={g.purpose} />
                          <div className="hrMuted">
                            {g.type === "CIRCLE" ? "Circle" : "Polygon"} · {sizeText(g)} · {g.insideCount} inside of {g.assignedCount} assigned
                          </div>
                        </div>
                        <Link href={`/hr/geofencing/fences/${g.id}`} className="button buttonSecondary buttonSm">
                          Open
                        </Link>
                      </>
                    );
                  })()}
                </div>
              )}
            </section>

            <div className="gfDashSide">
              <Card title="Tracking health" action={<span className="hrMuted">{data.people.tracked} phones</span>}>
                <div className="gfHealthGrid">
                  <div data-health="LIVE">
                    <strong>{data.health.LIVE}</strong>
                    <span>Live</span>
                  </div>
                  <div data-health="STALE">
                    <strong>{data.health.STALE}</strong>
                    <span>No recent update</span>
                  </div>
                  <div data-health="OFF">
                    <strong>{data.health.OFF}</strong>
                    <span>Location off</span>
                  </div>
                  <div data-health="NEVER">
                    <strong>{data.health.NEVER}</strong>
                    <span>Never connected</span>
                  </div>
                </div>
                <p className="hrMuted" style={{ margin: "0.75rem 0 0" }}>
                  &ldquo;Never connected&rdquo; means the employee hasn&apos;t opened the Staffloom app with location allowed yet.
                </p>
              </Card>

              <Card
                title="Recent activity"
                action={
                  hasPermission("hr-geofence-events.view") && (
                    <Link href="/hr/geofencing/events" className="textLink">
                      View all
                    </Link>
                  )
                }
                bodyStyle={{ padding: 0 }}
              >
                {data.recent.length === 0 ? (
                  <EmptyState compact title="No entries or exits yet" description="They appear here as soon as an assigned employee's phone crosses a boundary." />
                ) : (
                  <ol className="gfTimeline">
                    {data.recent.map((e) => (
                      <li key={e.id} data-type={e.eventType}>
                        <span className="gfTimelineDot" aria-hidden />
                        <div className="gfTimelineBody">
                          <div>
                            <strong>{e.employeeName}</strong> <EventBadge type={e.eventType} />
                          </div>
                          <div className="hrMuted">
                            {e.geofenceName}
                            {e.initial ? " · tracking started inside" : ""}
                            {e.delayed ? " · sent later (offline)" : ""}
                          </div>
                        </div>
                        <time className="gfTimelineTime">
                          {e.time}
                          <span>{e.day === data.today ? "Today" : dayText(e.day).slice(0, 6)}</span>
                        </time>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>
            </div>
          </div>

          <Card title="Entries and exits, last 14 days">
            {chart && <EChart option={chart} height={240} empty={trendEmpty} emptyMessage="No entries or exits in the last 14 days." />}
          </Card>
        </>
      )}
    </>
  );
}
