"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope, useUnsavedChangesWarning } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import StatusBadge from "@/components/ui/StatusBadge";
import Modal from "@/components/ui/Modal";
import Select from "@/components/ui/Select";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, apiErrorText, downloadHref, fmtDate, todayKey } from "@/components/hr/HrKit";
import { formatMoney } from "@/lib/format/number";
import { IconArrowLeft, IconCheck, IconDownload, IconRefresh, IconSave } from "@/components/icons";

interface Slip {
  workerId: string;
  workerCode: string;
  name: string;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  payableDays: number;
  dailyWage: string;
  wages: string;
  /** Head code → amount, when the wages are split by a salary structure. */
  heads: Record<string, string>;
  overtimeDays: number;
  overtimeHours: string;
  overtimeRate: string;
  overtimeAmount: string;
  incentiveDays: number;
  incentiveAmount: string;
  gross: string;
  deduction: string;
  deductionNote: string;
  netPay: string;
}

interface RunView {
  run: {
    id: string;
    runNumber: string;
    period: string;
    status: string;
    contractorId: string;
    contractor: { code: string; name: string; paymentMode: string; bankName: string; bankAccountNumber: string; ifscCode: string };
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
    salaryStructure: { code: string; name: string } | null;
    heads: { code: string; name: string; total: string }[];
    headsProblem: string;
    paidOn: string | null;
    paymentMode: string;
    paymentReference: string;
    cancelReason: string;
  };
  slips: Slip[];
  stale: string[];
  structureChanged: boolean;
  unmarked: { workerId: string; name: string; days: number }[];
  vouchers: { enabled: boolean; accrual: string | null; payment: string | null; missing: boolean };
}

type Action = "recompute" | "deductions" | "approve" | "pay" | "cancel" | "post-vouchers";

const DONE: Record<Action, string> = {
  recompute: "Wages recalculated",
  deductions: "Deductions saved",
  approve: "Labour wages approved",
  pay: "Labour wages marked paid",
  cancel: "Labour payroll cancelled",
  "post-vouchers": "Vouchers posted",
};

const list = (names: string[]) => `${names.slice(0, 6).join(", ")}${names.length > 6 ? ` and ${names.length - 6} more` : ""}`;

