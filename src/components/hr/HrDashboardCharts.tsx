"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type * as echarts from "echarts";
import { apiFetch, ApiError } from "@/lib/api/client";
import EChart from "@/components/charts/EChart";
import Select from "@/components/ui/Select";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import { Kpi } from "@/components/hr/HrKit";
import { chartTokens, tooltipBase, tipRow, tipTitle, esc, type ChartTokens } from "@/components/pulse/chartTokens";
import { formatMoney, formatCompact } from "@/lib/format/number";
import type { HrDashboardCharts as ChartData } from "@/lib/hr/dashboardCharts";

/**
 * The HR dashboard's graphical view, opened from the dashboard's "Graphical
 * view" button. One row of filters (date range first, then department,
 * branch, employment type, gender) scopes every chart and figure below it.
 * Each chart can be switched to a table of the same numbers.
 */

/* ------------------------------------------------------------------ */
/* Date ranges                                                        */
/* ------------------------------------------------------------------ */

type Preset = "this-month" | "last-30" | "last-3m" | "last-6m" | "last-12m" | "this-fy" | "last-fy" | "custom";

const PRESETS: { id: Preset; label: string }[] = [
  { id: "this-month", label: "This month" },
  { id: "last-30", label: "Last 30 days" },
  { id: "last-3m", label: "Last 3 months" },
  { id: "last-6m", label: "Last 6 months" },
  { id: "last-12m", label: "Last 12 months" },
  { id: "this-fy", label: "This financial year" },
  { id: "last-fy", label: "Last financial year" },
  { id: "custom", label: "Custom range" },
];

const key = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, day: number) => new Date(Date.UTC(y, m, day));

/** The from / to days of a preset, counted from `today` (yyyy-mm-dd). */
function presetRange(preset: Exclude<Preset, "custom">, today: string): { from: string; to: string } {
  const t = new Date(`${today}T00:00:00Z`);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const fyStart = m >= 3 ? y : y - 1; // Indian financial year: April to March
  switch (preset) {
    case "this-month":
      return { from: key(utc(y, m, 1)), to: today };
    case "last-30":
      return { from: key(utc(y, m, t.getUTCDate() - 29)), to: today };
    case "last-3m":
      return { from: key(utc(y, m - 2, 1)), to: today };
    case "last-6m":
      return { from: key(utc(y, m - 5, 1)), to: today };
    case "last-12m":
      return { from: key(utc(y, m - 11, 1)), to: today };
    case "this-fy":
      return { from: key(utc(fyStart, 3, 1)), to: today };
    case "last-fy":
      return { from: key(utc(fyStart - 1, 3, 1)), to: key(utc(fyStart, 2, 31)) };
  }
}

const EMPLOYMENT_TYPES = [
  { id: "FULL_TIME", label: "Full time" },
  { id: "PART_TIME", label: "Part time" },
  { id: "CONTRACT", label: "Contract" },
  { id: "INTERN", label: "Intern" },
  { id: "CONSULTANT", label: "Consultant" },
];
const GENDERS = [
  { id: "MALE", label: "Male" },
  { id: "FEMALE", label: "Female" },
  { id: "OTHER", label: "Other" },
  { id: "NOT_SET", label: "Not set" },
];

interface Filters {
  preset: Preset;
  from: string;
  to: string;
  departmentId: string;
  branchId: string;
  employmentType: string;
  gender: string;
}

/* ------------------------------------------------------------------ */
/* Chart building blocks                                              */
/* ------------------------------------------------------------------ */

type Series = { name: string; values: number[]; money?: boolean };

const fmt = (v: number, money?: boolean) => (money ? formatMoney(v, 0) : v.toLocaleString("en-IN"));

function axes(t: ChartTokens, labels: string[], money: boolean) {
  return {
    grid: { top: 36, left: 8, right: 12, bottom: 4, containLabel: true },
    xAxis: {
      type: "category" as const,
      data: labels,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: t.axis } },
      axisLabel: { color: t.inkSecondary, fontSize: 11, hideOverlap: true },
    },
    yAxis: {
      type: "value" as const,
      minInterval: money ? undefined : 1,
      splitLine: { lineStyle: { color: t.grid } },
      axisLabel: { color: t.inkSecondary, fontSize: 11, formatter: (v: number) => (money ? formatCompact(v) : String(v)) },
    },
  };
}

