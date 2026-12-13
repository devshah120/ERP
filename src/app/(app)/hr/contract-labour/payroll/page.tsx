"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import StatusBadge from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, MonthPicker, apiErrorText } from "@/components/hr/HrKit";
import { formatMoney } from "@/lib/format/number";
import { IconPlus, IconRefresh } from "@/components/icons";

interface Row {
  contractorId: string;
  contractor: string;
  runId: string | null;
  runNumber: string;
  status: string;
  stale: number;
  /** Draft split by a salary structure that has since changed. */
  structureChanged: boolean;
  workers: number;
  payableDays: number;
  overtimeHours: string;
  incentiveDays: number;
  wages: string;
  overtimeAmount: string;
  incentiveAmount: string;
  gross: string;
  deductions: string;
  net: string;
}

interface IncentiveDue {
  matrixId: string;
  matrix: string;
  year: number;
  month: number;
  period: string;
  missing: number;
  missingAmount: string;
  changed: number;
  elsewhere: number;
}

interface MonthView {
  period: string;
  rows: Row[];
  totals: { workers: number; incentiveDays: number; overtimeHours: string; wages: string; overtimeAmount: string; incentiveAmount: string; gross: string; deductions: string; net: string };
  toGenerate: number;
  checks: { incentiveDue: IncentiveDue[]; noRate: { workerId: string; name: string; contractor: string; missing: string }[] };
  cancelled: { id: string; runNumber: string; contractor: string; reason: string }[];
}

const STATUS_OPTIONS = [
  { value: "NOT_GENERATED", label: "Not generated" },
  { value: "DRAFT", label: "Draft" },
  { value: "APPROVED", label: "Approved" },
  { value: "PAID", label: "Paid" },
];

