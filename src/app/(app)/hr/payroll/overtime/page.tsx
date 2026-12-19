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
import { Kpi, MonthPicker, downloadHref, useMasterOptions } from "@/components/hr/HrKit";
import { formatMoney } from "@/lib/format/number";
import { IconDownload, IconPlus, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Row {
  employeeId: string;
  employeeCode: string;
  name: string;
  department: string;
  otApplicableAs: "OVERTIME" | "LEAVE";
  setting: string;
  matrix: string;
  leaveType: string;
  multiplier: string;
  minMinutes: number;
  overtimeMinutes: number;
  overtimeHours: string;
  otDays: number;
  byDay: number[];
  monthlyGross: string;
  hourlyRate: string;
  dayRate: string;
  paidBy: "DAYS" | "HOURS";
  amount: string;
  status: "PAYABLE" | "NO_OVERTIME" | "NO_SETTING" | "AS_LEAVE" | "NO_LEAVE_TYPE";
  posted: string | null;
  credited: number | null;
}

interface Result {
  year: number;
  month: number;
  label: string;
  method: "DAILY" | "SUMMARY";
  days: number[];
  payroll: { runNumber: string; status: string } | null;
  rows: Row[];
  totals: { employees: number; payable: number; minutes: number; amount: string; posted: string; leaveEmployees: number; leaveDays: number; credited: number };
}

const hours = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const today = new Date();

/** Employee Overtime Calculation: each OT-applicable employee's overtime for a month, what it pays, and adding it to that month's payroll. */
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
  const [crediting, setCrediting] = useState(false);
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
    return (result?.rows ?? []).filter((r) => (!onlyPayable || r.status === "PAYABLE" || r.status === "AS_LEAVE") && (!q || r.name.toLowerCase().includes(q) || r.employeeCode.toLowerCase().includes(q) || r.department.toLowerCase().includes(q)));
  }, [result, query, onlyPayable]);

  async function post() {
    setBusy(true);
    setPostError(null);
    try {
      const res = await apiFetch<{ added: number; removed: number; amount: string; label: string; draftPayroll: string | null }>("/api/hr/payroll/overtime", { method: "POST", body: JSON.stringify(params) });
      if (notifyHeld(toast, res)) {
        setConfirming(false);
        return;
      }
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

  async function creditLeave() {
    setBusy(true);
    setPostError(null);
    try {
      const res = await apiFetch<{ credited: number; removed: number; days: number; label: string }>("/api/hr/payroll/overtime/leave", { method: "POST", body: JSON.stringify(params) });
      if (notifyHeld(toast, res)) {
        setCrediting(false);
        return;
      }
      toast.success(
        `${res.days} OT day(s) credited as leave for ${res.credited} employee${res.credited === 1 ? "" : "s"}`,
        res.removed > 0 ? `${res.removed} earlier credit(s) for ${res.label} taken back.` : `They show on Leave balances for ${params.year}.`
      );
      setCrediting(false);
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
      { key: "as", label: "OT as", value: (r) => (r.otApplicableAs === "LEAVE" ? "Leave" : "Overtime") },
      { key: "setting", label: "OT setting", value: (r) => `${r.setting} ${r.matrix}` },
      { key: "multiplier", label: "Rate (×)", type: "number" },
      { key: "overtimeMinutes", label: "OT hours", type: "number" },
      { key: "otDays", label: "OT days", type: "number" },
      { key: "hourlyRate", label: "Rate used", type: "money", value: (r) => (r.paidBy === "DAYS" ? r.dayRate : r.hourlyRate) },
      { key: "amount", label: "Overtime pay / leave", type: "money" },
    ],
    rows
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const locked = result?.payroll && result.payroll.status !== "DRAFT";
  const exportParams = { year: params.year, month: params.month, departmentId: params.departmentId, columns: tv.columnsParam };

  return (
    <>
      <PageHeader
        title="Employee overtime calculation"
        description={
          result
            ? `${result.label} · ${result.method === "SUMMARY" ? "Summary method: the month's worked time against the shift hours" : "Daily method: each day's time past the shift hours"}. Pay = hours × hourly rate (monthly gross ÷ days ÷ shift hours) × the OT setting's rate; with an OT day matrix, OT days × day rate × rate. OT applicable as Leave is credited as leave instead.`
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
            {canPost && result && (result.totals.leaveEmployees > 0 || result.totals.credited > 0) && (
              <button type="button" className="button buttonSecondary" onClick={() => (setPostError(null), setCrediting(true))}>
                <IconPlus /> Credit OT as leave
              </button>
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
            {(result.totals.leaveEmployees > 0 || result.totals.credited > 0) && (
              <Kpi label="OT days taken as leave" value={result.totals.leaveDays} sub={`${result.totals.leaveEmployees} employee(s) · ${result.totals.credited} day(s) credited`} />
            )}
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
              <th title="OT applicable as, on the employee record: paid with salary, or credited as leave">OT as</th>
              <th>OT setting / matrix</th>
              <th className="numCell" title="Pay for an overtime hour (or OT day) as a multiple of the normal rate">Rate (×)</th>
              <th className="numCell" title="Hours and minutes of overtime in the month">OT hours</th>
              <th className="numCell" title="Each day's overtime through the employee's OT day matrix, added up">OT days</th>
              <th className="numCell" title="Hourly rate (monthly gross ÷ days in the month ÷ shift hours), or with an OT day matrix the day rate (monthly gross ÷ days in the month)">Rate used</th>
              <th className="numCell">Overtime pay / leave</th>
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={8} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={8}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not work out the overtime."} onRetry={load} />
                </td>
              </tr>
            )}
            {result && rows.length === 0 && (
              <tr>
                <td colSpan={8}>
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
                <td>{r.otApplicableAs === "LEAVE" ? "Leave" : "Overtime"}</td>
                <td>
                  {r.setting || <span className="cellMuted">None assigned</span>}
                  {r.matrix && <div className="hrMuted">{r.matrix}</div>}
                </td>
                <td className="numCell">{r.otApplicableAs === "LEAVE" ? "—" : r.multiplier || "—"}</td>
                <td className="numCell" title={r.byDay.some((m) => m > 0) ? r.byDay.map((m, i) => (m > 0 ? `${i + 1}: ${hours(m)}` : null)).filter(Boolean).join("   ") : undefined}>
                  {r.overtimeMinutes > 0 ? <strong>{r.overtimeHours}</strong> : "—"}
                </td>
                <td className="numCell">{r.otDays > 0 ? <strong>{r.otDays}</strong> : "—"}</td>
                <td className="numCell">
                  {r.otApplicableAs === "LEAVE" ? "—" : formatMoney(r.paidBy === "DAYS" ? r.dayRate : r.hourlyRate)}
                  {r.otApplicableAs !== "LEAVE" && <div className="hrMuted">{r.paidBy === "DAYS" ? "per day" : "per hour"}</div>}
                </td>
                <td className="numCell">
                  {r.status === "PAYABLE" ? (
                    <strong>{formatMoney(r.amount)}</strong>
                  ) : r.status === "AS_LEAVE" ? (
                    <strong>
                      {r.otDays} day(s) {r.leaveType}
                    </strong>
                  ) : (
                    <span className="cellMuted">{r.status === "NO_SETTING" ? "No OT setting" : r.status === "NO_LEAVE_TYPE" ? "No OT day matrix / leave type" : "—"}</span>
                  )}
                  {r.posted && <div className="hrMuted">In payroll: {formatMoney(r.posted)}</div>}
                  {r.credited !== null && <div className="hrMuted">Credited: {r.credited} day(s)</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {crediting && result && (
        <ConfirmDialog
          title={`Credit ${result.label} OT days as leave?`}
          message={`${result.totals.leaveDays} OT day(s) for ${result.totals.leaveEmployees} employee(s) whose OT is applicable as Leave, to the leave type on their OT day matrix. Crediting ${result.label} again replaces what was credited before.`}
          confirmLabel="Credit as leave"
          cancelLabel="Back"
          tone="primary"
          busy={busy}
          error={postError}
          onConfirm={creditLeave}
          onCancel={() => setCrediting(false)}
        />
      )}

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
