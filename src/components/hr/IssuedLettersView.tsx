"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import FilterDropdown from "@/components/ui/FilterDropdown";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { fmtDate } from "@/components/hr/HrKit";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { LETTER_TYPES, LETTER_TYPE_LABELS, type LetterType } from "@/lib/hr/letterFields";

interface Row {
  id: string;
  letterNo: string;
  letterDate: string;
  letterType: LetterType;
  templateName: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  designation: string;
  status: "ISSUED" | "CANCELLED";
  cancelReason: string;
  createdAt: string;
  createdByName: string;
}

/** Issued Letters: every letter given, to reprint or cancel. */
export default function IssuedLettersView() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const canCancel = hasPermission("hr-letters.cancel");
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [letterType, setLetterType] = useState("");
  const [status, setStatus] = useState("ISSUED");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<{ items: Row[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const h = setTimeout(() => {
      setApplied(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(h);
  }, [query]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (applied) p.set("query", applied);
      if (letterType) p.set("letterType", letterType);
      if (status) p.set("status", status);
      if (fromDate) p.set("fromDate", fromDate);
      if (toDate) p.set("toDate", toDate);
      setData(await apiFetch<{ items: Row[]; total: number }>(`/api/hr/letters?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [page, pageSize, applied, letterType, status, fromDate, toDate]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reloads when a filter or the page changes
    load();
  }, [load]);

  useShortcutScope({ onRefresh: load });

  async function cancel() {
    if (!cancelling) return;
    setBusy(true);
    try {
      await apiFetch(`/api/hr/letters/${cancelling.id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      toast.success(`${cancelling.letterNo} cancelled`);
      setCancelling(null);
      setReason("");
      await load();
    } catch (err) {
      toast.error("Could not cancel the letter", err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const pageIds = data?.items.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const filtered = Boolean(applied || letterType || fromDate || toDate || status !== "ISSUED");
  const cols = 8;

  return (
    <>
      <PageHeader
        title="Issued Letters"
        count={data?.total ?? null}
        description="Every letter issued from Letter Generation. Reprint them any time: they read as they did on the day. A cancelled letter stays on record and prints marked cancelled."
        actions={
          hasPermission("hr-letter-generation.view") && (
            <Link href="/hr/letters/generate" className="button buttonPrimary">
              Generate letters
            </Link>
          )
        }
      />

      <section className="dirFilters">
        <div className="dirFilterRow">
          <FilterDropdown label="Letter type" value={letterType} onChange={(v) => (setLetterType(v), setPage(1))} options={LETTER_TYPES.map((t) => ({ value: t, label: LETTER_TYPE_LABELS[t] }))} />
          <FilterDropdown
            label="Status"
            value={status}
            onChange={(v) => (setStatus(v), setPage(1))}
            options={[
              { value: "ISSUED", label: "Issued" },
              { value: "CANCELLED", label: "Cancelled" },
            ]}
          />
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="il-from">Letter date from</label>
            <input id="il-from" className="input" type="date" value={fromDate} onChange={(e) => (setFromDate(e.target.value), setPage(1))} />
          </div>
          <div className="field" style={{ minWidth: "9rem" }}>
            <label htmlFor="il-to">to</label>
            <input id="il-to" className="input" type="date" value={toDate} onChange={(e) => (setToDate(e.target.value), setPage(1))} />
          </div>
          <div className="dirSearch">
            <SearchBox value={query} onChange={setQuery} placeholder="Search letter no., employee, template…" width="100%" />
          </div>
        </div>
        <div className="dirFilterFoot">
          <span className="hrMuted">{selected.size > 0 ? `${selected.size} selected` : "Tick letters to print them together"}</span>
          <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem" }}>
            {selected.size > 0 && (
              <>
                <Link href={`/hr/letters/print?ids=${[...selected].join(",")}`} target="_blank" className="button buttonPrimary buttonSm">
                  Print {selected.size}
                </Link>
                <button type="button" className="button buttonGhost buttonSm" onClick={() => setSelected(new Set())}>
                  Clear
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: "2.5rem" }}>
                <input
                  type="checkbox"
                  aria-label="Select every letter on this page"
                  checked={allOnPage}
                  onChange={() =>
                    setSelected((s) => {
                      const next = new Set(s);
                      for (const id of pageIds) {
                        if (allOnPage) next.delete(id);
                        else next.add(id);
                      }
                      return next;
                    })
                  }
                />
              </th>
              <th>Letter no.</th>
              <th>Date</th>
              <th>Employee</th>
              <th>Letter</th>
              <th>Issued by</th>
              <th>Status</th>
              <th style={{ width: "9rem" }} />
            </tr>
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={cols} rows={6} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load letters."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.items.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState variant={filtered ? "search" : undefined} title={filtered ? "No letters match these filters" : "No letters issued yet"} />
                </td>
              </tr>
            )}
            {data?.items.map((r) => (
              <tr key={r.id} data-selected={selected.has(r.id) || undefined}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${r.letterNo}`}
                    checked={selected.has(r.id)}
                    onChange={() =>
                      setSelected((s) => {
                        const next = new Set(s);
                        if (next.has(r.id)) next.delete(r.id);
                        else next.add(r.id);
                        return next;
                      })
                    }
                  />
                </td>
                <td className="cellMono">{r.letterNo}</td>
                <td>{fmtDate(r.letterDate)}</td>
                <td>
                  <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                    {r.employeeName}
                  </Link>
                  <div className="hrMuted cellMono">
                    {r.employeeCode}
                    {r.designation && ` · ${r.designation}`}
                  </div>
                </td>
                <td>
                  {r.templateName}
                  <div className="hrMuted">{LETTER_TYPE_LABELS[r.letterType] ?? r.letterType}</div>
                </td>
                <td>
                  {r.createdByName || <span className="cellMuted">—</span>}
                  <div className="hrMuted">{fmtDate(r.createdAt)}</div>
                </td>
                <td>
                  {r.status === "ISSUED" ? <span className="badge badgeSuccess">Issued</span> : <span className="badge badgeDanger" title={r.cancelReason}>Cancelled</span>}
                  {r.status === "CANCELLED" && r.cancelReason && <div className="hrMuted">{r.cancelReason}</div>}
                </td>
                <td>
                  <div style={{ display: "flex", gap: "0.25rem", justifyContent: "flex-end" }}>
                    <Link href={`/hr/letters/print?ids=${r.id}`} target="_blank" className="button buttonGhost buttonSm">
                      Print
                    </Link>
                    {canCancel && r.status === "ISSUED" && (
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => (setCancelling(r), setReason(""))}>
                        Cancel
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
      </div>

      {cancelling && (
        <Modal
          title={`Cancel ${cancelling.letterNo}?`}
          subtitle={`${cancelling.templateName} to ${cancelling.employeeName}. The letter stays on record, marked cancelled.`}
          onClose={() => setCancelling(null)}
          busy={busy}
          saveKey={false}
          footer={
            <>
              <button type="button" className="button buttonGhost" onClick={() => setCancelling(null)} disabled={busy}>
                Keep letter
              </button>
              <button type="button" className="button buttonDanger" onClick={cancel} disabled={busy || reason.trim().length < 3}>
                {busy && <span className="spinner" />} Cancel letter
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="il-reason">
              Reason<span className="req" aria-hidden>*</span>
            </label>
            <textarea id="il-reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Issued with the wrong date" autoFocus />
          </div>
        </Modal>
      )}
    </>
  );
}