/** One contractor's wage sheet for a month: check the workers, enter deductions, approve and pay. */
export default function LabourPayrollRunPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { hasPermission } = useAuth();
  const [data, setData] = useState<RunView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"approve" | "pay" | "cancel" | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pay, setPay] = useState({ paidOn: todayKey(), paymentMode: "BANK", reference: "" });
  /** Deductions typed in and not saved yet, by worker. */
  const [edits, setEdits] = useState<Record<string, { amount: string; note: string }>>({});
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<RunView>(`/api/hr/contract-labour/payroll/${id}`);
      setData(res);
      setEdits({});
      setPay((p) => ({ ...p, paymentMode: res.run.contractor.paymentMode }));
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const dirty = Object.keys(edits).length;
  useUnsavedChangesWarning(dirty > 0 && !busy);

  async function act(action: Action, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setDialogError(null);
    try {
      const res = await apiFetch<{ status?: string; approvalMessage?: string; lostDeductions?: string[] }>(`/api/hr/contract-labour/payroll/${id}`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
      setDialog(null);
      if (res.status === "DELETED") {
        toast.success("Draft wages deleted");
        router.push("/hr/contract-labour/payroll");
        return;
      }
      if (!notifyHeld(toast, res)) toast.success(res.approvalMessage ?? DONE[action]);
      if (res.lostDeductions && res.lostDeductions.length > 0) toast.info("Deductions removed", `No wages this month any more: ${res.lostDeductions.join(", ")}`);
      await load();
    } catch (err) {
      const msg = apiErrorText(err);
      if (dialog) setDialogError(msg);
      else toast.error("Could not update the wages", msg);
    } finally {
      setBusy(false);
    }
  }

  const saveDeductions = () => {
    if (dirty === 0 || busy) return;
    void act("deductions", { rows: Object.entries(edits).map(([workerId, e]) => ({ workerId, amount: e.amount.trim() || "0", note: e.note })) });
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.slips ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.workerCode.toLowerCase().includes(q));
  }, [data, query]);

  const heads = useMemo(() => data?.run.heads ?? [], [data]);
  const tv = useTableView<Slip>(
    "hr-labour-payroll-run",
    [
      { key: "worker", label: "Worker", value: (r) => `${r.name} ${r.workerCode}` },
      { key: "payableDays", label: "Days paid", type: "number" },
      { key: "dailyWage", label: "Day wage", type: "money" },
      { key: "wages", label: "Wages", type: "money" },
      ...heads.map((h) => ({ key: `head:${h.code}`, label: h.name, type: "money" as const, value: (r: Slip) => r.heads[h.code] ?? "" })),
      { key: "overtimeHours", label: "OT hours", type: "number" },
      { key: "overtimeRate", label: "OT rate / hr", type: "money" },
      { key: "overtimeAmount", label: "OT amount", type: "money" },
      { key: "incentiveDays", label: "Incentive days", type: "number" },
      { key: "incentiveAmount", label: "Incentive", type: "money" },
      { key: "gross", label: "Gross", type: "money" },
      { key: "deduction", label: "Deduction", type: "money" },
      { key: "netPay", label: "Net pay", type: "money" },
      { key: "deductionNote", label: "Deducted for" },
    ],
    rows
  );

  useShortcutScope({ onSearch: () => searchRef.current?.focus(), onRefresh: load, onSave: dirty > 0 ? saveDeductions : undefined });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load these wages."} onRetry={load} />;
  if (!data) return <SkeletonBlock lines={8} />;

  const { run, stale, structureChanged, unmarked, vouchers } = data;
  const draft = run.status === "DRAFT";
  const canProcess = hasPermission("hr-labour-payroll.process");
  const canApprove = hasPermission("hr-labour-payroll.approve");
  const editable = draft && canProcess;
  const path = `/api/hr/contract-labour/payroll/${run.id}`;
  const open = (d: "approve" | "pay" | "cancel") => {
    setDialogError(null);
    setDialog(d);
  };
  const edit = (s: Slip, patch: Partial<{ amount: string; note: string }>) =>
    setEdits((e) => ({ ...e, [s.workerId]: { ...(e[s.workerId] ?? { amount: s.deduction === "0.00" ? "" : s.deduction, note: s.deductionNote }), ...patch } }));
  const unmarkedDays = unmarked.reduce((t, u) => t + u.days, 0);
  const bank = run.contractor.bankAccountNumber ? `${run.contractor.bankName} ${run.contractor.bankAccountNumber} · ${run.contractor.ifscCode}` : "No bank account on the contractor";

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/hr/contract-labour/payroll" className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <IconArrowLeft /> Labour payroll
          </Link>
        }
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.625rem" }}>
            {run.contractor.name}, {run.period} <StatusBadge status={run.status} />
          </span>
        }
        description={[
          run.runNumber,
          run.paidOn && `paid ${fmtDate(run.paidOn)} by ${run.paymentMode.toLowerCase()}${run.paymentReference ? `, ref ${run.paymentReference}` : ""}`,
          run.cancelReason && `cancelled: ${run.cancelReason}`,
          [vouchers.accrual, vouchers.payment].some(Boolean) && `vouchers ${[vouchers.accrual, vouchers.payment].filter(Boolean).join(", ")}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <a href={downloadHref(path, { columns: tv.columnsParam }, "xlsx")} className="button buttonSecondary">
              <IconDownload /> Excel
            </a>
            <a href={`${path}/pdf`} className="button buttonSecondary" download title="Wage sheet to print, with a signature column">
              <IconDownload /> Wage sheet (PDF)
            </a>
            {editable && (
              <button type="button" className="button buttonSecondary" onClick={() => act("recompute")} disabled={busy || dirty > 0} title={dirty > 0 ? "Save the deductions first" : "Work out again from attendance, wages, overtime and incentive. Deductions are kept."}>
                <IconRefresh /> Recalculate
              </button>
            )}
            {editable && (
              <button type="button" data-save className="button buttonSecondary" onClick={saveDeductions} disabled={busy || dirty === 0} title="Save deductions (Ctrl + S)">
                <IconSave /> Save deductions{dirty > 0 ? ` (${dirty})` : ""}
              </button>
            )}
            {draft && canApprove && (
              <button type="button" className="button buttonPrimary" onClick={() => open("approve")} disabled={busy || dirty > 0 || stale.length > 0 || structureChanged}>
                <IconCheck /> Approve
              </button>
            )}
            {run.status === "APPROVED" && canApprove && (
              <button type="button" className="button buttonPrimary" onClick={() => open("pay")} disabled={busy}>
                Mark paid
              </button>
            )}
            {((draft && canProcess) || (run.status === "APPROVED" && canApprove)) && (
              <button type="button" className="button buttonGhost" onClick={() => open("cancel")} disabled={busy}>
                {draft ? "Delete draft" : "Cancel"}
              </button>
            )}
          </>
        }
      />

      <div className="hrKpis" style={{ marginBottom: "0.75rem" }}>
        <Kpi
          label="Wages"
          value={formatMoney(run.wages)}
          sub={`${run.workers} worker${run.workers === 1 ? "" : "s"}, ${run.payableDays} days${run.salaryStructure ? ` · split by ${run.salaryStructure.name}` : ""}`}
        />
        <Kpi label="Overtime" value={formatMoney(run.overtimeAmount)} sub={`${run.overtimeHours} hours`} />
        <Kpi label="Incentive" value={formatMoney(run.incentiveAmount)} sub={`${run.incentiveDays} extra day${run.incentiveDays === 1 ? "" : "s"}`} />
        <Kpi label="Deductions" value={formatMoney(run.deductions)} />
        <Kpi label="Net to pay" value={formatMoney(run.net)} sub={run.contractor.paymentMode === "BANK" ? bank : run.contractor.paymentMode.toLowerCase()} />
      </div>

      {stale.length > 0 && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>Attendance, wage, overtime or incentive changed after this draft was calculated: {list(stale)}. Recalculate before approving; deductions are kept.</span>
        </div>
      )}
      {structureChanged && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>The contractor&apos;s salary structure changed after this draft was calculated. Recalculate to split the wages again before approving; deductions are kept.</span>
        </div>
      )}
      {run.headsProblem && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>{run.headsProblem} Their wages are paid in full, just not split into heads.</span>
        </div>
      )}
      {unmarkedDays > 0 && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>
            {unmarkedDays} working day(s) are not marked and so not paid: {list(unmarked.map((u) => `${u.name} (${u.days})`))}.{" "}
            <Link href="/hr/contract-labour/attendance/monthly" className="textLink">
              Mark them on Monthly Attendance
            </Link>{" "}
            if they worked, then recalculate.
          </span>
        </div>
      )}
      {vouchers.missing && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>
            These wages are not fully posted to the books.{" "}
            {canApprove && (
              <button type="button" className="textLink" onClick={() => act("post-vouchers")} disabled={busy}>
                Post vouchers
              </button>
            )}
          </span>
        </div>
      )}

      <div className="toolbar">
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Find worker…" width="16rem" />
        <div className="toolbarRight">
          <TableTools view={tv} />
        </div>
      </div>

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Worker</th>
              <th className="numCell" title="Present + half days ÷ 2">Days paid</th>
              <th className="numCell">Day wage</th>
              <th className="numCell">Wages</th>
              {heads.map((h) => (
                <th key={h.code} className="numCell" title={`Part of the wages: ${run.salaryStructure?.name ?? "salary structure"}`}>
                  {h.name}
                </th>
              ))}
              <th className="numCell">OT hours</th>
              <th className="numCell">OT rate / hr</th>
              <th className="numCell">OT amount</th>
              <th className="numCell">Incentive days</th>
              <th className="numCell">Incentive</th>
              <th className="numCell">Gross</th>
              <th className="numCell">Deduction</th>
              <th className="numCell">Net pay</th>
              <th>Deducted for</th>
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {data.slips.length === 0 && (
              <tr>
                <td colSpan={13 + heads.length}>
                  <EmptyState title="No wages on this sheet" description={draft ? "The attendance it was made from is gone. Recalculate, or delete the draft." : undefined} />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((s) => {
              const e = edits[s.workerId];
              return (
                <tr key={s.workerId} style={e ? { background: "var(--accent-soft)" } : undefined}>
                  <td>
                    <Link href={`/hr-contract-workers/${s.workerId}`} className="cellLink">
                      {s.name}
                    </Link>
                    <div className="hrMuted">{s.workerCode}</div>
                  </td>
                  <td className="numCell" title={`${s.presentDays} present, ${s.halfDays} half, ${s.absentDays} absent`}>
                    {s.payableDays}
                  </td>
                  <td className="numCell">{formatMoney(s.dailyWage)}</td>
                  <td className="numCell">{formatMoney(s.wages)}</td>
                  {heads.map((h) => (
                    <td key={h.code} className="numCell">
                      {s.heads[h.code] !== undefined ? formatMoney(s.heads[h.code]) : <span className="cellMuted">—</span>}
                    </td>
                  ))}
                  <td className="numCell" title={`${s.overtimeDays} day(s) with overtime`}>
                    {s.overtimeHours}
                  </td>
                  <td className="numCell">{formatMoney(s.overtimeRate)}</td>
                  <td className="numCell">{formatMoney(s.overtimeAmount)}</td>
                  <td className="numCell">{s.incentiveDays || "—"}</td>
                  <td className="numCell">{formatMoney(s.incentiveAmount)}</td>
                  <td className="numCell">{formatMoney(s.gross)}</td>
                  <td className="numCell">
                    {editable ? (
                      <input
                        className="input"
                        style={{ width: "6.5rem", textAlign: "right" }}
                        inputMode="decimal"
                        placeholder="0.00"
                        value={e?.amount ?? (s.deduction === "0.00" ? "" : s.deduction)}
                        onChange={(ev) => edit(s, { amount: ev.target.value })}
                        aria-label={`Deduction for ${s.name}`}
                      />
                    ) : (
                      formatMoney(s.deduction)
                    )}
                  </td>
                  <td className="numCell">
                    {e ? (
                      <span className="cellMuted">Save to update</span>
                    ) : (
                      <strong style={s.netPay.startsWith("-") ? { color: "var(--danger)" } : undefined}>{formatMoney(s.netPay)}</strong>
                    )}
                  </td>
                  <td>
                    {editable ? (
                      <input
                        className="input"
                        style={{ minWidth: "8rem" }}
                        placeholder="Advance, canteen…"
                        maxLength={200}
                        value={e?.note ?? s.deductionNote}
                        onChange={(ev) => edit(s, { note: ev.target.value })}
                        aria-label={`Reason for ${s.name}'s deduction`}
                      />
                    ) : (
                      s.deductionNote || <span className="cellMuted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {dialog === "approve" && (
        <ConfirmDialog
          title={`Approve ${run.contractor.name}'s wages for ${run.period}?`}
          message={`${formatMoney(run.net)} for ${run.workers} worker(s): wages ${formatMoney(run.wages)}, overtime ${formatMoney(run.overtimeAmount)}, incentive ${formatMoney(run.incentiveAmount)}, less deductions ${formatMoney(run.deductions)}.${unmarkedDays > 0 ? ` ${unmarkedDays} unmarked working day(s) are not paid.` : ""} This contractor's attendance and incentive for the month are locked.`}
          confirmLabel="Approve wages"
          cancelLabel="Back"
          tone="primary"
          busy={busy}
          error={dialogError}
          onConfirm={() => act("approve")}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog === "cancel" && (
        <ConfirmDialog
          title={draft ? "Delete this draft?" : `Cancel ${run.contractor.name}'s approved wages?`}
          message={draft ? "The draft and the deductions typed in are removed. You can generate the wages again." : "The month's attendance and incentive are unlocked and the accounting entry is reversed. You can then generate the wages again."}
          confirmLabel={draft ? "Delete draft" : "Cancel wages"}
          cancelLabel="Back"
          requireReason
          busy={busy}
          error={dialogError}
          onConfirm={(reason) => act("cancel", { reason: reason ?? "" })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog === "pay" && (
        <Modal
          title={`Mark ${run.contractor.name} paid`}
          saveKey={false}
          subtitle={`${formatMoney(run.net)} for ${run.period}. This can't be undone.`}
          onClose={() => setDialog(null)}
          busy={busy}
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setDialog(null)} disabled={busy}>
                Back
              </button>
              <button type="button" className="button buttonPrimary" onClick={() => act("pay", pay)} disabled={busy}>
                {busy && <span className="spinner" />} Mark paid
              </button>
            </>
          }
        >
          {dialogError && (
            <div className="banner bannerError" style={{ marginBottom: "0.75rem" }}>
              <span>{dialogError}</span>
            </div>
          )}
          <div className="formGrid">
            <div className="field">
              <label htmlFor="lp-date">Paid on</label>
              <input id="lp-date" type="date" className="input" value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="lp-mode">Paid by</label>
              <Select id="lp-mode" className="select" value={pay.paymentMode} onChange={(e) => setPay({ ...pay, paymentMode: e.target.value })}>
                <option value="BANK">Bank transfer</option>
                <option value="CASH">Cash</option>
                <option value="CHEQUE">Cheque</option>
              </Select>
            </div>
            <div className="field">
              <label htmlFor="lp-ref">Reference</label>
              <input id="lp-ref" className="input" maxLength={100} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="UTR / cheque number" />
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
