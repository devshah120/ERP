"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import PageHeader from "@/components/ui/PageHeader";
import { EmptyState, ErrorState, SkeletonBlock, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import SearchSelect from "@/components/resource/SearchSelect";
import { useAuth } from "@/app/(app)/AuthProvider";
import { IconMinus, IconPlus, IconRefresh, IconHome, IconUsers, IconClose } from "@/components/icons";
import { CONTRACT_STATUS_LABELS, SKILL_LABELS } from "@/lib/resources/ui/hrRegistry";

interface ContractorNode {
  id: string;
  code: string;
  name: string;
  firmName: string;
  phone: string;
  contractStatus: string;
  supervisor: string;
  workLocation: string;
  workerCount: number;
  managerId: string | null;
}

/** An active worker as the tree draws it: a card under each contractor they work for. */
interface TreeWorker {
  id: string;
  code: string;
  name: string;
  skillCategory: string;
  contractorIds: string[];
}

interface TreeData {
  items: ContractorNode[];
  workers: TreeWorker[];
  unassignedWorkers: number;
}

interface Worker {
  id: string;
  code: string;
  name: string;
  phone: string;
  emergencyPhone: string;
  skillCategory: string;
  otherContractors: number;
}

const ZOOMS = [0.5, 0.65, 0.8, 0.9, 1, 1.15, 1.3];
/** Worker cards shown under a contractor before "+N more", so a big gang doesn't stretch the tree for screens. */
const WORKERS_SHOWN = 12;
const AVATAR_TONES = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function tone(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

/** Contractor Tree: every contractor under the main contractor it works for, with its workers as cards beneath it. */
export default function ContractorTreePage() {
  const { hasPermission } = useAuth();
  const [data, setData] = useState<TreeData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(4);
  const [picked, setPicked] = useState("");
  const [highlight, setHighlight] = useState<string | null>(null);
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** Contractors whose whole gang is shown, past WORKERS_SHOWN. */
  const [showAll, setShowAll] = useState<Set<string>>(new Set());
  const [workers, setWorkers] = useState<Worker[] | null>(null);
  const [workersError, setWorkersError] = useState<unknown>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const canSeeWorkers = hasPermission("hr-contract-workers.view");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<TreeData>("/api/hr/contract-labour/tree");
      setData(res);
      setExpanded(new Set(res.items.filter((n) => !n.managerId).map((n) => n.id)));
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWorkers(null);
    setWorkersError(null);
    apiFetch<{ workers: Worker[] }>(`/api/hr/contract-labour/workers?contractorId=${selected}`)
      .then((r) => {
        if (!cancelled) setWorkers(r.workers);
      })
      .catch((err) => {
        if (!cancelled) setWorkersError(err);
      });
    requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const { byId, children, roots, totals, workersOf } = useMemo(() => {
    const items = data?.items ?? [];
    const workersOf = new Map<string, TreeWorker[]>();
    for (const w of data?.workers ?? []) for (const c of w.contractorIds) workersOf.set(c, [...(workersOf.get(c) ?? []), w]);
    const byId = new Map(items.map((n) => [n.id, n]));
    const children = new Map<string, ContractorNode[]>();
    for (const n of items) if (n.managerId) children.set(n.managerId, [...(children.get(n.managerId) ?? []), n]);
    // Workers in each contractor's whole branch (a worker under two contractors counts in each).
    const totals = new Map<string, number>();
    const count = (id: string): number => {
      if (totals.has(id)) return totals.get(id)!;
      const t = (byId.get(id)?.workerCount ?? 0) + (children.get(id) ?? []).reduce((s, c) => s + count(c.id), 0);
      totals.set(id, t);
      return t;
    };
    items.forEach((n) => count(n.id));
    return { byId, children, roots: items.filter((n) => !n.managerId), totals, workersOf };
  }, [data]);

  // Search finds contractors and workers; a worker under several contractors is found under the first.
  const options = useMemo(
    () => [
      ...(data?.items ?? []).map((n) => ({ value: n.id, label: n.name, detail: ["Contractor", n.firmName, n.code].filter(Boolean).join(" · ") })),
      ...(data?.workers ?? []).map((w) => ({
        value: `w:${w.contractorIds[0]}:${w.id}`,
        label: w.name,
        detail: ["Worker", w.code, byId.get(w.contractorIds[0])?.name].filter(Boolean).join(" · "),
      })),
    ],
    [data, byId]
  );

  /** Opens every contractor above the card (and its own gang, for a worker) and brings it into view. */
  const goTo = useCallback(
    (value: string) => {
      const [kind, contractorId, workerId] = value.startsWith("w:") ? value.split(":") : ["c", value, ""];
      const isWorker = kind === "w";
      setExpanded((prev) => {
        const next = new Set(prev);
        if (isWorker) next.add(contractorId);
        for (let cur = byId.get(contractorId)?.managerId; cur; cur = byId.get(cur)?.managerId) next.add(cur);
        return next;
      });
      if (isWorker) {
        const index = (workersOf.get(contractorId) ?? []).findIndex((w) => w.id === workerId);
        if (index >= WORKERS_SHOWN) setShowAll((prev) => new Set(prev).add(contractorId));
      }
      const cardId = isWorker ? `wkr-${contractorId}-${workerId}` : `ctr-${contractorId}`;
      setHighlight(cardId);
      setScrollTo(cardId);
    },
    [byId, workersOf]
  );

  useEffect(() => {
    if (!scrollTo) return;
    const raf = requestAnimationFrame(() => {
      document.getElementById(scrollTo)?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      setScrollTo(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollTo, expanded, showAll]);

  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => setHighlight(null), 2500);
    return () => clearTimeout(t);
  }, [highlight]);

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function goTop() {
    viewportRef.current?.scrollTo({ top: 0, left: Math.max(0, (viewportRef.current.scrollWidth - viewportRef.current.clientWidth) / 2), behavior: "smooth" });
  }

  function renderWorker(w: TreeWorker, contractorId: string) {
    const others = w.contractorIds.length - 1;
    return (
      <li key={w.id}>
        <div id={`wkr-${contractorId}-${w.id}`} className="orgCard orgCardWorker" data-highlight={highlight === `wkr-${contractorId}-${w.id}` || undefined}>
          <span className="orgAvatar" style={{ background: tone(w.id) }} aria-hidden>
            {initials(w.name)}
          </span>
          <div className="orgCardBody">
            {canSeeWorkers ? (
              <Link href={`/hr-contract-workers/${w.id}`} className="orgName">
                {w.name}
              </Link>
            ) : (
              <span className="orgName">{w.name}</span>
            )}
            <div className="orgLine">{[w.code, SKILL_LABELS[w.skillCategory]].filter(Boolean).join(" · ")}</div>
            <div className="orgDept">{others > 0 ? `Worker · also under ${others} other` : "Worker"}</div>
          </div>
        </div>
      </li>
    );
  }

  function renderNode(n: ContractorNode) {
    const kids = children.get(n.id) ?? [];
    const gang = workersOf.get(n.id) ?? [];
    const childCount = kids.length + gang.length;
    const open = expanded.has(n.id) && childCount > 0;
    const shown = showAll.has(n.id) ? gang : gang.slice(0, WORKERS_SHOWN);
    const hidden = gang.length - shown.length;
    const label = [
      kids.length > 0 && `${kids.length} sub-contractor${kids.length === 1 ? "" : "s"}`,
      gang.length > 0 && `${gang.length} worker${gang.length === 1 ? "" : "s"}`,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={n.id}>
        <div id={`ctr-${n.id}`} className="orgCard" data-highlight={highlight === `ctr-${n.id}` || selected === n.id || undefined}>
          <span className="orgAvatar" style={{ background: tone(n.id) }} aria-hidden>
            {initials(n.name)}
          </span>
          <div className="orgCardBody">
            <Link href={`/hr-contractors/${n.id}`} className="orgName">
              {n.name}
            </Link>
            <div className="orgLine" title={n.firmName}>
              {n.firmName || <span className="cellMuted">{n.code}</span>}
            </div>
            {n.phone && <div className="orgLine">{n.phone}</div>}
            {n.supervisor && <div className="orgLine">Supervisor: {n.supervisor}</div>}
            <div className="orgDept">
              {canSeeWorkers ? (
                <button type="button" className="textLink" onClick={() => setSelected(n.id)} title="List this contractor's workers below the tree">
                  {n.workerCount} worker{n.workerCount === 1 ? "" : "s"}
                </button>
              ) : (
                `${n.workerCount} worker${n.workerCount === 1 ? "" : "s"}`
              )}
              {n.contractStatus !== "ACTIVE" && ` · ${CONTRACT_STATUS_LABELS[n.contractStatus] ?? n.contractStatus}`}
            </div>
          </div>
          {childCount > 0 && (
            <button
              type="button"
              className="orgToggle"
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} ${n.name}'s ${label}`}
              title={`${label}${kids.length > 0 ? ` · ${totals.get(n.id)} workers in the branch` : ""}`}
              onClick={() => toggle(n.id)}
            >
              {open ? <IconMinus width={12} height={12} /> : childCount}
            </button>
          )}
        </div>
        {open && (
          <ul>
            {kids.map(renderNode)}
            {shown.map((w) => renderWorker(w, n.id))}
            {hidden > 0 && (
              <li>
                <button type="button" className="orgCard orgCardWorker orgMore" onClick={() => setShowAll((prev) => new Set(prev).add(n.id))}>
                  <span className="orgAvatar" aria-hidden>
                    +{hidden}
                  </span>
                  <span className="orgCardBody">
                    <span className="orgName">{hidden} more worker{hidden === 1 ? "" : "s"}</span>
                    <span className="orgLine">Show them all</span>
                  </span>
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const current = selected ? byId.get(selected) : undefined;

  return (
    <>
      <PageHeader title="Contractor Tree" description="Main contractors with their sub-contractors and workers beneath them. Set “Works under” on a contractor to place it, and a worker's contractors on the worker." />

      <div className="toolbar">
        <div style={{ width: "18rem" }}>
          <SearchSelect
            id="ctr-search"
            value={picked}
            options={options}
            placeholder="Search contractor or worker"
            onChange={(id) => {
              setPicked(id);
              if (id) goTo(id);
            }}
          />
        </div>
        <div className="toolbarRight">
          <button type="button" className="button buttonSecondary" onClick={goTop}>
            <IconHome /> Top
          </button>
          <button type="button" className="button buttonSecondary" onClick={() => setExpanded(new Set(data?.items.filter((n) => children.has(n.id) || workersOf.has(n.id)).map((n) => n.id)))} disabled={!data}>
            Expand all
          </button>
          <button type="button" className="button buttonSecondary" onClick={() => setExpanded(new Set())} disabled={!data}>
            Collapse all
          </button>
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the contractor tree."} onRetry={load} />}
      {!data && error === null && <SkeletonBlock height="22rem" />}
      {data && data.items.length === 0 && <EmptyState title="No contractors yet" description="Add contractors under Contract Labour → Contractors, or bulk upload them from Excel." />}

      {data && data.items.length > 0 && (
        <div className="orgFrame">
          <div className="orgZoom" role="group" aria-label="Zoom">
            <button type="button" onClick={() => setZoom((z) => Math.min(z + 1, ZOOMS.length - 1))} disabled={zoom === ZOOMS.length - 1} aria-label="Zoom in">
              <IconPlus width={16} height={16} />
            </button>
            <button type="button" onClick={() => setZoom(4)} aria-label="Reset zoom" title="Reset zoom" className="orgZoomLevel">
              {Math.round(ZOOMS[zoom] * 100)}%
            </button>
            <button type="button" onClick={() => setZoom((z) => Math.max(z - 1, 0))} disabled={zoom === 0} aria-label="Zoom out">
              <IconMinus width={16} height={16} />
            </button>
          </div>
          <div className="orgViewport" ref={viewportRef}>
            <div className="orgTree" style={{ zoom: ZOOMS[zoom] }}>
              <ul>{roots.map(renderNode)}</ul>
            </div>
          </div>
        </div>
      )}
      {data && data.unassignedWorkers > 0 && (
        <p className="hrMuted" style={{ marginTop: "0.5rem" }}>
          {data.unassignedWorkers} active worker{data.unassignedWorkers === 1 ? " is" : "s are"} under no contractor.
        </p>
      )}

      {current && (
        <div ref={panelRef} style={{ marginTop: "1rem" }}>
          <div className="toolbar">
            <strong style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem" }}>
              <IconUsers /> Workers under {current.name}
            </strong>
            <div className="toolbarRight">
              <Link href="/hr-contract-workers/new" className="button buttonSecondary">
                Add worker
              </Link>
              <button type="button" className="button buttonGhost buttonIcon" onClick={() => setSelected(null)} aria-label="Close the worker list">
                <IconClose />
              </button>
            </div>
          </div>
          <div className="tableWrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Mobile</th>
                  <th>Emergency no.</th>
                  <th>Skill</th>
                  <th>Also works for</th>
                </tr>
              </thead>
              <tbody>
                {!workers && !workersError && <SkeletonRows columns={6} rows={3} />}
                {workersError !== null && (
                  <tr>
                    <td colSpan={6}>
                      <ErrorState message={workersError instanceof ApiError ? workersError.message : "Could not load the workers."} />
                    </td>
                  </tr>
                )}
                {workers && workers.length === 0 && (
                  <tr>
                    <td colSpan={6}>
                      <EmptyState title="No active workers under this contractor" />
                    </td>
                  </tr>
                )}
                {workers?.map((w) => (
                  <tr key={w.id}>
                    <td className="cellMono">{w.code}</td>
                    <td>
                      <Link href={`/hr-contract-workers/${w.id}`} className="cellLink">
                        {w.name}
                      </Link>
                    </td>
                    <td>{w.phone || <span className="cellMuted">—</span>}</td>
                    <td>{w.emergencyPhone || <span className="cellMuted">—</span>}</td>
                    <td>{SKILL_LABELS[w.skillCategory] ?? <span className="cellMuted">—</span>}</td>
                    <td>{w.otherContractors > 0 ? `${w.otherContractors} other contractor${w.otherContractors === 1 ? "" : "s"}` : <span className="cellMuted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
