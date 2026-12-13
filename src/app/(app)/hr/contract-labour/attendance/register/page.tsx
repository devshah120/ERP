"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { AttCode, AttLegend, MonthPicker, MONTH_NAMES, WEEKDAY_SHORT, downloadHref } from "@/components/hr/HrKit";
import { IconDownload, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Register {
  year: number;
  month: number;
  contractors: { id: string; code: string; name: string }[];
  days: { date: string; day: number; weekday: number; holiday: string | null }[];
  rows: {
    workerId: string;
    workerCode: string;
    name: string;
    contractors: string;
    codes: string[];
    summary: { present: number; halfDays: number; absent: number; unmarked: number; paidOffDays?: number; payableDays: number };
    overtimeHours: string;
  }[];
}

const LEGEND: [string, string][] = [
  ["P", "Present"],
  ["A", "Absent"],
  ["HD", "Half day"],
  ["H", "Holiday"],
  ["WO", "Weekly off"],
  ["-", "Not marked (not paid)"],
];
const OTHER_CONTRACTOR: [string, string] = ["OC", "Worked for another contractor (not counted here)"];

/** Labour attendance register: the contract workers' muster roll for a month. */
export default function LabourRegisterPage() {
  const { hasPermission } = useAuth();
  const now = new Date();
  const [period, setPeriod] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [contractorId, setContractorId] = useState("");
  const [query, setQuery] = useState("");
  const [contractors, setContractors] = useState<Register["contractors"]>([]);
  const [data, setData] = useState<Register | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setError(null);
    setData(null);
    try {
      const p = new URLSearchParams({ year: String(period.year), month: String(period.month) });
      if (contractorId) p.set("contractorId", contractorId);
      const reg = await apiFetch<Register>(`/api/hr/contract-labour/attendance/register?${p.toString()}`);
      setData(reg);
      // Kept apart from `data` so the picker keeps its choices while the next month loads.
      setContractors(reg.contractors);
    } catch (err) {
      setError(err);
    }
  }, [period, contractorId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => !q || r.name.toLowerCase().includes(q) || r.workerCode.toLowerCase().includes(q) || r.contractors.toLowerCase().includes(q));
  }, [data, query]);

  const tv = useTableView<Register["rows"][number]>(
    "hr-labour-register",
    [
      { key: "worker", label: "Worker", value: (r) => `${r.name} ${r.workerCode} ${r.contractors}` },
      ...(data?.days ?? []).map(() => ({ key: "days", label: "Days", noFilter: true })),
      { key: "present", label: "Present", type: "number", value: (r) => r.summary.present },
      { key: "halfDays", label: "Half days", type: "number", value: (r) => r.summary.halfDays },
      { key: "absent", label: "Absent", type: "number", value: (r) => r.summary.absent },
      { key: "unmarked", label: "Not marked", type: "number", value: (r) => r.summary.unmarked },
      { key: "payableDays", label: "Payable", type: "number", value: (r) => r.summary.payableDays },
      { key: "overtimeHours", label: "OT hours", type: "number", value: (r) => r.overtimeHours },
    ],
    rows
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const params = { year: period.year, month: period.month, contractorId: contractorId || undefined };
  const canMark = hasPermission("hr-contract-attendance-monthly.view");

  return (
    <>
      <PageHeader
        title="Labour attendance register"
        description={`Contract workers' muster roll for ${MONTH_NAMES[period.month - 1]} ${period.year}. Payable days here are what Labour Overtime Calculation pays wages on.`}
        actions={
          <>
            {canMark && (
              <Link href="/hr/contract-labour/attendance/monthly" className="button buttonSecondary">
                Mark attendance
              </Link>
            )}
            <a href={downloadHref("/api/hr/contract-labour/attendance/register", { ...params, columns: tv.columnsParam }, "xlsx")} className="button buttonSecondary">
              <IconDownload /> Excel
            </a>
          </>
        }
      />

      <div className="toolbar">
        <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        <Select className="select" style={{ width: "auto", maxWidth: "16rem" }} value={contractorId} onChange={(e) => setContractorId(e.target.value)} aria-label="Contractor">
          <option value="">All contractors</option>
          {contractors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code} · {c.name}
            </option>
          ))}
          {/* Chosen in another month, but with no workers in this one. */}
          {contractorId && !contractors.some((c) => c.id === contractorId) && <option value={contractorId}>Chosen contractor</option>}
        </Select>
        <SearchBox value={query} onChange={setQuery} placeholder="Filter by worker or contractor…" width="14rem" />
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>

      <AttLegend items={contractorId ? [...LEGEND, OTHER_CONTRACTOR] : LEGEND} />

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the register."} onRetry={load} />}
      {!data && !error && <SkeletonBlock height="20rem" />}
      {data && rows.length === 0 && (
        <EmptyState
          title={data.rows.length > 0 ? "Nobody matches" : "No contract workers on the rolls this month"}
          description={data.rows.length > 0 ? undefined : "Add workers under Contract Labour → Workers, or bulk upload them from Excel."}
        />
      )}
      {data && rows.length > 0 && (
        <div className="regWrap">
          <table className="regTable" {...tv.tableProps}>
            <thead>
              <tr>
                <th className="regName">Worker</th>
                {data.days.map((d) => (
                  <th key={d.date} className={d.weekday === 0 || d.holiday ? "regWeekend" : undefined} title={d.holiday ?? WEEKDAY_SHORT[d.weekday]}>
                    {d.day}
                    <div style={{ fontWeight: 400, fontSize: "0.625rem" }}>{WEEKDAY_SHORT[d.weekday].charAt(0)}</div>
                  </th>
                ))}
                <th className="regTotal" title="Full days present">P</th>
                <th className="regTotal" title="Half days">HD</th>
                <th className="regTotal" title="Absent">A</th>
                <th className="regTotal" title="Working days not marked (not paid)">–</th>
                <th className="regTotal" title="Present + half of each half day">Payable</th>
                <th className="regTotal" title="Overtime hours">OT hrs</th>
              </tr>
              <FilterRow view={tv} />
            </thead>
            <tbody>
              <NoMatches view={tv} />
              {tv.rows.map((r) => (
                <tr key={r.workerId}>
                  <td className="regName">
                    <Link
                      href={canMark ? `/hr/contract-labour/attendance/monthly?worker=${r.workerId}&year=${data.year}&month=${data.month}` : `/hr-contract-workers/${r.workerId}`}
                      className="cellLink"
                    >
                      {r.name}
                    </Link>
                    <div className="hrMuted">
                      {r.workerCode} · {r.contractors}
                    </div>
                  </td>
                  {r.codes.map((c, i) => (
                    <td key={i}>
                      <AttCode code={c} />
                    </td>
                  ))}
                  <td className="regTotal">{r.summary.present}</td>
                  <td className="regTotal">{r.summary.halfDays}</td>
                  <td className="regTotal">{r.summary.absent}</td>
                  <td className="regTotal" style={r.summary.unmarked ? { color: "var(--danger)" } : undefined}>
                    {r.summary.unmarked}
                  </td>
                  <td className="regTotal" title={r.summary.paidOffDays ? `Includes ${r.summary.paidOffDays} paid weekly off / holiday day(s) (contractor's terms)` : undefined}>
                    {r.summary.payableDays}
                  </td>
                  <td className="regTotal">{r.overtimeHours}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