/** Labour Payroll: the month's wages per contractor (days, overtime, incentive, deductions), to generate, approve and pay. */
export default function LabourPayrollPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const now = new Date();
  const [period, setPeriod] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [data, setData] = useState<MonthView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canProcess = hasPermission("hr-labour-payroll.process");
  const canIncentive = hasPermission("hr-labour-incentive.process");

  const load = useCallback(async () => {
    setError(null);
    setData(null);
    try {
      setData(await apiFetch<MonthView>(`/api/hr/contract-labour/payroll?year=${period.year}&month=${period.month}`));
    } catch (err) {
      setError(err);
    }
  }, [period]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useShortcutScope({ onRefresh: load });

  async function generate(contractorId?: string) {
    setBusy(true);
    try {
      const res = await apiFetch<{ created: unknown[]; recalculated: number; lostDeductions: string[] }>("/api/hr/contract-labour/payroll", { method: "POST", body: JSON.stringify({ ...period, contractorId }) });
      const done = [res.created.length > 0 && `${res.created.length} generated`, res.recalculated > 0 && `${res.recalculated} recalculated`].filter(Boolean).join(", ");
      toast.success(`Labour wages: ${done}`, "Open a contractor to check the workers, then approve.");
      if (res.lostDeductions.length > 0) toast.info("Deductions removed", `No wages this month any more: ${res.lostDeductions.join(", ")}`);
      load();
    } catch (err) {
      toast.error("Could not generate wages", apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function addIncentive(due: IncentiveDue) {
    setBusy(true);
    try {
      const body = { matrixId: due.matrixId, year: due.year, month: due.month, payYear: period.year, payMonth: period.month };
      const res = await apiFetch<{ added: number }>("/api/hr/contract-labour/incentive", { method: "POST", body: JSON.stringify(body) });
      if (!notifyHeld(toast, res)) toast.success(`Incentive updated: ${due.matrix}, ${due.period}`, "Generate or recalculate the wages to include it in drafts.");
      load();
    } catch (err) {
      toast.error("Could not add the incentive", apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  const tv = useTableView<Row>(
    "hr-labour-payroll",
    [
      { key: "contractor", label: "Contractor", value: (r) => `${r.contractor} ${r.runNumber}` },
      { key: "status", label: "Status", options: STATUS_OPTIONS },
      { key: "workers", label: "Workers", type: "number" },
      { key: "payableDays", label: "Days paid", type: "number" },
      { key: "wages", label: "Wages", type: "money" },
      { key: "overtimeHours", label: "OT hours", type: "number" },
      { key: "overtimeAmount", label: "OT amount", type: "money" },
      { key: "incentiveDays", label: "Incentive days", type: "number" },
      { key: "incentiveAmount", label: "Incentive", type: "money" },
      { key: "gross", label: "Gross", type: "money" },
      { key: "deductions", label: "Deductions", type: "money" },
      { key: "net", label: "Net to pay", type: "money" },
      ...(canProcess ? [{ key: "action", label: "Action", noFilter: true }] : []),
    ],
    data?.rows ?? []
  );
  const columns = canProcess ? 13 : 12;

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader
        title="Labour payroll"
        help="hr-labour-payroll"
        description="Contract workers' monthly wages by contractor: days worked, overtime and incentive, less deductions."
        actions={
          <>
            {hasPermission("hr-labour-overtime.view") && (
              <Link href="/hr/contract-labour/overtime" className="button buttonSecondary">
                Labour overtime calculation
              </Link>
            )}
            {hasPermission("hr-labour-incentive.view") && (
              <Link href="/hr/contract-labour/incentive" className="button buttonSecondary">
                Labour incentive
              </Link>
            )}
            {canProcess && (
              <button type="button" className="button buttonPrimary" onClick={() => generate()} disabled={busy || !data || data.toGenerate === 0}>
                {busy ? <span className="spinner" /> : <IconPlus />} Generate wages{data && data.toGenerate > 0 ? ` (${data.toGenerate})` : ""}
              </button>
            )}
          </>
        }
      />

      <div className="toolbar">
        <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={busy} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>

      {data && (
        <div className="hrKpis" style={{ marginBottom: "0.75rem" }}>
          <Kpi label="Wages" value={formatMoney(data.totals.wages)} sub={`${data.totals.workers} worker${data.totals.workers === 1 ? "" : "s"}`} />
          <Kpi label="Overtime" value={formatMoney(data.totals.overtimeAmount)} sub={`${data.totals.overtimeHours} hours`} />
          <Kpi label="Incentive" value={formatMoney(data.totals.incentiveAmount)} sub={`${data.totals.incentiveDays} extra day${data.totals.incentiveDays === 1 ? "" : "s"}`} />
          <Kpi label="Deductions" value={formatMoney(data.totals.deductions)} />
          <Kpi label="Net to pay" value={formatMoney(data.totals.net)} sub={data.period} />
        </div>
      )}

      {data?.checks.incentiveDue.map((due) => (
        <div key={`${due.matrixId}:${due.year}-${due.month}`} className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>
            <strong>
              Incentive not in these wages: {due.matrix}, {due.period}.
            </strong>{" "}
            {due.missing > 0 && `${due.missing} worker(s) earned ${formatMoney(due.missingAmount)} that has not been added. `}
            {due.changed > 0 && `${due.changed} worker(s) have a different incentive now than was added. `}
            {canIncentive && due.elsewhere === 0 ? (
              <button type="button" className="textLink" onClick={() => addIncentive(due)} disabled={busy}>
                Add to {data.period} wages
              </button>
            ) : (
              <Link href="/hr/contract-labour/incentive" className="textLink">
                Open Labour Incentive
              </Link>
            )}
          </span>
        </div>
      ))}
      {data && data.checks.noRate.length > 0 && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>
            Worked but have no rate, so they would be paid nothing for it:{" "}
            {data.checks.noRate.slice(0, 8).map((w, i) => (
              <span key={`${w.workerId}:${w.contractor}`}>
                {i > 0 && ", "}
                <Link href={`/hr-contract-workers/${w.workerId}`} className="textLink">
                  {w.name}
                </Link>{" "}
                ({w.missing})
              </span>
            ))}
            {data.checks.noRate.length > 8 ? ` and ${data.checks.noRate.length - 8} more` : ""}. Set it on the worker or the contractor.
          </span>
        </div>
      )}

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Contractor</th>
              <th>Status</th>
              <th className="numCell">Workers</th>
              <th className="numCell" title="Present + half days ÷ 2">Days paid</th>
              <th className="numCell">Wages</th>
              <th className="numCell">OT hours</th>
              <th className="numCell">OT amount</th>
              <th className="numCell">Incentive days</th>
              <th className="numCell">Incentive</th>
              <th className="numCell">Gross</th>
              <th className="numCell">Deductions</th>
              <th className="numCell">Net to pay</th>
              {canProcess && <th>Action</th>}
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={columns} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={columns}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load labour payroll."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={columns}>
                  <EmptyState title={`No labour wages in ${data.period}`} description="Mark the workers' days on Labour Attendance; wages and overtime are worked out from them." />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((r) => (
              <tr key={r.contractorId}>
                <td>
                  {r.runId ? (
                    <Link href={`/hr/contract-labour/payroll/${r.runId}`} className="cellLink">
                      {r.contractor}
                    </Link>
                  ) : (
                    r.contractor
                  )}
                  <div className="hrMuted">{r.runNumber || "Estimate from attendance"}</div>
                </td>
                <td>
                  {r.status === "NOT_GENERATED" ? <span className="cellMuted">Not generated</span> : <StatusBadge status={r.status} />}
                  {r.stale > 0 && (
                    <div className="hrMuted" style={{ color: "var(--warning)" }} title="Attendance, wage, overtime or incentive changed after this draft was calculated">
                      {r.stale} worker{r.stale === 1 ? "" : "s"} changed
                    </div>
                  )}
                  {r.structureChanged && (
                    <div className="hrMuted" style={{ color: "var(--warning)" }} title="The contractor's salary structure changed after this draft was calculated">
                      Salary structure changed
                    </div>
                  )}
                </td>
                <td className="numCell">{r.workers}</td>
                <td className="numCell">{r.payableDays}</td>
                <td className="numCell">{formatMoney(r.wages)}</td>
                <td className="numCell">{r.overtimeHours}</td>
                <td className="numCell">{formatMoney(r.overtimeAmount)}</td>
                <td className="numCell">{r.incentiveDays || "—"}</td>
                <td className="numCell">{formatMoney(r.incentiveAmount)}</td>
                <td className="numCell">{formatMoney(r.gross)}</td>
                <td className="numCell">{formatMoney(r.deductions)}</td>
                <td className="numCell">
                  <strong>{formatMoney(r.net)}</strong>
                </td>
                {canProcess && (
                  <td>
                    {(r.status === "NOT_GENERATED" || r.stale > 0 || r.structureChanged) && (
                      <button type="button" className="button buttonSecondary" onClick={() => generate(r.contractorId)} disabled={busy}>
                        {r.status === "NOT_GENERATED" ? "Generate" : "Recalculate"}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.cancelled.length > 0 && (
        <p className="hrMuted" style={{ marginTop: "0.75rem" }}>
          Cancelled:{" "}
          {data.cancelled.map((c, i) => (
            <span key={c.id} title={c.reason}>
              {i > 0 && ", "}
              <Link href={`/hr/contract-labour/payroll/${c.id}`} className="textLink">
                {c.runNumber}
              </Link>{" "}
              ({c.contractor})
            </span>
          ))}
        </p>
      )}
    </>
  );
}
