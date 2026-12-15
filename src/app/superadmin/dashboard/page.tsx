"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { IconRefresh, IconSettings, IconCheck, IconAlertCircle, IconDatabase, IconShield } from "@/components/icons";
import { saFetch, qs } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, Segment, Skeleton, ErrorState, Empty, StatusBadge, ProductTags, OrgMark, Badge, useLoad, Dialog } from "../_components/ui";
import { ChartCard, columnsOption, lineOption, barsOption } from "../_components/charts";
import { fmtNum, fmtDate, fmtRelative, actionLabel, fmtBytes } from "../_components/format";

type RangeKey = "today" | "7d" | "30d" | "90d" | "year" | "custom";

interface OrgRow {
  id: string;
  legalName: string;
  logoUrl: string | null;
  ownerName: string | null;
  ownerEmail: string;
  status: string;
  products: string[];
  plan: string | null;
  createdAt: string;
  subscriptionEndsAt: string | null;
  daysLeft: number | null;
}

interface Dash {
  range: { key: RangeKey; start: string; end: string };
  kpis: Record<string, number>;
  registrations: { key: string; label: string; total: number; erp: number; hrms: number }[];
  registrationsMonthly: boolean;
  plans: { plan: string; count: number }[];
  countries: { name: string; count: number }[];
  states: { name: string; count: number }[];
  activeUsers: { month: string; label: string; users: number; organizations: number }[];
  recentRegistrations: OrgRow[];
  upcomingRenewals: OrgRow[];
  pendingVerifications: OrgRow[];
  recentActivity: { id: string; actorEmail: string; action: string; targetLabel: string | null; businessId: string | null; success: boolean; createdAt: string }[];
  security: { adminFailed24h: number; adminSuspicious7d: number };
}

interface Health {
  checkedAt: string;
  api: { ok: boolean; uptimeSeconds: number; node: string; rssBytes: number };
  database: { ok: boolean; state: string; pingMs: number | null; replicaSet: string | null; transactions: boolean };
  email: { configured: boolean };
}

const RANGES: { key: RangeKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "year", label: "This year" },
  { key: "custom", label: "Custom" },
];

const WIDGETS = [
  { key: "registrations", label: "Registration trend" },
  { key: "adoption", label: "Product adoption" },
  { key: "mau", label: "Monthly active users" },
  { key: "plans", label: "Plan distribution" },
  { key: "geo", label: "Customers by country and state" },
  { key: "recent", label: "Recent registrations" },
  { key: "renewals", label: "Upcoming renewals" },
  { key: "pending", label: "Pending verifications" },
  { key: "activity", label: "Recent administrator activity" },
  { key: "health", label: "System health and security" },
] as const;
type WidgetKey = (typeof WIDGETS)[number]["key"];

function useWidgets() {
  const [hidden, setHidden] = useState<WidgetKey[]>([]);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHidden(JSON.parse(localStorage.getItem("pa.dashboard.hidden") ?? "[]"));
    } catch {
      setHidden([]);
    }
  }, []);
  function toggle(k: WidgetKey) {
    setHidden((h) => {
      const next = h.includes(k) ? h.filter((x) => x !== k) : [...h, k];
      localStorage.setItem("pa.dashboard.hidden", JSON.stringify(next));
      return next;
    });
  }
  return { show: (k: WidgetKey) => !hidden.includes(k), hidden, toggle };
}

