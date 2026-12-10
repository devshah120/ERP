"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Select from "@/components/ui/Select";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { IconArrowLeft, IconCopy, IconDownload, IconEdit, IconLock, IconPlus, IconRefresh, IconTrash, IconUsers, IconFactory, IconFile } from "@/components/icons";
import { CATEGORY_LABELS, DISPLAY_LABELS, type SavedReportSummary } from "@/lib/hr/customReports/types";
import { downloadReport, formatValue } from "@/components/hr/customReports/client";

/** Custom Reports dashboard: every saved report the user can open, with what can be done to each. */
export default function CustomReportsPage() {
  const router = useRouter();
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canCreate = hasPermission("hr-custom-reports.create");
  const [reports, setReports] = useState<SavedReportSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [displayType, setDisplayType] = useState("");
  const [sort, setSort] = useState("updated");
  const [tick, setTick] = useState(0);
  const [deleting, setDeleting] = useState<SavedReportSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const qs = new URLSearchParams({ ...(query.trim() ? { q: query.trim() } : {}), ...(category ? { category } : {}), ...(displayType ? { displayType } : {}), sort }).toString();
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      apiFetch<SavedReportSummary[]>(`/api/hr/custom-reports?${qs}`)
        .then((r) => !cancelled && (setReports(r), setError(null)))
        .catch((e) => !cancelled && setError(e));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [qs, tick]);

  useShortcutScope({ onNew: canCreate ? () => router.push("/hr/reports/custom/new") : undefined, onSearch: () => searchRef.current?.focus(), onRefresh: () => setTick((t) => t + 1) });

  const counts = useMemo(() => ({ total: reports?.length ?? 0, employee: reports?.filter((r) => r.category === "EMPLOYEE").length ?? 0, contractor: reports?.filter((r) => r.category === "CONTRACTOR").length ?? 0, shared: reports?.filter((r) => r.visibility === "SHARED").length ?? 0 }), [reports]);

  const duplicate = async (r: SavedReportSummary) => {
    setBusy(`dup:${r.id}`);
    try {
      const copy = await apiFetch<{ id: string; name: string }>(`/api/hr/custom-reports/${r.id}/duplicate`, { method: "POST" });
      toast.success(`Copied as "${copy.name}"`);
      router.push(`/hr/reports/custom/${copy.id}`);
    } catch (e) {
      toast.error("Could not copy the report", e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(`del:${deleting.id}`);
    try {
      await apiFetch(`/api/hr/custom-reports/${deleting.id}`, { method: "DELETE" });
      toast.success(`Report "${deleting.name}" deleted`);
      setDeleting(null);
      setTick((t) => t + 1);
    } catch (e) {
      toast.error("Could not delete the report", e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const exportOne = async (r: SavedReportSummary, format: "xlsx" | "pdf") => {
    setBusy(`${format}:${r.id}`);
    try {
      await downloadReport(`/api/hr/custom-reports/${r.id}/export?format=${format}`, null, `${r.name}.${format}`);
    } catch (e) {
      toast.error("Export failed", e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/hr/reports" className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <IconArrowLeft /> HR Reports
          </Link>
        }
        title="Custom Reports"
        count={reports?.length ?? null}
        description="Reports you and your team built from any HRMS field. Open one to change it, or generate it again with today's data."
        actions={
          canCreate && (
            <Link href="/hr/reports/custom/new" className="button buttonPrimary" title="New report (Alt + N)">
              <IconPlus /> New Custom Report
            </Link>
          )
        }
      />

      <div className="hrKpis">
        <div className="hrKpi">
          <span className="hrKpiLabel">Saved reports</span>
          <span className="hrKpiValue">{counts.total}</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Employee reports</span>
          <span className="hrKpiValue">{counts.employee}</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Contractor reports</span>
          <span className="hrKpiValue">{counts.contractor}</span>
        </div>
        <div className="hrKpi">
          <span className="hrKpiLabel">Shared with the team</span>
          <span className="hrKpiValue">{counts.shared}</span>
        </div>
      </div>

      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder="Search report…" inputRef={searchRef} width="16rem" />
        <Select className="select" style={{ width: "auto" }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          <option value="EMPLOYEE">Employee</option>
          <option value="CONTRACTOR">Contractor</option>
        </Select>
        <Select className="select" style={{ width: "auto" }} value={displayType} onChange={(e) => setDisplayType(e.target.value)} aria-label="Report type">
          <option value="">All report types</option>
          <option value="SUMMARY">Summary</option>
          <option value="DETAILED">Detailed</option>
        </Select>
        <Select className="select" style={{ width: "auto" }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="updated">Last modified first</option>
          <option value="created">Newest first</option>
          <option value="name">Name A–Z</option>
        </Select>
        <div className="toolbarRight">
          <button type="button" className="button buttonSecondary buttonIcon" onClick={() => setTick((t) => t + 1)} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>

      {error !== null && <ErrorState title="Reports unavailable" message={error instanceof ApiError ? error.message : "Could not load the reports."} onRetry={() => setTick((t) => t + 1)} />}

      {error === null && (
        <div className="tableWrap">
          <table className="table">
            <thead>
              <tr>
                <th>Report name</th>
                <th>Category</th>
                <th>Report type</th>
                <th>Columns</th>
                <th>Created by</th>
                <th>Created date</th>
                <th>Last modified</th>
                <th>Last generated</th>
                <th className="actionCell">Action</th>
              </tr>
            </thead>
            <tbody>
              {!reports && <SkeletonRows columns={9} rows={5} />}
              {reports && reports.length === 0 && (
                <tr>
                  <td colSpan={9}>
                    <EmptyState
                      icon={<IconFile />}
                      variant={query || category || displayType ? "search" : "empty"}
                      title={query || category || displayType ? "No report matches" : "No custom reports yet"}
                      description={query || category || displayType ? "Try another word, or clear the filters." : "Build your first report: pick a category, the modules and the columns you need."}
                      actions={
                        canCreate && !(query || category || displayType) ? (
                          <Link href="/hr/reports/custom/new" className="button buttonPrimary">
                            <IconPlus /> New Custom Report
                          </Link>
                        ) : undefined
                      }
                    />
                  </td>
                </tr>
              )}
              {reports?.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/hr/reports/custom/${r.id}`} className="cellLink cellPrimary">
                      {r.name}
                    </Link>
                    <div className="cellSub">
                      {r.visibility === "SHARED" ? "Shared" : (
                        <>
                          <IconLock /> Private
                        </>
                      )}
                      {r.description ? ` · ${r.description}` : ""}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${r.category === "EMPLOYEE" ? "badgeInfo" : "badgeAccent"}`}>
                      {r.category === "EMPLOYEE" ? <IconUsers /> : <IconFactory />} {CATEGORY_LABELS[r.category].replace(" Reports", "")}
                    </span>
                  </td>
                  <td>{DISPLAY_LABELS[r.displayType]}</td>
                  <td className="numCell">{r.columnCount}</td>
                  <td>{r.mine ? "You" : r.createdBy}</td>
                  <td>{formatValue(r.createdAt.slice(0, 10), "date")}</td>
                  <td>{formatValue(r.updatedAt.slice(0, 10), "date")}</td>
                  <td>{r.lastRunAt ? formatValue(r.lastRunAt.slice(0, 10), "date") : <span className="cellMuted">—</span>}</td>
                  <td className="actionCell">
                    <div className="crbRowActions">
                      <Link href={`/hr/reports/custom/${r.id}?run=1`} className="button buttonSecondary buttonSm" title="Generate again with today's data">
                        <IconRefresh /> Generate
                      </Link>
                      <Link href={`/hr/reports/custom/${r.id}`} className="iconButton" title={r.canEdit ? "View / edit" : "View"} aria-label={r.canEdit ? `Edit ${r.name}` : `View ${r.name}`}>
                        <IconEdit />
                      </Link>
                      <button type="button" className="iconButton" title="Export to Excel" aria-label={`Export ${r.name} to Excel`} disabled={busy !== null} onClick={() => exportOne(r, "xlsx")}>
                        {busy === `xlsx:${r.id}` ? <span className="spinner" /> : <IconDownload />}
                      </button>
                      <button type="button" className="iconButton crbPdfBtn" title="Export to PDF" aria-label={`Export ${r.name} to PDF`} disabled={busy !== null} onClick={() => exportOne(r, "pdf")}>
                        {busy === `pdf:${r.id}` ? <span className="spinner" /> : "PDF"}
                      </button>
                      {canCreate && (
                        <button type="button" className="iconButton" title="Duplicate" aria-label={`Duplicate ${r.name}`} disabled={busy !== null} onClick={() => duplicate(r)}>
                          {busy === `dup:${r.id}` ? <span className="spinner" /> : <IconCopy />}
                        </button>
                      )}
                      {r.canDelete && (
                        <button type="button" className="iconButton rowActionDanger" title="Delete" aria-label={`Delete ${r.name}`} disabled={busy !== null} onClick={() => setDeleting(r)}>
                          <IconTrash />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          message={deleting.visibility === "SHARED" ? "The report is shared, so it disappears for everyone. The data it reports on is not touched." : "Only the saved report is removed; the data it reports on is not touched."}
          confirmLabel="Delete report"
          busy={busy === `del:${deleting.id}`}
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
