"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, MonthPicker, downloadHref, useMasterOptions } from "@/components/hr/HrKit";
import { formatMoney } from "@/lib/format/number";
import { IconDownload, IconPlus, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Row {
  employeeId: string;
  employeeCode: string;
  name: string;
  department: string;
  setting: string;
  multiplier: string;
  minMinutes: number;
  overtimeMinutes: number;
  overtimeHours: string;
  byDay: number[];
  monthlyGross: string;
  hourlyRate: string;
  amount: string;
  status: "PAYABLE" | "NO_OVERTIME" | "NO_SETTING";
  posted: string | null;
}

interface Result {
  year: number;
  month: number;
  label: string;
  method: "DAILY" | "SUMMARY";
  days: number[];
  payroll: { runNumber: string; status: string } | null;
  rows: Row[];
  totals: { employees: number; payable: number; minutes: number; amount: string; posted: string };
}

const hours = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const today = new Date();

/** Overtime Calculation: each OT-applicable employee's overtime for a month, what it pays, and adding it to that month's payroll. */
export default function OvertimeCalculationPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const departments = useMasterOptions("hr-departments", (r) => String(r.name));
  const [period, setPeriod] = useState({ year: today.getFullYear(), month: today.getMonth() + 1 });
  const [departmentId, setDepartmentId] = useState("");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [onlyPayable, setOnlyPayable] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const canPost = hasPermission("hr-overtime.process");

  const params = useMemo(() => ({ year: period.year, month: period.month, departmentId: departmentId || undefined }), [period, departmentId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ year: String(params.year), month: String(params.month) });
      if (params.departmentId) qs.set("departmentId", params.departmentId);
      setResult(await apiFetch<Result>(`/api/hr/payroll/overtime?${qs.toString()}`));
    } catch (err) {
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
    return (result?.rows ?? []).filter((r) => (!onlyPayable || r.status === "PAYABLE") && (!q || r.name.toLowerCase().includes(q) || r.employeeCode.toLowerCase().includes(q) || r.department.toLowerCase().includes(q)));
  }, [result, query, onlyPayable]);

  async function post() {
    setBusy(true);
    setPostError(null);
    try {
      const res = await apiFetch<{ added: number; removed: number; amount: string; label: string; draftPayroll: string | null }>("/api/hr/payroll/overtime", { method: "POST", body: JSON.stringify(params) });
      toast.success(
        `Overtime added to ${res.label} payroll for ${res.added} employee${res.added === 1 ? "" : "s"}`,
        res.draftPayroll ? `Regenerate draft ${res.draftPayroll} so it includes the overtime.` : "It is paid when that month's payroll is generated."
      );
      setConfirming(false);
      load();
    } catch (err) {
      setPostError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const tv = useTableView<Row>(
    "hr-payroll-overtime",
    [
      { key: "employee", label: "Employee", value: (r) => `${r.name} ${r.employeeCode} ${r.department ?? ""}` },
      { key: "setting", label: "OT setting" },
      { key: "multiplier", label: "Rate (×)", type: "number" },
      { key: "overtimeMinutes", label: "OT hours", type: "number" },
      { key: "hourlyRate", label: "Hourly rate", type: "money" },
      { key: "amount", label: "Overtime pay", type: "money" },
    ],
    rows
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const locked = result?.payroll && result.payroll.status !== "DRAFT";
  const exportParams = { year: params.year, month: params.month, departmentId: params.departmentId };

  return (
    <>
      <PageHeader
        title="Overtime calculation"
        description={
          result
            ? `${result.label} · ${result.method === "SUMMARY" ? "Summary method: the month's worked time against the shift hours" : "Daily method: each day's time past the shift hours"}. Pay = hours × hourly rate (monthly gross ÷ days ÷ shift hours) × the OT setting's rate.`
            : "Overtime for employees marked OT applicable, from their attendance and OT setting."
        }
        actions={
          <>
            <Link href="/hr-ot-settings" className="button buttonSecondary">
              OT settings
            </Link>
            {result && (
              <>
                <a className="button buttonSecondary" href={downloadHref("/api/hr/payroll/overtime", exportParams, "xlsx")}>
                  <IconDownload /> Excel
                </a>
                <a className="button buttonSecondary" href={downloadHref("/api/hr/payroll/overtime", exportParams, "csv")}>
                  <IconDownload /> CSV
                </a>
              </>
            )}
            {canPost && result && (
              <button type="button" className="button buttonPrimary" onClick={() => (setPostError(null), setConfirming(true))} disabled={Boolean(locked) || (result.totals.payable === 0 && result.totals.posted === "0.00")}>
                <IconPlus /> Add to {result.label} payroll
              </button>
            )}
          </>
        }
      />

      <div className="toolbar">
        <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        <Select className="select" style={{ width: "auto" }} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {(departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </Select>
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Filter by name, code…" width="14rem" />
        <label className="checkboxRow">
          <input type="checkbox" checked={onlyPayable} onChange={(e) => setOnlyPayable(e.target.checked)} />
          Only those with overtime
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
            <Kpi label="OT-applicable employees" value={result.totals.employees} sub="Ticked on the employee record" />
            <Kpi label="With overtime" value={result.totals.payable} sub={`${hours(result.totals.minutes)} hours in all`} />
            <Kpi label="Total overtime pay" value={formatMoney(result.totals.amount)} />
            <Kpi
              label={`In ${result.label} payroll`}
              value={formatMoney(result.totals.posted)}
              sub={result.payroll ? `Payroll ${result.payroll.runNumber} · ${result.payroll.status.toLowerCase()}` : "Payroll not generated yet"}
            />
          </div>
          {locked && (
            <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
              <span>
                {result.label} payroll is {result.payroll!.status.toLowerCase()}, so the overtime can no longer be changed there.
              </span>
            </div>
          )}
          {result.totals.posted !== "0.00" && result.totals.posted !== result.totals.amount && !locked && (
            <div className="banner bannerInfo" style={{ marginBottom: "0.75rem" }}>
              <span>The overtime in {result.label} payroll differs from today&apos;s calculation (attendance or salary changed). Add it to payroll again to update it.</span>
            </div>
          )}
          {result.totals.employees === 0 && (
            <div className="banner bannerInfo" style={{ marginBottom: "0.75rem" }}>
              <span>
                No employee is marked OT applicable. Tick it, and choose an OT setting, on the employee record (Punch card &amp; overtime), after creating one in <Link href="/hr-ot-settings" className="textLink">OT settings</Link>.
              </span>
            </div>
          )}
        </>
      )}

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Employee</th>
              <th>OT setting</th>
              <th className="numCell" title="Pay for an overtime hour as a multiple of the hourly rate">Rate (×)</th>
              <th className="numCell" title="Hours and minutes of overtime in the month">OT hours</th>
              <th className="numCell" title="Monthly gross ÷ days in the month ÷ shift hours">Hourly rate</th>
              <th className="numCell">Overtime pay</th>
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={6} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={6}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not work out the overtime."} onRetry={load} />
                </td>
              </tr>
            )}
            {result && rows.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <EmptyState title={result.rows.length === 0 ? "Nobody is marked OT applicable" : "Nobody matches"} />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((r) => (
              <tr key={r.employeeId}>
                <td>
                  <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                    {r.name}
                  </Link>
                  <div className="hrMuted">
                    {r.employeeCode}
                    {r.department ? ` · ${r.department}` : ""}
                  </div>
                </td>
                <td>{r.setting || <span className="cellMuted">None assigned</span>}</td>
                <td className="numCell">{r.multiplier || "—"}</td>
                <td className="numCell" title={r.byDay.some((m) => m > 0) ? r.byDay.map((m, i) => (m > 0 ? `${i + 1}: ${hours(m)}` : null)).filter(Boolean).join("   ") : undefined}>
                  {r.overtimeMinutes > 0 ? <strong>{r.overtimeHours}</strong> : "—"}
                </td>
                <td className="numCell">{formatMoney(r.hourlyRate)}</td>
                <td className="numCell">
                  {r.status === "PAYABLE" ? <strong>{formatMoney(r.amount)}</strong> : <span className="cellMuted">{r.status === "NO_SETTING" ? "No OT setting" : "—"}</span>}
                  {r.posted && <div className="hrMuted">In payroll: {formatMoney(r.posted)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {confirming && result && (
        <ConfirmDialog
          title={`Add the overtime to ${result.label} payroll?`}
          message={`${formatMoney(result.totals.amount)} for ${result.totals.payable} employee(s), as “Overtime pay” variable pay. For these OT-applicable employees, anything entered on Variable Pay for overtime is replaced; other employees are left alone.${result.payroll ? ` Draft ${result.payroll.runNumber} must be regenerated to include it.` : ""}`}
          confirmLabel="Add to payroll"
          cancelLabel="Back"
          tone="primary"
          busy={busy}
          error={postError}
          onConfirm={post}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