export default function DashboardPage() {
  const { can } = useMe();
  const [range, setRange] = useState<RangeKey>("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [customize, setCustomize] = useState(false);
  const widgets = useWidgets();
  const customReady = range !== "custom" || (from && to && from <= to);

  const { data, error, loading, reload } = useLoad<Dash | null>(
    () => (customReady ? saFetch<Dash>(`/api/superadmin/dashboard${qs({ range, from: range === "custom" ? from : null, to: range === "custom" ? to : null })}`) : Promise.resolve(null)),
    [range, from, to]
  );
  const health = useLoad<Health>(() => saFetch<Health>("/api/superadmin/health"), []);

  if (!can("overview.view")) {
    return (
      <>
        <PageHead title="Overview" />
        <Card>
          <Empty title="The dashboard isn't part of your role">Use the menu to open the areas you can work in.</Empty>
        </Card>
      </>
    );
  }

  const k = data?.kpis;
  const delta = k ? k.newInRange - k.newPrevRange : 0;

  return (
    <>
      <PageHead
        title="Overview"
        description="Organizations, products and activity across the platform."
        actions={
          <>
            <Segment label="Date range" options={RANGES} value={range} onChange={setRange} />
            {range === "custom" && (
              <span className="paRow">
                <input type="date" className="paInput" style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" max={to || undefined} />
                <span className="paMuted">to</span>
                <input type="date" className="paInput" style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" min={from || undefined} />
              </span>
            )}
            <button type="button" className="paBtn" onClick={() => setCustomize(true)}>
              <IconSettings /> Customize
            </button>
            <button type="button" className="paIconBtn" onClick={() => { reload(); health.reload(); }} aria-label="Refresh">
              <IconRefresh />
            </button>
          </>
        }
      />

      {error && (
        <Card>
          <ErrorState message={error} onRetry={reload} />
        </Card>
      )}
      {range === "custom" && !customReady && (
        <Card>
          <Empty title="Choose a date range">Pick a start and an end date to see that period.</Empty>
        </Card>
      )}

      {customReady && !error && (
        <div className="paStack">
          <div className="paKpis" aria-busy={loading}>
            <Kpi label="Organizations" value={k?.total} href="/superadmin/companies" />
            <Kpi label="Active" value={k?.active} href="/superadmin/companies?status=ACTIVE" />
            <Kpi label="On trial" value={k?.trial} href="/superadmin/companies?lifecycle=trial" />
            <Kpi label="Suspended" value={k?.suspended} href="/superadmin/companies?status=SUSPENDED" />
            <Kpi label="Pending verification" value={k?.pending} href="/superadmin/companies?status=PENDING_VERIFICATION" />
            <Kpi
              label="New in period"
              value={k?.newInRange}
              note={k ? <><span className={`paDelta ${delta > 0 ? "paDeltaUp" : delta < 0 ? "paDeltaDown" : ""}`}>{delta > 0 ? `+${delta}` : delta}</span> vs previous period</> : undefined}
            />
            <Kpi label="ERP customers" value={k?.erp} note={k ? `${fmtNum(k.erpOnly)} ERP only` : undefined} href="/superadmin/companies?product=ANY_ERP" />
            <Kpi label="HRMS customers" value={k?.hrms} note={k ? `${fmtNum(k.hrmsOnly)} HRMS only` : undefined} href="/superadmin/companies?product=ANY_HRMS" />
            <Kpi label="Using both" value={k?.both} href="/superadmin/companies?product=BOTH" />
            <Kpi label="Registered users" value={k?.users} />
            <Kpi label="Active employees (HRMS)" value={k?.employees} />
            <Kpi label="Expiring in 30 days" value={k?.expiring} href="/superadmin/companies?lifecycle=expiring" />
            <Kpi label="Expired" value={k?.expired} href="/superadmin/companies?lifecycle=expired" />
          </div>

          {data && (
            <>
              <div className="paGrid paGridMain">
                {widgets.show("registrations") && (
                  <ChartCard
                    title="Registrations"
                    description={`New organizations per ${data.registrationsMonthly ? "month" : "day"}, by product. A workspace with both counts in each.`}
                    option={columnsOption(data.registrations.map((r) => r.label), [
                      { name: "ERP", data: data.registrations.map((r) => r.erp) },
                      { name: "HRMS", data: data.registrations.map((r) => r.hrms) },
                    ])}
                    table={{ columns: [data.registrationsMonthly ? "Month" : "Day", "Total", "ERP", "HRMS"], rows: data.registrations.map((r) => [r.label, r.total, r.erp, r.hrms]) }}
                    empty={data.registrations.every((r) => r.total === 0)}
                  />
                )}
                {widgets.show("adoption") && (
                  <ChartCard
                    title="Product adoption"
                    description="All organizations, by the products they have."
                    option={barsOption(["ERP only", "HRMS only", "ERP + HRMS"], [k!.erpOnly, k!.hrmsOnly, k!.both])}
                    table={{ columns: ["Products", "Organizations"], rows: [["ERP only", k!.erpOnly], ["HRMS only", k!.hrmsOnly], ["ERP + HRMS", k!.both]] }}
                    empty={k!.total === 0}
                    height={200}
                  />
                )}
              </div>

              <div className="paGrid paGridMain">
                {widgets.show("mau") && (
                  <ChartCard
                    title="Monthly active users"
                    description="People who signed in to a workspace (web or app) each month, last 12 months."
                    option={lineOption(data.activeUsers.map((m) => m.label), "Active users", data.activeUsers.map((m) => m.users))}
                    table={{ columns: ["Month", "Active users", "Active organizations"], rows: data.activeUsers.map((m) => [m.label, m.users, m.organizations]) }}
                    empty={data.activeUsers.every((m) => m.users === 0)}
                  />
                )}
                {widgets.show("plans") && (
                  <ChartCard
                    title="Plans"
                    description="Organizations on each plan."
                    option={barsOption(data.plans.map((p) => p.plan), data.plans.map((p) => p.count))}
                    table={{ columns: ["Plan", "Organizations"], rows: data.plans.map((p) => [p.plan, p.count]) }}
                    empty={data.plans.length === 0}
                    height={200}
                  />
                )}
              </div>

              {widgets.show("geo") && (
                <div className="paGrid paGrid2">
                  <ChartCard
                    title="Customers by country"
                    description="Top 10 countries."
                    option={barsOption(data.countries.map((c) => c.name), data.countries.map((c) => c.count))}
                    table={{ columns: ["Country", "Organizations"], rows: data.countries.map((c) => [c.name, c.count]) }}
                    empty={data.countries.length === 0}
                    height={220}
                  />
                  <ChartCard
                    title="Customers by state"
                    description="Top 10 states or regions, where set."
                    option={barsOption(data.states.map((c) => c.name), data.states.map((c) => c.count))}
                    table={{ columns: ["State", "Organizations"], rows: data.states.map((c) => [c.name, c.count]) }}
                    empty={data.states.length === 0}
                    height={220}
                  />
                </div>
              )}

              <div className="paGrid paGrid3">
                {widgets.show("recent") && <OrgList title="Recent registrations" rows={data.recentRegistrations} meta={(o) => fmtRelative(o.createdAt)} empty="No organizations yet." more="/superadmin/companies" />}
                {widgets.show("renewals") && (
                  <OrgList
                    title="Upcoming renewals"
                    rows={data.upcomingRenewals}
                    meta={(o) => (
                      <Badge kind={o.daysLeft !== null && o.daysLeft <= 7 ? "bad" : "warn"} plain>
                        {o.daysLeft === 0 ? "Today" : `${o.daysLeft} day${o.daysLeft === 1 ? "" : "s"}`}
                      </Badge>
                    )}
                    empty="Nothing ends in the next 30 days."
                    more="/superadmin/companies?lifecycle=expiring&sort=renewal"
                  />
                )}
                {widgets.show("pending") && <OrgList title="Pending verifications" rows={data.pendingVerifications} meta={(o) => fmtDate(o.createdAt)} empty="No sign-ups waiting." more="/superadmin/companies?status=PENDING_VERIFICATION" />}
              </div>

              <div className="paGrid paGridMain">
                {widgets.show("activity") && (
                  <Card
                    title="Recent administrator activity"
                    flush
                    actions={can("audit.view") ? <Link href="/superadmin/audit-logs" className="paBtn paBtnSm">Open log</Link> : undefined}
                  >
                    {data.recentActivity.length === 0 ? (
                      <Empty title="No administrator actions yet" />
                    ) : (
                      <ul className="paList">
                        {data.recentActivity.map((a) => (
                          <li key={a.id} className="paListItem">
                            {a.success ? <IconCheck style={{ width: 16, height: 16, color: "var(--pa-ok)" }} /> : <IconAlertCircle style={{ width: 16, height: 16, color: "var(--pa-bad)" }} />}
                            <div className="paListGrow">
                              <div className="paTruncate">
                                <strong style={{ fontWeight: 500 }}>{actionLabel(a.action)}</strong>
                                {a.targetLabel && (
                                  <>
                                    {" · "}
                                    {a.businessId ? <Link href={`/superadmin/companies/${a.businessId}`}>{a.targetLabel}</Link> : a.targetLabel}
                                  </>
                                )}
                              </div>
                              <div className="paCellSub">{a.actorEmail}</div>
                            </div>
                            <span className="paCellSub" title={new Date(a.createdAt).toLocaleString()}>
                              {fmtRelative(a.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                )}
                {widgets.show("health") && (
                  <Card title="System health" description={health.data ? `Checked ${fmtRelative(health.data.checkedAt)}` : undefined}>
                    {health.loading && !health.data ? (
                      <Skeleton h={80} />
                    ) : health.error ? (
                      <ErrorState message={health.error} onRetry={health.reload} />
                    ) : health.data ? (
                      <dl className="paDl">
                        <dt>API</dt>
                        <dd>
                          <Badge kind="ok">Responding</Badge> <span className="paCellSub">up {Math.floor(health.data.api.uptimeSeconds / 3600)} h · {fmtBytes(health.data.api.rssBytes)} memory</span>
                        </dd>
                        <dt>
                          <IconDatabase style={{ width: 14, height: 14, verticalAlign: -2 }} /> Database
                        </dt>
                        <dd>
                          <Badge kind={health.data.database.ok ? "ok" : "bad"}>{health.data.database.ok ? "Connected" : health.data.database.state}</Badge>{" "}
                          {health.data.database.pingMs !== null && <span className="paCellSub num">{health.data.database.pingMs} ms</span>}
                          {!health.data.database.transactions && health.data.database.ok && <div className="paError">Not a replica set: transactions are unavailable.</div>}
                        </dd>
                        <dt>Email delivery</dt>
                        <dd>{health.data.email.configured ? <Badge kind="ok">Configured</Badge> : <Badge kind="warn">Not configured</Badge>}</dd>
                        <dt>
                          <IconShield style={{ width: 14, height: 14, verticalAlign: -2 }} /> Console sign-ins
                        </dt>
                        <dd>
                          <span className="num">{data.security.adminFailed24h}</span> failed (24 h) · <span className="num">{data.security.adminSuspicious7d}</span> from new addresses (7 days)
                          {can("security.view") && (
                            <div>
                              <Link href="/superadmin/security">Review</Link>
                            </div>
                          )}
                        </dd>
                      </dl>
                    ) : null}
                  </Card>
                )}
              </div>
            </>
          )}
          {loading && !data && (
            <div className="paGrid paGridMain">
              <Skeleton h={320} />
              <Skeleton h={320} />
            </div>
          )}
        </div>
      )}

      {customize && (
        <Dialog title="Customize the dashboard" description="Choose the panels to show. Saved in this browser." onClose={() => setCustomize(false)} footer={<button type="button" className="paBtn paBtnPrimary" onClick={() => setCustomize(false)}>Done</button>}>
          <div className="paStack" style={{ gap: 10 }}>
            {WIDGETS.map((w) => (
              <label key={w.key} className="paCheck">
                <input type="checkbox" checked={widgets.show(w.key)} onChange={() => widgets.toggle(w.key)} />
                <span>{w.label}</span>
              </label>
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

function Kpi({ label, value, note, href }: { label: string; value: number | undefined; note?: React.ReactNode; href?: string }) {
  const body = (
    <>
      <div className="paKpiLabel">{label}</div>
      <div className="paKpiValue">{value === undefined ? <Skeleton w={60} h={24} style={{ marginTop: 4 }} /> : fmtNum(value)}</div>
      {note && <div className="paKpiNote">{note}</div>}
    </>
  );
  return href ? (
    <Link href={href} className="paKpi">
      {body}
    </Link>
  ) : (
    <div className="paKpi">{body}</div>
  );
}

function OrgList({ title, rows, meta, empty, more }: { title: string; rows: OrgRow[]; meta: (o: OrgRow) => React.ReactNode; empty: string; more: string }) {
  const list = useMemo(() => rows, [rows]);
  return (
    <Card title={title} flush actions={<Link href={more} className="paBtn paBtnSm">View all</Link>}>
      {list.length === 0 ? (
        <Empty title={empty} />
      ) : (
        <ul className="paList">
          {list.map((o) => (
            <li key={o.id}>
              <Link href={`/superadmin/companies/${o.id}`} className="paListItem">
                <OrgMark name={o.legalName} logoUrl={o.logoUrl} />
                <div className="paListGrow">
                  <div className="paTruncate" style={{ fontWeight: 500 }}>
                    {o.legalName}
                  </div>
                  <div className="paCellSub paRow" style={{ gap: 6 }}>
                    <ProductTags products={o.products} />
                    {o.status !== "ACTIVE" && <StatusBadge status={o.status} />}
                  </div>
                </div>
                <span className="paCellSub">{meta(o)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