function legend(t: ChartTokens, icon: "rect" | "line") {
  return { top: 0, left: 0, icon: icon === "line" ? "path://M0,5 L20,5 L20,7 L0,7 Z" : "roundRect", itemWidth: 12, itemHeight: 10, textStyle: { color: t.inkSecondary, fontSize: 12 } };
}

function axisTooltip(t: ChartTokens, series: Series[], labels: string[], colors: string[]) {
  return {
    ...tooltipBase(t),
    trigger: "axis" as const,
    axisPointer: { type: "shadow" as const, shadowStyle: { color: "rgba(100,116,139,.08)" } },
    formatter: (params: unknown) => {
      const ps = Array.isArray(params) ? (params as { dataIndex: number }[]) : [];
      const i = ps[0]?.dataIndex ?? 0;
      return tipTitle(esc(labels[i] ?? "")) + series.map((s, k) => tipRow(colors[k], esc(s.name), fmt(s.values[i] ?? 0, s.money))).join("");
    },
  };
}

/** Vertical bars over the buckets: stacked (parts of a whole) or side by side. */
function barsOption(t: ChartTokens, labels: string[], series: Series[], stacked: boolean): echarts.EChartsOption {
  const colors = series.map((_, i) => t.cat[i]);
  const money = series.some((s) => s.money);
  const last = series.length - 1;
  return {
    animationDuration: 300,
    color: colors,
    legend: series.length > 1 ? legend(t, "rect") : undefined,
    tooltip: axisTooltip(t, series, labels, colors),
    ...axes(t, labels, money),
    series: series.map((s, i) => ({
      name: s.name,
      type: "bar" as const,
      stack: stacked ? "total" : undefined,
      data: s.values,
      barMaxWidth: stacked ? 28 : 18,
      barGap: "15%",
      // A 2px surface gap between neighbouring fills; rounded only at the data end.
      itemStyle: { borderColor: t.surface, borderWidth: 1, borderRadius: !stacked || i === last ? [4, 4, 0, 0] : 0 },
      emphasis: { focus: "series" as const },
    })),
  };
}

function lineOption(t: ChartTokens, labels: string[], s: Series): echarts.EChartsOption {
  const colors = [t.cat[0]];
  return {
    animationDuration: 300,
    color: colors,
    tooltip: { ...axisTooltip(t, [s], labels, colors), axisPointer: { type: "line" as const, lineStyle: { color: t.axis } } },
    ...axes(t, labels, false),
    grid: { top: 16, left: 8, right: 16, bottom: 4, containLabel: true },
    series: [
      {
        name: s.name,
        type: "line" as const,
        data: s.values,
        lineStyle: { width: 2 },
        symbol: "circle",
        symbolSize: 8,
        showSymbol: labels.length <= 24,
        itemStyle: { borderColor: t.surface, borderWidth: 2 },
        areaStyle: { opacity: 0.08 },
      },
    ],
  };
}

/** Horizontal bars for categories (departments, leave types…), largest first. */
function hbarsOption(t: ChartTokens, names: string[], series: Series[]): echarts.EChartsOption {
  const colors = series.map((_, i) => t.cat[i]);
  const stacked = series.length > 1;
  const last = series.length - 1;
  const rev = [...names].reverse(); // ECharts draws the first category at the bottom
  const revSeries = series.map((s) => ({ ...s, values: [...s.values].reverse() }));
  return {
    animationDuration: 300,
    color: colors,
    legend: stacked ? legend(t, "rect") : undefined,
    tooltip: {
      ...tooltipBase(t),
      trigger: "axis" as const,
      axisPointer: { type: "shadow" as const, shadowStyle: { color: "rgba(100,116,139,.08)" } },
      formatter: (params: unknown) => {
        const ps = Array.isArray(params) ? (params as { dataIndex: number }[]) : [];
        const i = ps[0]?.dataIndex ?? 0;
        return tipTitle(esc(rev[i] ?? "")) + revSeries.map((s, k) => tipRow(colors[k], esc(s.name), fmt(s.values[i] ?? 0))).join("");
      },
    },
    grid: { top: stacked ? 32 : 4, left: 8, right: 40, bottom: 4, containLabel: true },
    xAxis: { type: "value" as const, minInterval: 1, splitLine: { lineStyle: { color: t.grid } }, axisLabel: { color: t.inkSecondary, fontSize: 11 } },
    yAxis: {
      type: "category" as const,
      data: rev,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: t.axis } },
      axisLabel: { color: t.ink, fontSize: 12, width: 130, overflow: "truncate" as const },
    },
    series: revSeries.map((s, i) => ({
      name: s.name,
      type: "bar" as const,
      stack: stacked ? "total" : undefined,
      data: s.values,
      barMaxWidth: 16,
      itemStyle: { borderColor: t.surface, borderWidth: 1, borderRadius: !stacked || i === last ? [0, 4, 4, 0] : 0 },
      // The total at the end of each bar, in text ink (colour alone never carries the value).
      label:
        i === last
          ? {
              show: true,
              position: "right" as const,
              color: t.inkSecondary,
              fontSize: 11,
              formatter: (p: { dataIndex: number }) => String(revSeries.reduce((sum, x) => sum + (x.values[p.dataIndex] ?? 0), 0)),
            }
          : undefined,
    })),
  };
}

