"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { IconRefresh } from "@/components/icons";

interface Row {
  id: string;
  kind: "DELETE" | "UPDATE";
  type: string;
  code: string;
  name: string;
  by: string;
  at: string;
  alsoRestores: number;
  changes: { field: string; from: string; to: string }[];
}
interface Result {
  items: Row[];
  total: number;
  page: number;
  pageSize: number;
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const words = (field: string) => field.replace(/Id(s)?$/, "$1").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

/** Recover: restore deleted records, or go back to an earlier version of an edited one. */
export default function RecoverPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const [kind, setKind] = useState<"DELETE" | "UPDATE">("DELETE");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [picked, setPicked] = useState<Row | null>(null);
  const [newCode, setNewCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const canRestore = hasPermission("recover.restore");

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = new URLSearchParams({ kind, query, page: String(page) });
      setResult(await apiFetch<Result>(`/api/recover?${qs.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [kind, query, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  useShortcutScope({ onSearch: () => searchRef.current?.focus(), onRefresh: load });

  function open(row: Row) {
    setPicked(row);
    setNewCode("");
    setNeedsCode(false);
    setDialogError(null);
  }

  async function restore() {
    if (!picked) return;
    setBusy(true);
    setDialogError(null);
    try {
      const res = await apiFetch<{ restored: number; label: string }>(`/api/recover/${picked.id}`, { method: "POST", body: JSON.stringify(newCode ? { newCode } : {}) });
      toast.success(`${res.label} restored`);
      setPicked(null);
      load();
    } catch (err) {
      if (err instanceof ApiError && err.code === "CODE_TAKEN") setNeedsCode(true);
      setDialogError(err instanceof ApiError ? err.message : "Could not restore");
    } finally {
      setBusy(false);
    }
  }

  if (!hasPermission("recover.view") || isForbidden(error)) return <AccessDenied detail="Recover is for the workspace owner." />;

  return (
    <>
      <PageHeader title="Recover" description="Restore records deleted by mistake, or go back to how a record was before an edit. Nothing here is removed automatically." />
      <div className="tabBar" role="tablist">
        {(["DELETE", "UPDATE"] as const).map((k) => (
          <button key={k} type="button" role="tab" className="tabBarItem" aria-selected={kind === k} onClick={() => (setKind(k), setPage(1), setResult(null))}>
            {k === "DELETE" ? "Deleted" : "Edited"}
          </button>
        ))}
      </div>
      <div className="toolbar">
        <SearchBox inputRef={searchRef} value={query} onChange={(v) => (setQuery(v), setPage(1))} placeholder="Search by name, code or type…" width="18rem" />
        <div className="toolbarRight">
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>
      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              <th>Type</th>
              <th>Record</th>
              <th>{kind === "DELETE" ? "Goes with it" : "Changed"}</th>
              <th>{kind === "DELETE" ? "Deleted by" : "Edited by"}</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!result && !error && <SkeletonRows columns={6} rows={5} />}
            {error !== null && (
              <tr>
                <td colSpan={6}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load."} onRetry={load} />
                </td>
              </tr>
            )}
            {result && result.items.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <EmptyState title="Nothing to recover" description="Deletes and edits made from now on appear here." />
                </td>
              </tr>
            )}
            {result?.items.map((r) => (
              <tr key={r.id}>
                <td>{r.type}</td>
                <td>
                  <strong>{r.name || r.code || "—"}</strong>
                  {r.name && r.code && <div className="hrMuted">{r.code}</div>}
                </td>
                <td>{r.kind === "DELETE" ? (r.alsoRestores ? `${r.alsoRestores} linked record(s)` : "—") : r.changes.map((c) => words(c.field)).join(", ") || "—"}</td>
                <td>{r.by || "—"}</td>
                <td>{when(r.at)}</td>
                <td style={{ textAlign: "right" }}>
                  {canRestore && (
                    <button type="button" className="button buttonSecondary buttonSm" onClick={() => open(r)}>
                      Restore
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result && result.total > result.pageSize && <Pagination page={result.page} pageSize={result.pageSize} total={result.total} onPage={setPage} onPageSize={() => {}} />}

      {picked && (
        <Modal
          title={picked.kind === "DELETE" ? `Restore ${picked.type.toLowerCase()}?` : "Go back to the earlier version?"}
          onClose={() => setPicked(null)}
          saveKey={false}
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setPicked(null)}>
                Cancel
              </button>
              <button type="button" className="button buttonPrimary" onClick={restore} disabled={busy || (needsCode && !newCode.trim())}>
                {busy && <span className="spinner" />} Restore
              </button>
            </>
          }
        >
          {dialogError && (
            <div className="banner bannerError" role="alert" style={{ marginBottom: "0.75rem" }}>
              <span>{dialogError}</span>
            </div>
          )}
          <p>
            <strong>{picked.name || picked.code}</strong>
            {picked.kind === "DELETE" && picked.alsoRestores > 0 && ` — ${picked.alsoRestores} linked record(s) are restored with it.`}
          </p>
          {picked.changes.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Goes back to</th>
                  <th>Now</th>
                </tr>
              </thead>
              <tbody>
                {picked.changes.map((c) => (
                  <tr key={c.field}>
                    <td>{words(c.field)}</td>
                    <td>{c.from}</td>
                    <td>{c.to}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {needsCode && (
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <label htmlFor="rc-code">New code</label>
              <input id="rc-code" className="input" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
