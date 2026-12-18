"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { FilterRow, TableTools, useServerTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { PURPOSE_LABELS, VisitorAvatar, VisitorStatus, durationText, fmtWhen, type VisitorPassRow, type VisitorSummary } from "@/components/hr/visitors/VisitorKit";
import VisitorActionDialog, { type VisitorAction } from "@/components/hr/visitors/VisitorActionDialog";
import { IconCheck, IconClose, IconRefresh } from "@/components/icons";

type Result = { items: VisitorPassRow[]; total: number; summary: VisitorSummary };

const TABS = [
  { value: "PENDING", label: "Waiting for me" },
  { value: "INSIDE", label: "Inside now" },
  { value: "", label: "All visits" },
];

const POLL_MS = 15_000;

/** Visitors at the gate to meet the signed-in employee: approve or reject them, and see past visits. */
export default function MyVisitorsPage() {
  const [status, setStatus] = useState("PENDING");
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<{ row: VisitorPassRow; action: VisitorAction } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setApplied(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const tv = useServerTableView(
    "hr-my-visitors",
    [
      { key: "visitorName", label: "Visitor", server: true },
      { key: "companyName", label: "Company", server: true },
      { key: "purpose", label: "Purpose", server: true },
      { key: "personCount", label: "Persons", type: "number", server: true },
      { key: "checkInAt", label: "Arrived", type: "date", server: true },
      { key: "status", label: "Status" },
      { key: "actions", label: "Actions", fixed: true },
    ],
    () => setPage(1)
  );
  const columnFilters = tv.params;

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), ...columnFilters });
        if (status) p.set("status", status);
        if (applied) p.set("query", applied);
        setResult(await apiFetch<Result>(`/api/hr/self/visitors?${p.toString()}`, undefined, { background }));
        setError(null);
      } catch (err) {
        if (!background) setError(err);
      } finally {
        if (!background) setLoading(false);
      }
    },
    [page, pageSize, status, applied, columnFilters]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load(true);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useShortcutScope({ onSearch: () => searchRef.current?.focus(), onRefresh: () => load() });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const s = result?.summary;

  return (
    <>
      <PageHeader title="My visitors" description="People the security desk has recorded at the gate to meet you. Approve them to be let in, or reject with a reason; the desk sees your answer at once." />

      <div className="tabBar" role="tablist" aria-label="Status">
        {TABS.map((t) => (
          <button key={t.value || "all"} type="button" role="tab" className="tabBarItem" aria-selected={status === t.value} onClick={() => (setStatus(t.value), setPage(1))}>
            {t.label}
            {t.value === "PENDING" && s && s.pending > 0 ? ` (${s.pending})` : t.value === "INSIDE" && s && s.insidePasses > 0 ? ` (${s.insidePasses})` : ""}
          </button>
        ))}
      </div>

      <div className="toolbar">
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Search visitor, company, pass…" width="18rem" />
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={() => load()} disabled={loading} aria-label="Refresh">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Visitor</th>
              <th>Company</th>
              <th>Purpose</th>
              <th className="numCell">Persons</th>
              <th>Arrived</th>
              <th>Status</th>
              <th />
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={7} rows={3} />}
            {error !== null && (
              <tr>
                <td colSpan={7}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load your visitors."} onRetry={() => load()} />
                </td>
              </tr>
            )}
            {result && result.items.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <EmptyState variant={applied || tv.activeCount > 0 ? "search" : undefined} title={status === "PENDING" ? "Nobody is waiting for you" : "No visitors"} />
                </td>
              </tr>
            )}
            {result?.items.map((r) => (
              <tr key={r.id}>
                <td>
                  <div className="vpWho">
                    <VisitorAvatar url={r.photoUrl} name={r.visitorName} size={40} />
                    <div>
                      {r.visitorName}
                      <div className="hrMuted">
                        {r.passNumber}
                        {r.mobile ? ` · ${r.mobile}` : ""}
                      </div>
                    </div>
                  </div>
                </td>
                <td>{r.companyName || <span className="cellMuted">—</span>}</td>
                <td>
                  {PURPOSE_LABELS[r.purpose] ?? r.purpose}
                  {r.purposeNote && <div className="hrMuted">{r.purposeNote}</div>}
                </td>
                <td className="numCell">
                  {r.personCount}
                  {r.companions && <div className="hrMuted">{r.companions}</div>}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {fmtWhen(r.checkInAt)}
                  {r.status === "PENDING" && <div className="hrMuted">waiting {durationText(r.checkInAt, null)}</div>}
                  {r.checkOutAt && <div className="hrMuted">left {fmtWhen(r.checkOutAt)}</div>}
                </td>
                <td>
                  <VisitorStatus status={r.status} />
                  {r.decisionNote && <div className="hrMuted">Note: {r.decisionNote}</div>}
                </td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  {r.status === "PENDING" && (
                    <>
                      <button type="button" className="button buttonPrimary buttonSm" onClick={() => setActing({ row: r, action: "approve" })}>
                        <IconCheck /> Approve
                      </button>{" "}
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => setActing({ row: r, action: "reject" })}>
                        <IconClose /> Reject
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {result && result.total > 0 && <Pagination page={page} pageSize={pageSize} total={result.total} onPage={setPage} onPageSize={setPageSize} />}
      </div>

      {acting && (
        <VisitorActionDialog
          row={acting.row}
          action={acting.action}
          actor="host"
          onClose={() => setActing(null)}
          onDone={() => {
            setActing(null);
            load();
          }}
        />
      )}
    </>
  );
}
