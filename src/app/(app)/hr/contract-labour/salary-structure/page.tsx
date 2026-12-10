"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import FilterDropdown from "@/components/ui/FilterDropdown";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { formatMoney } from "@/lib/format/number";

interface StructureInfo {
  id: string;
  code: string;
  name: string;
  active: boolean;
  lines: string;
  count: number;
}

interface Data {
  items: { id: string; code: string; name: string; firm: string; location: string; dailyWage: string; salaryStructureId: string | null }[];
  total: number;
  structures: StructureInfo[];
  withoutStructure: number;
}

/**
 * Assign Salary Structure to Contractors: put labour contractors on a salary structure in bulk. Labour
 * payroll splits their workers' day wages into its heads (basic, DA, HRA…) on the wage sheet.
 */
export default function AssignContractorStructurePage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignTo, setAssignTo] = useState("");
  const [saving, setSaving] = useState(false);
  const canAssign = hasPermission("hr-contractor-salary-structure.edit");
  const apiPath = "/api/hr/contract-labour/salary-structure";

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
      if (filter) p.set("structure", filter);
      setData(await apiFetch<Data>(`${apiPath}?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [page, pageSize, applied, filter]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const byId = useMemo(() => new Map((data?.structures ?? []).map((s) => [s.id, s])), [data]);
  const pageIds = data?.items.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function assign() {
    if (selected.size === 0 || !assignTo) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ updated: number; structure: string | null }>(apiPath, {
        method: "PUT",
        body: JSON.stringify({ ids: [...selected], salaryStructureId: assignTo === "none" ? null : assignTo }),
      });
      if (!notifyHeld(toast, res)) {
        toast.success(
          `${selected.size} contractor${selected.size === 1 ? "" : "s"} ${res.structure ? `now on ${res.structure}` : "no longer on a salary structure"}`,
          "Recalculate any draft labour payroll of theirs to split the wages again."
        );
      }
      setSelected(new Set());
      setAssignTo("");
      await load();
    } catch (err) {
      toast.error("Could not assign", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const cols = canAssign ? 6 : 5;
  const filtered = Boolean(applied || filter);

  return (
    <>
      <PageHeader
        title="Assign salary structure to contractors"
        description="Choose each contractor's salary structure. Labour payroll splits their workers' day wages into its heads (basic, DA, HRA…) on the wage sheet; overtime and incentive stay as they are. Without one, wages are not split."
        actions={
          <>
            <Link href="/hr-salary-structures" className="button buttonSecondary">
              Salary structures
            </Link>
            <Link href="/hr/contract-labour/payroll" className="button buttonSecondary">
              Labour payroll
            </Link>
          </>
        }
      />

      {data && data.structures.length === 0 && (
        <div className="banner bannerInfo" style={{ marginBottom: "1rem" }}>
          <span>
            No salary structures yet. <Link href="/hr-salary-structures/new" className="textLink">Create one</Link> (e.g. “Labour: Basic 60% · DA balance”), then assign contractors here.
          </span>
        </div>
      )}

      {data && data.structures.length > 0 && (
        <div className="hcSummary">
          {data.structures.map((s) => (
            <button key={s.id} type="button" className="hcChip" data-active={filter === s.id || undefined} onClick={() => (setFilter(filter === s.id ? "" : s.id), setPage(1))} title={s.lines}>
              <strong>{s.name}</strong>
              {!s.active && <span className="badge badgeNeutral">Inactive</span>}
              <span className="hrMuted">
                {s.code} · {s.count} contractor{s.count === 1 ? "" : "s"}
              </span>
            </button>
          ))}
          <button type="button" className="hcChip" data-active={filter === "none" || undefined} onClick={() => (setFilter(filter === "none" ? "" : "none"), setPage(1))}>
            <strong>No structure</strong>
            <span className="hrMuted">{data.withoutStructure} not split</span>
          </button>
        </div>
      )}

      <section className="dirFilters">
        <div className="dirFilterRow">
          <FilterDropdown
            label="Salary structure"
            value={filter}
            onChange={(v) => (setFilter(v), setPage(1))}
            options={[...(data?.structures ?? []).map((s) => ({ value: s.id, label: `${s.name}${s.active ? "" : " · inactive"}` })), { value: "none", label: "No structure" }]}
          />
          <div className="dirSearch">
            <SearchBox value={query} onChange={setQuery} placeholder="Search name, code, firm, site…" width="100%" />
          </div>
        </div>
        {canAssign && (
          <div className="dirFilterFoot">
            <span className="hrMuted">{selected.size > 0 ? `${selected.size} selected` : "Select contractors to assign"}</span>
            <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <Select className="select" style={{ width: "auto", minWidth: "14rem" }} value={assignTo} onChange={(e) => setAssignTo(e.target.value)} aria-label="Assign to" disabled={selected.size === 0 || saving}>
                <option value="">Assign to…</option>
                {(data?.structures ?? [])
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                <option value="none">No structure (don&apos;t split wages)</option>
              </Select>
              <button type="button" data-save className="button buttonPrimary" onClick={assign} disabled={saving || selected.size === 0 || !assignTo}>
                {saving && <span className="spinner" />} Assign
              </button>
              {selected.size > 0 && (
                <button type="button" className="button buttonGhost buttonSm" onClick={() => setSelected(new Set())} disabled={saving}>
                  Clear
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              {canAssign && (
                <th style={{ width: "2.5rem" }}>
                  <input
                    type="checkbox"
                    aria-label="Select every contractor on this page"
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
              )}
              <th>Contractor</th>
              <th>Firm</th>
              <th>Location</th>
              <th className="numCell">Day wage</th>
              <th>Salary structure</th>
            </tr>
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={cols} rows={6} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load contractors."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.items.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState variant={filtered ? "search" : undefined} title={filtered ? "No contractor matches these filters" : "No contractors yet"} />
                </td>
              </tr>
            )}
            {data?.items.map((r) => {
              const s = r.salaryStructureId ? byId.get(r.salaryStructureId) : undefined;
              return (
                <tr key={r.id} data-selected={selected.has(r.id) || undefined}>
                  {canAssign && (
                    <td>
                      <input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                  )}
                  <td>
                    <Link href={`/hr-contractors/${r.id}`} className="cellLink">
                      {r.name}
                    </Link>
                    <div className="hrMuted cellMono">{r.code}</div>
                  </td>
                  <td>{r.firm || <span className="cellMuted">—</span>}</td>
                  <td>{r.location || <span className="cellMuted">—</span>}</td>
                  <td className="numCell">{formatMoney(r.dailyWage)}</td>
                  <td>
                    {r.salaryStructureId ? (
                      s ? (
                        <>
                          {s.name}
                          <div className="hrMuted">{s.lines}</div>
                        </>
                      ) : (
                        "(removed)"
                      )
                    ) : (
                      <span className="cellMuted">Not split</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {data && data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
      </div>
    </>
  );
}
