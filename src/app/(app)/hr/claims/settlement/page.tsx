"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, TableTools, useServerTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { fmtDate, todayKey, CLAIM_CATEGORY_LABELS, MONTH_NAMES, apiErrorText } from "@/components/hr/HrKit";
import ClaimAttachment, { type ClaimAttachmentInfo } from "@/components/hr/ClaimAttachment";
import { formatMoney } from "@/lib/format/number";
import { IconCheck, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Row {
  id: string;
  claimNumber: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  claimDate: string;
  category: string;
  amount: string;
  description: string;
  billReference: string;
  attachment?: ClaimAttachmentInfo | null;
  status: string;
  decidedAt: string | null;
  settlementMode: string | null;
  settledAt: string | null;
  settlementReference: string;
  payInYear: number | null;
  payInMonth: number | null;
}

interface Result {
  items: Row[];
  total: number;
  unsettledCount: number;
  unsettledAmount: string;
}

const SETTLEMENT_LABELS: Record<string, string> = {
  PAYROLL: "With payroll",
  CASH: "Cash",
  BANK: "Bank transfer",
  CHEQUE: "Cheque",
  ADVANCE: "Set off against advance",
};

/** Claim Settlement: pay approved claims now instead of waiting for payroll, and see how settled claims were paid. */
export default function ClaimSettlementPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const [view, setView] = useState<"APPROVED" | "REIMBURSED">("APPROVED");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [settling, setSettling] = useState(false);
  const nextMonth = (() => {
    const t = new Date();
    return { month: ((t.getMonth() + 1) % 12) + 1, year: t.getMonth() === 11 ? t.getFullYear() + 1 : t.getFullYear() };
  })();
  const [form, setForm] = useState({ mode: "PAYROLL", paidOn: todayKey(), reference: "", payInMonth: new Date().getMonth() + 1, payInYear: new Date().getFullYear() });
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const canSettle = hasPermission("hr-claim-settlement.edit");

  useEffect(() => {
    const t = setTimeout(() => {
      setApplied(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const tv = useServerTableView(
    "hr-claim-settlement",
    [
      view === "APPROVED" && canSettle && { key: "select", label: "", fixed: true },
      { key: "claimNumber", label: "Claim", server: true },
      { key: "employeeName", label: "Employee", server: true },
      { key: "claimDate", label: "Date", type: "date", server: true },
      { key: "category", label: "Category", server: true, options: Object.entries(CLAIM_CATEGORY_LABELS).map(([value, label]) => ({ value, label })) },
      { key: "description", label: "Description", server: true },
      { key: "amount", label: "Amount", type: "money", server: true },
      { key: "paid", label: "Payment" },
    ],
    () => setPage(1)
  );
  const columnFilters = tv.params;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), status: view, ...columnFilters });
      if (applied) p.set("query", applied);
      setResult(await apiFetch<Result>(`/api/hr/claims?${p.toString()}`));
      setSelected(new Set());
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, view, applied, columnFilters]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useShortcutScope({ onSearch: () => searchRef.current?.focus(), onRefresh: load });

  const rows = useMemo(() => result?.items ?? [], [result]);
  const picked = rows.filter((r) => selected.has(r.id));
  const pickedTotal = picked.reduce((t, r) => t + Math.round(Number(r.amount) * 100), 0) / 100; // display only; the server totals in decimals
  const allPicked = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const selectable = view === "APPROVED" && canSettle;

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function settle() {
    setBusy(true);
    setDialogError(null);
    try {
      const claimIds = picked.map((r) => r.id);
      const body =
        form.mode === "PAYROLL"
          ? { mode: "PAYROLL", claimIds, payInMonth: form.payInMonth, payInYear: form.payInYear }
          : { mode: form.mode, claimIds, paidOn: form.paidOn, reference: form.reference };
      const res = await apiFetch<{ settled: number; scheduled: number; amount: string; payroll: string | null; draftPayroll: string | null }>("/api/hr/claims/settle", {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (notifyHeld(toast, res)) {
        // Held for approval: nothing is paid yet.
      } else if (res.payroll) {
        toast.success(
          `${res.scheduled} claim${res.scheduled === 1 ? "" : "s"} will be paid in ${res.payroll} payroll`,
          res.draftPayroll ? `Regenerate draft ${res.draftPayroll} so it includes them.` : `${formatMoney(res.amount)} is added when that payroll is generated.`
        );
      } else {
        toast.success(`${res.settled} claim${res.settled === 1 ? "" : "s"} settled`, `${formatMoney(res.amount)} paid by ${SETTLEMENT_LABELS[form.mode].toLowerCase()}.`);
      }
      setSettling(false);
      setForm({ ...form, paidOn: todayKey(), reference: "" });
      load();
    } catch (err) {
      setDialogError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const cols = selectable ? 8 : 7;

  return (
    <>
      <PageHeader
        title="Claim settlement"
        count={result?.total ?? null}
        description={
          result && view === "APPROVED"
            ? `${result.unsettledCount} approved claim${result.unsettledCount === 1 ? "" : "s"} not yet paid (${formatMoney(result.unsettledAmount)}). Pay them here, or leave them for the next payroll.`
            : "How approved claims were paid: with payroll, directly, or set off against an advance."
        }
        actions={
          selectable && picked.length > 0 ? (
            <button type="button" className="button buttonPrimary" onClick={() => (setDialogError(null), setSettling(true))}>
              <IconCheck /> Settle {picked.length} ({formatMoney(pickedTotal.toFixed(2))})
            </button>
          ) : undefined
        }
      />

      <div className="tabBar" role="tablist" aria-label="Claims">
        <button type="button" role="tab" className="tabBarItem" aria-selected={view === "APPROVED"} onClick={() => (setView("APPROVED"), setPage(1))}>
          Waiting to be paid
        </button>
        <button type="button" role="tab" className="tabBarItem" aria-selected={view === "REIMBURSED"} onClick={() => (setView("REIMBURSED"), setPage(1))}>
          Settled
        </button>
      </div>

      <div className="toolbar">
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Search employee or claim no…" width="18rem" />
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              {selectable && (
                <th style={{ width: "2rem" }}>
                  <input type="checkbox" checked={allPicked} onChange={() => setSelected(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Select all" />
                </th>
              )}
              <th>Claim</th>
              <th>Employee</th>
              <th>Date</th>
              <th>Category</th>
              <th>Description</th>
              <th className="numCell">Amount</th>
              <th>{view === "APPROVED" ? "To be paid in" : "Paid"}</th>
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={cols} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load claims."} onRetry={load} />
                </td>
              </tr>
            )}
            {result && rows.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState
                    variant={applied || tv.activeCount > 0 ? "search" : undefined}
                    title={view === "APPROVED" ? "Nothing waiting to be paid" : "No settled claims"}
                    description={view === "APPROVED" ? "Approve claims on Claim Requests first." : undefined}
                  />
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} style={selected.has(r.id) ? { background: "var(--accent-soft)" } : undefined}>
                {selectable && (
                  <td>
                    <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.claimNumber}`} />
                  </td>
                )}
                <td className="cellMono">{r.claimNumber}</td>
                <td>
                  <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                    {r.employeeName}
                  </Link>
                  <div className="hrMuted">{r.employeeCode}</div>
                </td>
                <td>{fmtDate(r.claimDate)}</td>
                <td>{CLAIM_CATEGORY_LABELS[r.category] ?? r.category}</td>
                <td style={{ maxWidth: "18rem" }}>
                  {r.description}
                  {r.billReference && <div className="hrMuted">Bill {r.billReference}</div>}
                  <ClaimAttachment baseUrl={`/api/hr/claims/${r.id}`} attachment={r.attachment} />
                </td>
                <td className="numCell">{formatMoney(r.amount)}</td>
                <td>
                  {view === "APPROVED" ? (
                    <>
                      {r.payInYear && r.payInMonth ? `${MONTH_NAMES[r.payInMonth - 1]} ${r.payInYear} payroll` : <span className="cellMuted">Next payroll</span>}
                      {r.decidedAt && <div className="hrMuted">Approved {fmtDate(r.decidedAt)}</div>}
                    </>
                  ) : (
                    <>
                      {SETTLEMENT_LABELS[r.settlementMode ?? ""] ?? "—"}
                      <div className="hrMuted">
                        {r.settledAt ? fmtDate(r.settledAt) : ""}
                        {r.settlementReference ? ` · ${r.settlementReference}` : ""}
                      </div>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {result && result.total > 0 && <Pagination page={page} pageSize={pageSize} total={result.total} onPage={setPage} onPageSize={setPageSize} />}
      </div>
      {view === "APPROVED" && (
        <p className="hrMuted" style={{ marginTop: "0.5rem" }}>
          To set claims off against an advance the employee owes, open the advance on <Link href="/hr/loans" className="textLink">Advance Settlement</Link>.
        </p>
      )}

      {settling && (
        <Modal
          title={`Settle ${picked.length} claim${picked.length === 1 ? "" : "s"}`}
          subtitle={
            form.mode === "PAYROLL"
              ? `${formatMoney(pickedTotal.toFixed(2))} for ${new Set(picked.map((r) => r.employeeId)).size} employee(s), added to the chosen month's payroll as a reimbursement.`
              : `${formatMoney(pickedTotal.toFixed(2))} for ${new Set(picked.map((r) => r.employeeId)).size} employee(s). They will not be paid again in payroll.`
          }
          onClose={() => setSettling(false)}
          busy={busy}
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setSettling(false)} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="button buttonPrimary" onClick={settle} disabled={busy || (form.mode !== "PAYROLL" && !form.paidOn)}>
                {busy && <span className="spinner" />} {form.mode === "PAYROLL" ? "Pay with payroll" : "Mark as paid"}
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
            <div className="field fieldSpanFull">
              <label htmlFor="cs-mode">Pay</label>
              <Select id="cs-mode" className="select" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                <option value="PAYROLL">With payroll (added to the salary of a month)</option>
                <option value="BANK">Now, by bank transfer</option>
                <option value="CASH">Now, in cash</option>
                <option value="CHEQUE">Now, by cheque</option>
              </Select>
            </div>
            {form.mode === "PAYROLL" ? (
              <div className="field fieldSpanFull">
                <label htmlFor="cs-month">Pay with the payroll of</label>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <Select id="cs-month" className="select" value={form.payInMonth} onChange={(e) => setForm({ ...form, payInMonth: Number(e.target.value) })}>
                    {MONTH_NAMES.map((m, i) => (
                      <option key={m} value={i + 1}>
                        {m}
                      </option>
                    ))}
                  </Select>
                  <Select className="select" style={{ width: "auto" }} value={form.payInYear} onChange={(e) => setForm({ ...form, payInYear: Number(e.target.value) })} aria-label="Year">
                    {[new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1].map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </Select>
                  <button type="button" className="button buttonGhost buttonSm" onClick={() => setForm({ ...form, payInMonth: nextMonth.month, payInYear: nextMonth.year })}>
                    Next month
                  </button>
                </div>
                <span className="hint">If that month&apos;s payroll is missed, the claim is paid in the next one generated.</span>
              </div>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="cs-date">Paid on</label>
                  <input id="cs-date" className="input" type="date" value={form.paidOn} onChange={(e) => setForm({ ...form, paidOn: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="cs-ref">{form.mode === "CHEQUE" ? "Cheque no." : form.mode === "BANK" ? "UTR / reference" : "Voucher / reference"}</label>
                  <input id="cs-ref" className="input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="Optional" />
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
