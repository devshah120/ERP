"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, TableTools, useServerTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { Kpi, downloadHref } from "@/components/hr/HrKit";
import { PURPOSE_LABELS, VisitorAvatar, VisitorStatus, durationText, fmtWhen, type VisitorPassRow, type VisitorSummary } from "@/components/hr/visitors/VisitorKit";
import VisitorActionDialog, { type VisitorAction } from "@/components/hr/visitors/VisitorActionDialog";
import { IconCheck, IconClose, IconDownload, IconEye, IconLogout, IconPlus, IconRefresh } from "@/components/icons";

type Result = { items: VisitorPassRow[]; total: number; summary: VisitorSummary };

const TABS = [
  { value: "PENDING", label: "Waiting for host" },
  { value: "INSIDE", label: "Inside" },
  { value: "", label: "All" },
  { value: "CHECKED_OUT", label: "Checked out" },
  { value: "REJECTED", label: "Rejected" },
  { value: "CANCELLED", label: "Cancelled" },
];

/** Refresh while the desk watches for hosts' answers. */
const POLL_MS = 20_000;

/** The security desk's visitor register: who is waiting, who is inside, and the day's history. */
export default function VisitorPassesPage() {
  const router = useRouter();
  const { hasPermission } = useAuth();
  const canCreate = hasPermission("hr-visitors.create");
  const canApprove = hasPermission("hr-visitors.approve");
  const canCheckout = hasPermission("hr-visitors.checkout");
  const canCancel = hasPermission("hr-visitors.cancel");

  const [status, setStatus] = useState("PENDING");
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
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
    "hr-visitor-passes",
    [
      { key: "passNumber", label: "Pass", server: true },
      { key: "visitorName", label: "Visitor", server: true },
      { key: "companyName", label: "Company", server: true },
      { key: "host", label: "Whom to meet", server: true },
      { key: "purpose", label: "Purpose", server: true },
      { key: "personCount", label: "Persons", type: "number", server: true },
      { key: "checkInAt", label: "Check in", type: "date", server: true },
      { key: "checkOutAt", label: "Check out", type: "date", server: true },
      { key: "status", label: "Status" },
      { key: "actions", label: "Actions", fixed: true },
    ],
    () => setPage(1)
  );
  const columnFilters = tv.params;

  const params = useCallback(() => {
    const p: Record<string, string> = { ...columnFilters };
    if (status) p.status = status;
    if (applied) p.query = applied;
    if (from) p.from = from;
    if (to) p.to = to;
    return p;
  }, [columnFilters, status, applied, from, to]);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      setError(null);
      try {
        const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), ...params() });
        setResult(await apiFetch<Result>(`/api/hr/visitors?${p.toString()}`, undefined, { background }));
      } catch (err) {
        if (!background) setError(err);
      } finally {
        if (!background) setLoading(false);
      }
    },
    [page, pageSize, params]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load(true);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useShortcutScope({
    onSearch: () => searchRef.current?.focus(),
    onRefresh: () => load(),
    onNew: canCreate ? () => router.push("/hr/visitors/new") : undefined,
  });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const s = result?.summary;
  const act = (row: VisitorPassRow, action: VisitorAction) => setActing({ row, action });

  return (
    <>
      <PageHeader
        title="Visitor passes"
        description="Visitors recorded at the gate. A pass waits for the employee being met to approve it; let the visitor in once it is approved, and check them out when they leave."
        actions={
          <>
            <a href={downloadHref("/api/hr/visitors", { ...params(), columns: tv.columnsParam }, "xlsx")} className="button buttonSecondary">
              <IconDownload /> Excel
            </a>
            {canCreate && (
              <Link href="/hr/visitors/new" className="button buttonPrimary">
                <IconPlus /> New visitor
              </Link>
            )}
          </>
        }
      />

      <div className="hrKpis">
        <Kpi label="Waiting for host" value={s?.pending ?? "—"} sub={s && s.pending > 0 ? "Not yet let in" : "Nobody waiting"} />
        <Kpi label="Inside now" value={s?.insidePersons ?? "—"} sub={s ? `${s.insidePasses} pass(es)` : undefined} />
        <Kpi label="Visitors today" value={s?.todayPersons ?? "—"} sub={s ? `${s.todayPasses} pass(es)` : undefined} />
        <Kpi label="Checked out today" value={s?.checkedOutToday ?? "—"} />
      </div>

      <div className="tabBar" role="tablist" aria-label="Status">
        {TABS.map((t) => (
          <button key={t.value || "all"} type="button" role="tab" className="tabBarItem" aria-selected={status === t.value} onClick={() => (setStatus(t.value), setPage(1))}>
            {t.label}
            {t.value === "PENDING" && s && s.pending > 0 ? ` (${s.pending})` : t.value === "INSIDE" && s && s.insidePasses > 0 ? ` (${s.insidePasses})` : ""}
          </button>
        ))}
      </div>

      <div className="toolbar">
        <SearchBox inputRef={searchRef} value={query} onChange={setQuery} placeholder="Search name, mobile, company, host, pass, vehicle…" width="22rem" />
        <label className="hrMuted" htmlFor="vp-from">
          Check-in
        </label>
        <input id="vp-from" className="input" type="date" style={{ width: "auto" }} value={from} onChange={(e) => (setFrom(e.target.value), setPage(1))} aria-label="From" />
        <span className="hrMuted">to</span>
        <input className="input" type="date" style={{ width: "auto" }} value={to} onChange={(e) => (setTo(e.target.value), setPage(1))} aria-label="To" />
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
              <th>Pass</th>
              <th>Visitor</th>
              <th>Company</th>
              <th>Whom to meet</th>
              <th>Purpose</th>
              <th className="numCell">Persons</th>
              <th>Check in</th>
              <th>Check out</th>
              <th>Status</th>
              <th />
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={10} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={10}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load visitors."} onRetry={() => load()} />
                </td>
              </tr>
            )}
            {result && result.items.length === 0 && (
              <tr>
                <td colSpan={10}>
                  <EmptyState
                    variant={applied || from || to || tv.activeCount > 0 ? "search" : undefined}
                    title={status === "PENDING" ? "Nobody is waiting" : status === "INSIDE" ? "No visitors inside" : "No visitors"}
                    description={canCreate && status === "PENDING" ? "Record a visitor with New visitor; the pass goes to the person they came to meet." : undefined}
                  />
                </td>
              </tr>
            )}
            {result?.items.map((r) => (
              <tr key={r.id}>
                <td className="cellMono">
                  <Link href={`/hr/visitors/${r.id}`} className="cellLink">
                    {r.passNumber}
                  </Link>
                </td>
                <td>
                  <div className="vpWho">
                    <VisitorAvatar url={r.photoUrl} name={r.visitorName} size={34} />
                    <div>
                      {r.visitorName}
                      <div className="hrMuted">{r.mobile || "—"}</div>
                    </div>
                  </div>
                </td>
                <td>
                  {r.companyName || <span className="cellMuted">—</span>}
                  {r.vehicleNumber && <div className="hrMuted">{r.vehicleNumber}</div>}
                </td>
                <td>
                  {r.hostName}
                  <div className="hrMuted">{[r.hostCode, r.hostDepartment].filter(Boolean).join(" · ")}</div>
                </td>
                <td>
                  {PURPOSE_LABELS[r.purpose] ?? r.purpose}
                  {r.purposeNote && <div className="hrMuted">{r.purposeNote}</div>}
                </td>
                <td className="numCell">{r.personCount}</td>
                <td style={{ whiteSpace: "nowrap" }}>{fmtWhen(r.checkInAt)}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {r.checkOutAt ? (
                    <>
                      {fmtWhen(r.checkOutAt)}
                      <div className="hrMuted">{durationText(r.checkInAt, r.checkOutAt)} inside</div>
                    </>
                  ) : r.status === "APPROVED" ? (
                    <span className={r.overstayed ? "vpOverstay" : "hrMuted"}>{r.overstayed ? "Past expected out" : `Inside ${durationText(r.checkInAt, null)}`}</span>
                  ) : (
                    <span className="cellMuted">—</span>
                  )}
                </td>
                <td>
                  <VisitorStatus status={r.status} />
                  {r.decidedByName && (r.status === "APPROVED" || r.status === "REJECTED" || r.status === "CHECKED_OUT") && (
                    <div className="hrMuted">
                      by {r.decidedByName}
                      {r.decidedAs === "DESK" ? " (desk)" : ""}
                    </div>
                  )}
                </td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  {r.status === "PENDING" && canApprove && (
                    <>
                      <button type="button" className="button buttonSecondary buttonSm" onClick={() => act(r, "approve")} title="Approve for the host">
                        <IconCheck /> Approve
                      </button>{" "}
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => act(r, "reject")}>
                        <IconClose /> Reject
                      </button>{" "}
                    </>
                  )}
                  {r.status === "PENDING" && canCancel && !canApprove && (
                    <>
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => act(r, "cancel")}>
                        Cancel
                      </button>{" "}
                    </>
                  )}
                  {r.status === "APPROVED" && canCheckout && (
                    <>
                      <button type="button" className="button buttonSecondary buttonSm" onClick={() => act(r, "checkout")}>
                        <IconLogout /> Check out
                      </button>{" "}
                    </>
                  )}
                  <Link href={`/hr/visitors/${r.id}`} className="button buttonGhost buttonSm buttonIcon" aria-label={`Open ${r.passNumber}`}>
                    <IconEye />
                  </Link>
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
          actor="desk"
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