/** The same numbers as a table: rows are labels, columns are series. */
function DataTable({ labels, series, labelHeading }: { labels: string[]; series: Series[]; labelHeading: string }) {
  return (
    <div className="tableWrap" style={{ maxHeight: 280, overflow: "auto" }}>
      <table className="table">
        <thead>
          <tr>
            <th>{labelHeading}</th>
            {series.map((s) => (
              <th key={s.name} className="numCell">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((l, i) => (
            <tr key={`${l}-${i}`}>
              <td>{l}</td>
              {series.map((s) => (
                <td key={s.name} className="numCell tabular">
                  {fmt(s.values[i] ?? 0, s.money)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ChartCard({
  title,
  subtitle,
  table,
  wide,
  empty,
  children,
}: {
  title: string;
  subtitle?: string;
  table: ReactNode;
  wide?: boolean;
  empty?: string | null;
  children: ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className={`card hrChartCard${wide ? " hrChartWide" : ""}`}>
      <div className="cardHeader">
        <div>
          <h2 className="cardTitle" style={{ margin: 0 }}>
            {title}
          </h2>
          {subtitle && <div className="hrMuted" style={{ fontSize: "0.75rem", marginTop: 2 }}>{subtitle}</div>}
        </div>
        {!empty && (
          <div className="segmented" role="group" aria-label={`${title}: show as`}>
            <button type="button" data-selected={view === "chart"} onClick={() => setView("chart")}>
              Chart
            </button>
            <button type="button" data-selected={view === "table"} onClick={() => setView("table")}>
              Table
            </button>
          </div>
        )}
      </div>
      <div className="cardBody">{empty ? <div className="hrChartEmpty">{empty}</div> : view === "chart" ? children : table}</div>
    </section>
  );
}

const CHART_H = 280;

/* ------------------------------------------------------------------ */
/* The view                                                           */
/* ------------------------------------------------------------------ */

export default function HrDashboardCharts({ today }: { today: string }) {
  const [filters, setFilters] = useState<Filters>(() => ({ preset: "last-6m", ...presetRange("last-6m", today), departmentId: "", branchId: "", employmentType: "", gender: "" }));
  const [data, setData] = useState<ChartData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const query = useMemo(() => {
    const p = new URLSearchParams({ from: filters.from, to: filters.to });
    for (const k of ["departmentId", "branchId", "employmentType", "gender"] as const) if (filters[k]) p.set(k, filters[k]);
    return p.toString();
  }, [filters]);

  const load = useCallback(async () => {
    if (!filters.from || !filters.to || filters.from > filters.to) return;
    setLoading(true);
    setError(null);
    try {
      setData(await apiFetch<ChartData>(`/api/hr/dashboard/charts?${query}`));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [query, filters.from, filters.to]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const choosePreset = (preset: Preset) => (preset === "custom" ? set({ preset }) : set({ preset, ...presetRange(preset, today) }));
  const filtered = Boolean(filters.departmentId || filters.branchId || filters.employmentType || filters.gender);
  const badRange = filters.from > filters.to;

  const t = chartTokens();
  const labels = data?.buckets.map((b) => b.label) ?? [];
  const byWhat = data?.grain === "day" ? "Day" : "Month";

  const attendanceSeries: Series[] = data
    ? [
        { name: "Present", values: data.attendance.present },
        { name: "Half day", values: data.attendance.halfDay },
        { name: "On leave", values: data.attendance.leave },
        { name: "Absent", values: data.attendance.absent },
      ]
    : [];
  const moveSeries: Series[] = data
    ? [
        { name: "Joined", values: data.joiners },
        { name: "Left", values: data.exits },
      ]
    : [];
  const payLabels = data?.payroll.map((p) => p.label) ?? [];
  const paySeries: Series[] = data
    ? [
        { name: "Gross", values: data.payroll.map((p) => Number(p.gross)), money: true },
        { name: "Net", values: data.payroll.map((p) => Number(p.net)), money: true },
      ]
    : [];
  const claimSeries: Series[] = data
    ? [
        { name: "Approved", values: data.claims.approved.map(Number), money: true },
        { name: "Pending", values: data.claims.pending.map(Number), money: true },
        { name: "Rejected", values: data.claims.rejected.map(Number), money: true },
      ]
    : [];
  const leaveNames = data?.leaveByType.map((l) => l.name) ?? [];
  const leaveSeries: Series[] = data
    ? [
        { name: "Approved", values: data.leaveByType.map((l) => l.approved) },
        { name: "Pending", values: data.leaveByType.map((l) => l.pending) },
      ]
    : [];
  const groups = (list: { name: string; count: number }[] | undefined, name: string): [string[], Series[]] => [list?.map((g) => g.name) ?? [], [{ name, values: list?.map((g) => g.count) ?? [] }]];
  const [deptNames, deptSeries] = groups(data?.departments, "Employees");
  const [genderNames, genderSeries] = groups(data?.gender, "Employees");
  const [typeNames, typeSeries] = groups(data?.employmentTypes, "Employees");

  const allZero = (series: Series[]) => series.every((s) => s.values.every((v) => !v));
  const endLabel = data ? new Date(`${data.range.to}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "";

  return (
    <div className="hrCharts">
      {/* One row of filters, date range first; they scope everything below. */}
      <div className="hrChartFilters">
        <div className="field">
          <label htmlFor="hc-range">Date range</label>
          <Select id="hc-range" className="select" value={filters.preset} onChange={(e) => choosePreset(e.target.value as Preset)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="field">
          <label htmlFor="hc-from">From</label>
          <input id="hc-from" type="date" className="input" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ preset: "custom", from: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="hc-to">To</label>
          <input id="hc-to" type="date" className="input" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ preset: "custom", to: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="hc-dept">Department</label>
          <Select id="hc-dept" className="select" value={filters.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
            <option value="">All departments</option>
            {data?.options.departments.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </div>
        {(data?.options.branches.length ?? 0) > 0 && (
          <div className="field">
            <label htmlFor="hc-branch">Branch</label>
            <Select id="hc-branch" className="select" value={filters.branchId} onChange={(e) => set({ branchId: e.target.value })}>
              <option value="">All branches</option>
              {data?.options.branches.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="field">
          <label htmlFor="hc-type">Employment type</label>
          <Select id="hc-type" className="select" value={filters.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>
            <option value="">All types</option>
            {EMPLOYMENT_TYPES.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="field">
          <label htmlFor="hc-gender">Gender</label>
          <Select id="hc-gender" className="select" value={filters.gender} onChange={(e) => set({ gender: e.target.value })}>
            <option value="">All</option>
            {GENDERS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        {filtered && (
          <button type="button" className="button buttonGhost buttonSm hrChartReset" onClick={() => set({ departmentId: "", branchId: "", employmentType: "", gender: "" })}>
            Clear filters
          </button>
        )}
      </div>
      {badRange && <div className="banner bannerError" style={{ marginBottom: "1rem" }}>The From date is after the To date.</div>}

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the charts."} onRetry={load} />}
      {!data && !error && (
        <div className="hrGrid">
          <SkeletonBlock lines={6} />
          <SkeletonBlock lines={6} />
        </div>
      )}

      {data && (
        // While new figures load, the old ones stay in place, dimmed.
        <div style={{ opacity: loading ? 0.55 : 1, transition: "opacity .15s" }} aria-busy={loading}>
          <div className="hrKpis hrChartKpis">
            <Kpi label="Employees" value={data.kpis.headcount} sub={`On the rolls on ${endLabel}`} />
            <Kpi label="Joined · Left" value={`${data.kpis.joiners} · ${data.kpis.exits}`} sub="In this range" />
            <Kpi label="Attendance" value={data.kpis.attendanceRate === null ? "—" : `${data.kpis.attendanceRate}%`} sub={`Of ${data.kpis.markedDays.toLocaleString("en-IN")} marked days`} />
            <Kpi label="Leave taken" value={`${data.kpis.approvedLeaveDays.toLocaleString("en-IN")} days`} sub="Approved" />
            <Kpi label="Payroll cost" value={formatMoney(data.kpis.payrollGross, 0)} sub="Gross, months in range" />
            <Kpi label="Claims approved" value={formatMoney(data.kpis.claimsApproved, 0)} sub="Claim date in range" />
          </div>

          <div className="hrChartGrid">
            <ChartCard
              wide
              title="Attendance"
              subtitle={`Marked days by status, by ${byWhat.toLowerCase()} · unmarked days are not counted`}
              empty={allZero(attendanceSeries) ? "No attendance marked in this range." : null}
              table={<DataTable labels={labels} series={attendanceSeries} labelHeading={byWhat} />}
            >
              <EChart option={barsOption(t, labels, attendanceSeries, true)} height={CHART_H} />
            </ChartCard>

            <ChartCard
              title="Headcount"
              subtitle={`On the rolls at the end of each ${byWhat.toLowerCase()}`}
              empty={allZero([{ name: "", values: data.headcount }]) ? "No employees in this range." : null}
              table={<DataTable labels={labels} series={[{ name: "Employees", values: data.headcount }]} labelHeading={byWhat} />}
            >
              <EChart option={lineOption(t, labels, { name: "Employees", values: data.headcount })} height={CHART_H} />
            </ChartCard>

            <ChartCard
              title="Joiners and leavers"
              subtitle={`By ${byWhat.toLowerCase()}`}
              empty={allZero(moveSeries) ? "Nobody joined or left in this range." : null}
              table={<DataTable labels={labels} series={moveSeries} labelHeading={byWhat} />}
            >
              <EChart option={barsOption(t, labels, moveSeries, false)} height={CHART_H} />
            </ChartCard>

            <ChartCard
              title="Payroll cost"
              subtitle="Gross and net pay by month, from payslips (drafts included)"
              empty={allZero(paySeries) ? "No payslips for these months." : null}
              table={<DataTable labels={payLabels} series={paySeries} labelHeading="Month" />}
            >
              <EChart option={barsOption(t, payLabels, paySeries, false)} height={CHART_H} />
            </ChartCard>

            <ChartCard
              title="Claims"
              subtitle={`Amount by claim date, by ${byWhat.toLowerCase()}`}
              empty={allZero(claimSeries) ? "No claims in this range." : null}
              table={<DataTable labels={labels} series={claimSeries} labelHeading={byWhat} />}
            >
              <EChart option={barsOption(t, labels, claimSeries, true)} height={CHART_H} />
            </ChartCard>

            <ChartCard
              title="Leave by type"
              subtitle="Days inside this range"
              empty={allZero(leaveSeries) ? "No leave in this range." : null}
              table={<DataTable labels={leaveNames} series={leaveSeries} labelHeading="Leave type" />}
            >
              <EChart option={hbarsOption(t, leaveNames, leaveSeries)} height={Math.max(160, 48 + leaveNames.length * 34)} />
            </ChartCard>

            <ChartCard
              title="Employees by department"
              subtitle={`On ${endLabel}`}
              empty={allZero(deptSeries) ? "No employees on this day." : null}
              table={<DataTable labels={deptNames} series={deptSeries} labelHeading="Department" />}
            >
              <EChart option={hbarsOption(t, deptNames, deptSeries)} height={Math.max(160, 24 + deptNames.length * 32)} />
            </ChartCard>

            <ChartCard
              title="Employees by gender"
              subtitle={`On ${endLabel}`}
              empty={allZero(genderSeries) ? "No employees on this day." : null}
              table={<DataTable labels={genderNames} series={genderSeries} labelHeading="Gender" />}
            >
              <EChart option={hbarsOption(t, genderNames, genderSeries)} height={Math.max(140, 24 + genderNames.length * 34)} />
            </ChartCard>

            <ChartCard
              title="Employees by type"
              subtitle={`On ${endLabel}`}
              empty={allZero(typeSeries) ? "No employees on this day." : null}
              table={<DataTable labels={typeNames} series={typeSeries} labelHeading="Employment type" />}
            >
              <EChart option={hbarsOption(t, typeNames, typeSeries)} height={Math.max(140, 24 + typeNames.length * 34)} />
            </ChartCard>
          </div>
        </div>
      )}
    </div>
  );
}
