"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { IconSearch, IconDownload, IconRefresh, IconCheck, IconAlertCircle } from "@/components/icons";
import { saFetch, qs } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, Badge, SkeletonRows, Empty, ErrorState, Pager, Dialog, useLoad, useDebounced } from "../_components/ui";
import { fmtDateTime, actionLabel } from "../_components/format";

interface Entry {
  id: string;
  actorId: string | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | null;
  targetLabel: string | null;
  businessId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  userAgent: string | null;
  success: boolean;
  message: string | null;
  createdAt: string;
}

const KEYS = ["q", "action", "businessId", "actorId", "success", "from", "to", "page"] as const;

export default function AuditLogsPage() {
  return (
    <Suspense>
      <AuditLogs />
    </Suspense>
  );
}

function AuditLogs() {
  const { can } = useMe();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const f = Object.fromEntries(KEYS.map((k) => [k, sp.get(k) ?? ""]).filter(([, v]) => v)) as Partial<Record<(typeof KEYS)[number], string>>;
  const [search, setSearch] = useState(f.q ?? "");
  const dq = useDebounced(search);
  const [open, setOpen] = useState<Entry | null>(null);

  function setF(patch: Partial<typeof f>) {
    const next = { ...f, ...patch };
    if (!("page" in patch)) delete next.page;
    router.replace(`${pathname}${qs(next)}`, { scroll: false });
  }
  useEffect(() => {
    if ((f.q ?? "") !== dq) setF({ q: dq });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);

  const key = sp.toString();
  const { data, error, loading, reload } = useLoad(
    () => saFetch<{ items: Entry[]; total: number; page: number; limit: number; actions?: string[] }>(`/api/superadmin/audit-logs?${key}${key ? "&" : ""}withActions=1`),
    [key]
  );
  const exportParams = { ...f };
  delete exportParams.page;

  if (!can("audit.view")) {
    return (
      <Card>
        <Empty title="The audit log isn't part of your role" />
      </Card>
    );
  }

  return (
    <>
      <PageHead
        title="Audit log"
        description="Every change made in this console: who, what, before and after, from where. Entries can't be edited or deleted."
        actions={
          can("audit.export") ? (
            <a className="paBtn" href={`/api/superadmin/audit-logs/export${qs(exportParams)}`} download>
              <IconDownload /> Export CSV
            </a>
          ) : undefined
        }
      />
      <Card flush>
        <div className="paToolbar">
          <div className="paSearchField">
            <IconSearch />
            <input className="paInput" type="search" placeholder="Administrator, action, target or ID" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the log" />
          </div>
          <select className="paSelect" style={{ width: "auto", maxWidth: 240 }} value={f.action ?? ""} onChange={(e) => setF({ action: e.target.value })} aria-label="Action">
            <option value="">All actions</option>
            {[...new Set((data?.actions ?? []).map((a) => a.split(".")[0]))].map((g) => (
              <option key={`${g}.`} value={`${g}.`}>
                All {g} actions
              </option>
            ))}
            {(data?.actions ?? []).map((a) => (
              <option key={a} value={a}>
                {actionLabel(a)}
              </option>
            ))}
          </select>
          <select className="paSelect" style={{ width: "auto" }} value={f.success ?? ""} onChange={(e) => setF({ success: e.target.value })} aria-label="Result">
            <option value="">Any result</option>
            <option value="1">Succeeded</option>
            <option value="0">Failed</option>
          </select>
          <input type="date" className="paInput" style={{ width: 150 }} value={f.from ?? ""} onChange={(e) => setF({ from: e.target.value })} aria-label="From" />
          <input type="date" className="paInput" style={{ width: 150 }} value={f.to ?? ""} onChange={(e) => setF({ to: e.target.value })} aria-label="To" />
          {(f.businessId || f.actorId) && (
            <button type="button" className="paChip" aria-pressed="true" onClick={() => setF({ businessId: "", actorId: "" })}>
              {f.businessId ? "One organization" : "One administrator"} ✕
            </button>
          )}
          <div className="paTopSpacer" />
          <button type="button" className="paIconBtn" onClick={reload} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
        <div className="paTableWrap">
          <table className="paTable">
            <thead>
              <tr>
                <th>When</th>
                <th>Administrator</th>
                <th>Action</th>
                <th>Target</th>
                <th>Result</th>
                <th>IP address</th>
              </tr>
            </thead>
            {loading && !data ? (
              <SkeletonRows rows={10} cols={6} />
            ) : (
              <tbody>
                {data?.items.map((e) => (
                  <tr key={e.id} data-href onClick={() => setOpen(e)}>
                    <td className="num">{fmtDateTime(e.createdAt)}</td>
                    <td>
                      <div>{e.actorEmail}</div>
                      <div className="paCellSub">{e.actorRole}</div>
                    </td>
                    <td>
                      <button type="button" className="paCellTitle" style={{ border: 0, background: "none", padding: 0, cursor: "pointer", font: "inherit", textAlign: "left" }} onClick={() => setOpen(e)}>
                        {actionLabel(e.action)}
                      </button>
                      <div className="paCellSub paMono">{e.action}</div>
                    </td>
                    <td>
                      {e.businessId ? <Link href={`/superadmin/companies/${e.businessId}`} onClick={(ev) => ev.stopPropagation()}>{e.targetLabel ?? e.businessId}</Link> : (e.targetLabel ?? "—")}
                      <div className="paCellSub">{e.targetType}</div>
                    </td>
                    <td>{e.success ? <Badge kind="ok">Succeeded</Badge> : <Badge kind="bad">Failed</Badge>}</td>
                    <td className="paMono">{e.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
        {error && <ErrorState message={error} onRetry={reload} />}
        {data && data.items.length === 0 && <Empty title="No entries match" />}
        {data && data.total > 0 && <Pager page={data.page} limit={data.limit} total={data.total} onPage={(p) => setF({ page: String(p) })} />}
      </Card>

      {open && (
        <Dialog drawer width={600} title={actionLabel(open.action)} description={fmtDateTime(open.createdAt)} onClose={() => setOpen(null)}>
          <div className="paStack">
            <dl className="paDl">
              <dt>Result</dt>
              <dd className="paRow">
                {open.success ? <IconCheck style={{ width: 16, color: "var(--pa-ok)" }} /> : <IconAlertCircle style={{ width: 16, color: "var(--pa-bad)" }} />}
                {open.success ? "Succeeded" : "Failed"}
              </dd>
              <dt>Administrator</dt>
              <dd>
                {open.actorEmail} <span className="paCellSub">{open.actorRole}</span>
              </dd>
              <dt>Action</dt>
              <dd className="paMono">{open.action}</dd>
              <dt>Target</dt>
              <dd>
                {open.targetLabel ?? "—"} <span className="paCellSub">({open.targetType}{open.targetId ? ` ${open.targetId}` : ""})</span>
              </dd>
              {open.message && (
                <>
                  <dt>Note</dt>
                  <dd>{open.message}</dd>
                </>
              )}
              <dt>IP address</dt>
              <dd className="paMono">{open.ip ?? "—"}</dd>
              <dt>Device</dt>
              <dd className="paCellSub">{open.userAgent ?? "—"}</dd>
              <dt>Entry ID</dt>
              <dd className="paMono">{open.id}</dd>
            </dl>
            <div className="paGrid paGrid2">
              <div>
                <div className="paLabel" style={{ marginBottom: 6 }}>
                  Before
                </div>
                <pre className="paCodes paMono" style={{ display: "block", whiteSpace: "pre-wrap", fontSize: 12, margin: 0 }}>
                  {open.before ? JSON.stringify(open.before, null, 2) : "—"}
                </pre>
              </div>
              <div>
                <div className="paLabel" style={{ marginBottom: 6 }}>
                  After
                </div>
                <pre className="paCodes paMono" style={{ display: "block", whiteSpace: "pre-wrap", fontSize: 12, margin: 0 }}>
                  {open.after ? JSON.stringify(open.after, null, 2) : "—"}
                </pre>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
