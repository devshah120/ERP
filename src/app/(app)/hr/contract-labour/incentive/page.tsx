"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, MonthPicker, apiErrorText, downloadHref, useMasterOptions } from "@/components/hr/HrKit";
import { formatMoney } from "@/lib/format/number";
import { IconDownload, IconPlus, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Row {
  workerId: string;
  workerCode: string;
  name: string;
  contractorId: string;
  contractor: string;
  presentDays: number;
  halfDays: number;
  weeklyOffs: number;
  holidays: number;
  daysCounted: number;
  percent: string;
  incentiveDays: number;
  dayWage: string;
  amount: string;
  posted: { amount: string; label: string } | null;
  /** The approved labour payroll that freezes this incentive. */
  lockedBy: string | null;
}

interface Result {
  matrix: { id: string; name: string; period: string; basis: string; slabs: { minValue: number; incentiveDays: number }[] };
  period: { label: string; days: number };
  payout: { year: number; month: number; label: string };
  rows: Row[];
  totals: { workers: number; payable: number; amount: string; posted: string; open: number; openAmount: string; openPosted: number; locked: number; noWage: number };
}

type Period = { year: number; month: number };

/** Labour Incentive: contract workers' days for the period, the slab reached, and the extra wages added to the chosen month's labour payroll. */
export default function LabourIncentivePage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const matrices = useMasterOptions("hr-labour-incentive-matrices", (r) => String(r.name));
  const contractors = useMasterOptions("hr-contractors", (r) => `${String(r.contractorCode ?? "")} · ${String(r.name ?? "")}`);
  const now = new Date();
  const [matrixId, setMatrixId] = useState("");
  const [period, setPeriod] = useState<Period>({ year: now.getFullYear(), month: now.getMonth() + 1 });
  /** Payroll month picked here; null = the matrix's own. */
  const [pay, setPay] = useState<Period | null>(null);
  const [contractorId, setContractorId] = useState("");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [onlyPayable, setOnlyPayable] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState<"add" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const canPost = hasPermission("hr-labour-incentive.process");
  const activeMatrix = matrixId || matrices?.[0]?.id || "";

  const params = useMemo(
    () => ({ matrixId: activeMatrix, year: period.year, month: period.month, payYear: pay?.year, payMonth: pay?.month, contractorId: contractorId || undefined }),
    [activeMatrix, period, pay, contractorId]
  );

  const load = useCallback(async () => {
    if (!params.matrixId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
      setResult(await apiFetch<Result>(`/api/hr/contract-labour/incentive?${qs.toString()}`));
    } catch (err) {
      setResult(null);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useShortcutScope({ onSearch: () => searchRef.current?.focus(), onRefresh: load });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (result?.rows ?? []).filter(
      (r) => (!onlyPayable || Number(r.amount) > 0 || r.posted) && (!q || r.name.toLowerCase().includes(q) || r.workerCode.toLowerCase().includes(q) || r.contractor.toLowerCase().includes(q))
    );
  }, [result, query, onlyPayable]);

  async function post() {
    if (!result) return;
    setBusy(true);
    setPostError(null);
    try {
      // Sends the payroll month that is on screen, even if the matrix is edited meanwhile.
      const body = { ...params, payYear: result.payout.year, payMonth: result.payout.month, remove: confirming === "remove" };
      const res = await apiFetch<{ added: number; removed: number; payout: string }>("/api/hr/contract-labour/incentive", { method: "POST", body: JSON.stringify(body) });
      if (!notifyHeld(toast, res)) {
        if (res.added > 0) toast.success(`Incentive added to ${res.payout} wages for ${res.added} worker${res.added === 1 ? "" : "s"}`, "It shows on Labour Payroll and Labour Overtime Calculation for that month.");
        else toast.success(`Incentive removed for ${res.removed} worker${res.removed === 1 ? "" : "s"}`);
      }
      setConfirming(null);
      load();
    } catch (err) {
      setPostError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  const tv = useTableView<Row>(
    "hr-labour-incentive",
    [
      { key: "worker", label: "Worker", value: (r) => `${r.name} ${r.workerCode}` },
      { key: "contractor", label: "Contractor" },
      { key: "presentDays", label: "Present", type: "number" },
      { key: "halfDays", label: "Half days", type: "number" },
      { key: "weeklyOffs", label: "Week offs", type: "number" },
      { key: "holidays", label: "Holidays", type: "number" },
      { key: "daysCounted", label: "Counted", type: "number" },
      { key: "incentiveDays", label: "Incentive days", type: "number" },
      { key: "dayWage", label: "Day wage", type: "money" },
      { key: "amount", label: "Incentive", type: "money" },
      { key: "posted", label: "In wages", type: "money", value: (r) => r.posted?.amount ?? "" },
    ],
    rows
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const yearly = result ? result.matrix.period !== "MONTH" : false;
  const thisYear = now.getFullYear();
  const unit = result?.matrix.basis === "PERCENT" ? "%" : " days";
  const stale = result && result.totals.posted !== "0.00" && result.rows.some((r) => !r.lockedBy && (r.posted ? r.posted.amount !== r.amount : Number(r.amount) > 0));

  return (
    <>
      <PageHeader
        title="Labour incentive"
        help="hr-labour-incentive-matrices"
        description="Extra days' wages for contract workers who work enough days, added to the labour wages of the month you choose."
        actions={
          <>
            <Link href="/hr-labour-incentive-matrices" className="button buttonSecondary">
              Incentive matrix
            </Link>
            {result && (
              <>
                <a className="button buttonSecondary" href={downloadHref("/api/hr/contract-labour/incentive", { ...params, columns: tv.columnsParam }, "xlsx")}>
                  <IconDownload /> Excel
                </a>
                <a className="button buttonSecondary" href={downloadHref("/api/hr/contract-labour/incentive", { ...params, columns: tv.columnsParam }, "csv")}>
                  <IconDownload /> CSV
                </a>
              </>
            )}
            {canPost && result && result.totals.openPosted > 0 && (
              <button type="button" className="button buttonSecondary" onClick={() => (setPostError(null), setConfirming("remove"))}>
                Remove from wages
              </button>
            )}
            {canPost && result && (
              <button type="button" className="button buttonPrimary" onClick={() => (setPostError(null), setConfirming("add"))} disabled={result.totals.open === 0}>
                <IconPlus /> Add to {result.payout.label} wages
              </button>
            )}
          </>
        }
      />

      {matrices && matrices.length === 0 && (
        <div className="banner bannerInfo" style={{ marginBottom: "1rem" }}>
          <span>
            No labour incentive matrix yet. <Link href="/hr-labour-incentive-matrices/new" className="textLink">Create one</Link>, such as “30 days worked → 1 day&apos;s wage”.
          </span>
        </div>
      )}

      <div className="toolbar">
        <Select className="select" style={{ width: "auto", minWidth: "12rem" }} value={activeMatrix} onChange={(e) => (setMatrixId(e.target.value), setPay(null))} aria-label="Incentive matrix">
          {(matrices ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
        <span className="hrMuted">Days worked in</span>
        {yearly ? (
          <Select className="select" style={{ width: "auto" }} value={period.year} onChange={(e) => (setPeriod({ ...period, year: Number(e.target.value) }), setPay(null))} aria-label="Year">
            {Array.from({ length: 6 }, (_, i) => thisYear - 4 + i).map((y) => (
              <option key={y} value={y}>
                {result?.matrix.period === "FINANCIAL_YEAR" ? `${y}-${String((y + 1) % 100).padStart(2, "0")} (Apr–Mar)` : y}
              </option>
            ))}
          </Select>
        ) : (
          <MonthPicker year={period.year} month={period.month} onChange={(v) => (setPeriod(v), setPay(null))} />
        )}
        <span className="hrMuted">Pay with</span>
        <MonthPicker year={pay?.year ?? result?.payout.year ?? period.year} month={pay?.month ?? result?.payout.month ?? period.month} onChange={setPay} />
        <Select className="select" style={{ width: "auto", maxWidth: "16rem" }} value={contractorId} onChange={(e) => setContractorId(e.target.value)} aria-label="Contractor">
          <option value="">All contractors</option>
          {(contractors ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Filter by worker or contractor…" width="14rem" />
        <label className="checkboxRow">
          <input type="checkbox" checked={onlyPayable} onChange={(e) => setOnlyPayable(e.target.checked)} />
          Only those getting an incentive
        </label>
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      {result && (
        <>
          <div className="hrKpis" style={{ marginBottom: "0.75rem" }}>
            <Kpi label="Workers" value={result.totals.workers} sub={`${result.period.label} · ${result.period.days} days`} />
            <Kpi label="Getting an incentive" value={result.totals.payable} sub={result.matrix.slabs.map((s) => `${s.minValue}${unit} → ${s.incentiveDays}d`).join(" · ")} />
            <Kpi label="Total incentive" value={formatMoney(result.totals.amount)} />
            <Kpi label="Already in wages" value={formatMoney(result.totals.posted)} />
          </div>
          {result.totals.noWage > 0 && (
            <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
              <span>{result.totals.noWage} worker(s) reach a slab but have no day wage, on their record or their contractor&apos;s, so their incentive is zero.</span>
            </div>
          )}
          {result.totals.locked > 0 && (
            <div className="banner bannerInfo" style={{ marginBottom: "0.75rem" }}>
              <span>
                {result.totals.locked} worker(s) are on a labour payroll that is already approved, so their incentive stays as it is.{" "}
                <Link href="/hr/contract-labour/payroll" className="textLink">
                  Labour Payroll
                </Link>
              </span>
            </div>
          )}
          {stale && (
            <div className="banner bannerInfo" style={{ marginBottom: "0.75rem" }}>
              <span>What is in the wages differs from today&apos;s calculation (attendance, wage or slabs changed). Add it again to update it.</span>
            </div>
          )}
        </>
      )}

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Worker</th>
              <th>Contractor</th>
              <th className="numCell">Present</th>
              <th className="numCell">Half days</th>
              <th className="numCell">Week offs</th>
              <th className="numCell">Holidays</th>
              <th className="numCell" title="Days that count towards the slab">Counted</th>
              <th className="numCell">Incentive days</th>
              <th className="numCell">Day wage</th>
              <th className="numCell">Incentive</th>
              <th>In wages</th>
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && (matrices === null || activeMatrix) && <SkeletonRows columns={11} rows={6} />}
            {error !== null && (
              <tr>
                <td colSpan={11}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not work out the incentive."} onRetry={load} />
                </td>
              </tr>
            )}
            {result && rows.length === 0 && (
              <tr>
                <td colSpan={11}>
                  <EmptyState
                    title={result.rows.length === 0 ? `No labour attendance in ${result.period.label}` : "Nobody matches"}
                    description={result.rows.length === 0 ? "Mark days on Labour Attendance; the incentive is worked out from them." : undefined}
                  />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((r) => (
              <tr key={`${r.workerId}:${r.contractorId}`}>
                <td>
                  <Link href={`/hr-contract-workers/${r.workerId}`} className="cellLink">
                    {r.name}
                  </Link>
                  <div className="hrMuted">{r.workerCode}</div>
                </td>
                <td>{r.contractor}</td>
                <td className="numCell">{r.presentDays}</td>
                <td className="numCell">{r.halfDays || "—"}</td>
                <td className="numCell">{r.weeklyOffs || "—"}</td>
                <td className="numCell">{r.holidays || "—"}</td>
                <td className="numCell" title={`${r.percent}% of the period`}>
                  <strong>{r.daysCounted}</strong>
                </td>
                <td className="numCell">{r.incentiveDays || "—"}</td>
                <td className="numCell">{formatMoney(r.dayWage)}</td>
                <td className="numCell">{Number(r.amount) > 0 ? <strong>{formatMoney(r.amount)}</strong> : <span className="cellMuted">—</span>}</td>
                <td>
                  {r.posted ? `${formatMoney(r.posted.amount)} · ${r.posted.label}` : <span className="cellMuted">—</span>}
                  {r.lockedBy && <div className="hrMuted">locked by {r.lockedBy}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {confirming && result && (
        <ConfirmDialog
          title={confirming === "add" ? `Add the incentive to ${result.payout.label} wages?` : `Remove the ${result.period.label} incentive?`}
          message={
            confirming === "add"
              ? `${formatMoney(result.totals.openAmount)} for ${result.totals.open} worker(s), for days worked in ${result.period.label}. Anything added for that period before is replaced, so it is never paid twice.`
              : `The incentive of ${result.totals.openPosted} worker(s) comes out of the labour wages it was added to.`
          }
          confirmLabel={confirming === "add" ? "Add to wages" : "Remove"}
          cancelLabel="Back"
          tone={confirming === "add" ? "primary" : "danger"}
          busy={busy}
          error={postError}
          onConfirm={post}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );
}
