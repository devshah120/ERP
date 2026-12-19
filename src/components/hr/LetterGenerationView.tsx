"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import Pagination from "@/components/ui/Pagination";
import Modal from "@/components/ui/Modal";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { fmtDate, todayKey } from "@/components/hr/HrKit";
import LetterSheet, { type LetterPage } from "@/components/hr/LetterSheet";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_STATUS_LABELS } from "@/lib/resources/ui/hrRegistry";
import { LETTER_TYPES, LETTER_TYPE_LABELS, LETTER_TYPE_RULES, LETTER_DATE_BASIS_LABELS, type LetterType } from "@/lib/hr/letterFields";

interface Named {
  id: string;
  name: string;
}
interface Options {
  templates: { id: string; code: string; name: string; letterType: LetterType }[];
  departments: Named[];
  designations: Named[];
  grades: Named[];
  branches: Named[];
}
interface Candidate {
  id: string;
  code: string;
  name: string;
  department: string;
  designation: string;
  location: string;
  employmentStatus: string;
  basisDate: string | null;
  issued: { count: number; letterNo: string; letterDate: string } | null;
}
interface Candidates {
  template: { id: string; code: string; name: string; letterType: LetterType; dateBasis: keyof typeof LETTER_DATE_BASIS_LABELS };
  items: Candidate[];
  total: number;
}

const BLANK = { letterType: "", templateId: "", query: "", fromDate: "", toDate: "", branchId: "", departmentId: "", designationId: "", gradeId: "", employmentType: "" };
type Filters = typeof BLANK;

/** Letter Generation: pick a template, find the employees it applies to, preview, and issue their letters. */
export default function LetterGenerationView() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const canGenerate = hasPermission("hr-letter-generation.generate");
  const [options, setOptions] = useState<Options | null>(null);
  const [form, setForm] = useState<Filters>(BLANK);
  const [applied, setApplied] = useState<Filters | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [data, setData] = useState<Candidates | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [letterDate, setLetterDate] = useState(todayKey());
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<(LetterPage & { employeeName: string }) | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ ids: string[]; letterNos: string[]; template: string } | null>(null);

  useEffect(() => {
    apiFetch<Options>("/api/hr/letters/options")
      .then(setOptions)
      .catch((err) => setError(err));
  }, []);

  const set = (k: keyof Filters, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const templates = useMemo(() => (options?.templates ?? []).filter((t) => !form.letterType || t.letterType === form.letterType), [options, form.letterType]);
  const chosen = options?.templates.find((t) => t.id === form.templateId);
  const basis = chosen ? LETTER_TYPE_RULES[chosen.letterType].date : null;
  const basisLabel = basis ? LETTER_DATE_BASIS_LABELS[basis] : null;

  const load = useCallback(async () => {
    if (!applied) return;
    setError(null);
    setLoading(true);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      for (const [k, v] of Object.entries(applied)) if (v && k !== "letterType") p.set(k, v);
      setData(await apiFetch<Candidates>(`/api/hr/letters/candidates?${p.toString()}`));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [applied, page, pageSize]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the list whenever Go, the page or the page size changes
    load();
  }, [load]);

  function go() {
    if (!form.letterType || !form.templateId) {
      toast.error("Choose the letter type and the letter template");
      return;
    }
    if (form.fromDate && form.toDate && form.fromDate > form.toDate) {
      toast.error("To date is before the from date");
      return;
    }
    setSelected(new Set());
    setIssued(null);
    setPage(1);
    setApplied({ ...form });
  }

  function clear() {
    setForm(BLANK);
    setApplied(null);
    setData(null);
    setSelected(new Set());
    setIssued(null);
    setError(null);
  }

  async function showPreview(employeeId: string) {
    if (!applied) return;
    setPreviewing(employeeId);
    try {
      const res = await apiFetch<LetterPage & { employeeName: string }>("/api/hr/letters/preview", {
        method: "POST",
        body: JSON.stringify({ templateId: applied.templateId, employeeId, letterDate, fromDate: applied.fromDate || undefined, toDate: applied.toDate || undefined }),
      });
      setPreview(res);
    } catch (err) {
      toast.error("Could not preview the letter", err instanceof ApiError ? err.message : undefined);
    } finally {
      setPreviewing(null);
    }
  }

  async function save() {
    if (!applied || !data) {
      toast.error("Press Go and choose the employees first");
      return;
    }
    if (selected.size === 0) {
      toast.error("Choose the employees to issue letters to");
      return;
    }
    if (!letterDate) {
      toast.error("Enter the letter date");
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch<{ issued: number; ids: string[]; letterNos: string[] }>("/api/hr/letters", {
        method: "POST",
        body: JSON.stringify({ templateId: applied.templateId, employeeIds: [...selected], letterDate, fromDate: applied.fromDate || undefined, toDate: applied.toDate || undefined }),
      });
      if (notifyHeld(toast, res)) {
        setSelected(new Set());
        return;
      }
      toast.success(`${res.issued} letter${res.issued === 1 ? "" : "s"} issued`, res.letterNos.length > 1 ? `${res.letterNos[0]} to ${res.letterNos[res.letterNos.length - 1]}` : res.letterNos[0]);
      setIssued({ ids: res.ids, letterNos: res.letterNos, template: data.template.name });
      setSelected(new Set());
      await load();
    } catch (err) {
      toast.error("Could not issue the letters", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }

  useShortcutScope({ onSave: canGenerate ? save : undefined, onRefresh: applied ? load : undefined });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const pageIds = data?.items.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const cols = canGenerate ? 8 : 7;
  const pick = (label: string, key: keyof Filters, list: { value: string; label: string }[], required = false) => (
    <div className="field">
      <label htmlFor={`lg-${key}`}>
        {label}
        {required && <span className="req" aria-hidden>*</span>}
      </label>
      <Select id={`lg-${key}`} className="select" value={form[key]} onChange={(e) => set(key, e.target.value)}>
        <option value="">-- Select --</option>
        {list.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </div>
  );
  const named = (list: Named[] | undefined) => (list ?? []).map((n) => ({ value: n.id, label: n.name }));

  return (
    <>
      <PageHeader
        title="Letter Generation"
        description="Choose a letter template, press Go to list the employees it applies to, tick them and save: each gets a numbered letter you can print now or later from Issued Letters."
        actions={
          <>
            <Link href="/hr/letters" className="button buttonSecondary">
              Issued letters
            </Link>
            {canGenerate && (
              <button type="button" data-save className="button buttonPrimary" onClick={save} disabled={saving || selected.size === 0}>
                {saving && <span className="spinner" />} Save{selected.size > 0 ? ` (${selected.size})` : ""}
              </button>
            )}
          </>
        }
      />

      {options && options.templates.length === 0 && (
        <div className="banner bannerInfo" style={{ marginBottom: "1rem" }}>
          <span>
            No active letter templates yet. <Link href="/hr-letter-templates/new" className="textLink">Design one</Link> first.
          </span>
        </div>
      )}

      <section className="card" style={{ padding: "1rem 1.25rem", marginBottom: "1rem" }}>
        <form
          className="formGrid"
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <div style={{ display: "grid", gap: "0.75rem", alignContent: "start" }}>
            <div className="field">
              <label htmlFor="lg-letterType">
                Letter type<span className="req" aria-hidden>*</span>
              </label>
              <Select
                id="lg-letterType"
                className="select"
                value={form.letterType}
                onChange={(e) => setForm((f) => ({ ...f, letterType: e.target.value, templateId: options?.templates.find((t) => t.id === f.templateId)?.letterType === e.target.value ? f.templateId : "" }))}
              >
                <option value="">-- Select --</option>
                {LETTER_TYPES.filter((t) => options?.templates.some((x) => x.letterType === t)).map((t) => (
                  <option key={t} value={t}>
                    {LETTER_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="field">
              <label htmlFor="lg-templateId">
                Letter template<span className="req" aria-hidden>*</span>
              </label>
              <Select
                id="lg-templateId"
                className="select"
                value={form.templateId}
                onChange={(e) => {
                  const t = options?.templates.find((x) => x.id === e.target.value);
                  setForm((f) => ({ ...f, templateId: e.target.value, letterType: t ? t.letterType : f.letterType }));
                }}
              >
                <option value="">-- Select --</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.code})
                  </option>
                ))}
              </Select>
            </div>
            <div className="field">
              <label htmlFor="lg-query">Employee</label>
              <input id="lg-query" className="input" value={form.query} onChange={(e) => set("query", e.target.value)} placeholder="Employee name or code" />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="field">
                <label htmlFor="lg-fromDate">
                  From date{basisLabel && <span className="hint"> · {basisLabel.toLowerCase()}</span>}
                </label>
                <input id="lg-fromDate" className="input" type="date" value={form.fromDate} onChange={(e) => set("fromDate", e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="lg-toDate">To date</label>
                <input id="lg-toDate" className="input" type="date" value={form.toDate} onChange={(e) => set("toDate", e.target.value)} />
              </div>
            </div>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button type="submit" className="button buttonPrimary" disabled={loading}>
                {loading && <span className="spinner" />} Go
              </button>
              <button type="button" className="button buttonSecondary" onClick={clear}>
                Clear
              </button>
            </div>
          </div>
          <div style={{ display: "grid", gap: "0.75rem", alignContent: "start" }}>
            {pick("Location", "branchId", named(options?.branches))}
            {pick("Department", "departmentId", named(options?.departments))}
            {pick("Designation", "designationId", named(options?.designations))}
            {pick("Grade", "gradeId", named(options?.grades))}
            {pick("Employee type", "employmentType", Object.entries(EMPLOYMENT_TYPE_LABELS).map(([value, label]) => ({ value, label })))}
          </div>
        </form>
      </section>

      {issued && (
        <div className="banner bannerSuccess" style={{ marginBottom: "1rem", display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          <span>
            {issued.ids.length} {issued.template} letter{issued.ids.length === 1 ? "" : "s"} issued ({issued.letterNos[0]}
            {issued.letterNos.length > 1 ? ` – ${issued.letterNos[issued.letterNos.length - 1]}` : ""}).
          </span>
          <Link href={`/hr/letters/print?ids=${issued.ids.join(",")}`} className="button buttonPrimary buttonSm" target="_blank">
            Print letters
          </Link>
          <Link href="/hr/letters" className="textLink">
            Issued letters
          </Link>
        </div>
      )}

      {applied && (
        <>
          {canGenerate && (
            <div className="dirFilters" style={{ marginBottom: "0.75rem" }}>
              <div className="dirFilterFoot">
                <span className="hrMuted">{selected.size > 0 ? `${selected.size} selected` : "Tick the employees to issue letters to"}</span>
                <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem", alignItems: "center" }}>
                  <label htmlFor="lg-letterDate" className="hrMuted">
                    Letter date
                  </label>
                  <input id="lg-letterDate" className="input" type="date" style={{ width: "auto" }} value={letterDate} onChange={(e) => setLetterDate(e.target.value)} />
                  {selected.size > 0 && (
                    <button type="button" className="button buttonGhost buttonSm" onClick={() => setSelected(new Set())} disabled={saving}>
                      Clear selection
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          <div className="tableWrap">
            <table className="table">
              <thead>
                <tr>
                  {canGenerate && (
                    <th style={{ width: "2.5rem" }}>
                      <input
                        type="checkbox"
                        aria-label="Select everyone on this page"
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
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Designation</th>
                  <th>Location</th>
                  <th>{data ? LETTER_DATE_BASIS_LABELS[data.template.dateBasis] : "Date"}</th>
                  <th>Already issued</th>
                  <th style={{ width: "6rem" }} />
                </tr>
              </thead>
              <tbody>
                {loading && !data && <SkeletonRows columns={cols} rows={6} />}
                {error !== null && (
                  <tr>
                    <td colSpan={cols}>
                      <ErrorState message={error instanceof ApiError ? error.message : "Could not load employees."} onRetry={load} />
                    </td>
                  </tr>
                )}
                {data && data.items.length === 0 && (
                  <tr>
                    <td colSpan={cols}>
                      <EmptyState variant="search" title="Nobody matches these filters" description={basisLabel ? `The dates filter on the ${basisLabel.toLowerCase()}.` : undefined} />
                    </td>
                  </tr>
                )}
                {data?.items.map((r) => (
                  <tr key={r.id} data-selected={selected.has(r.id) || undefined}>
                    {canGenerate && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.name}`}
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
                    )}
                    <td>
                      <Link href={`/hr/employees/${r.id}`} className="cellLink">
                        {r.name}
                      </Link>
                      <div className="hrMuted cellMono">
                        {r.code}
                        {r.employmentStatus && ` · ${EMPLOYMENT_STATUS_LABELS[r.employmentStatus] ?? r.employmentStatus}`}
                      </div>
                    </td>
                    <td>{r.department || <span className="cellMuted">—</span>}</td>
                    <td>{r.designation || <span className="cellMuted">—</span>}</td>
                    <td>{r.location || <span className="cellMuted">—</span>}</td>
                    <td>{r.basisDate ? fmtDate(r.basisDate) : <span className="cellMuted">—</span>}</td>
                    <td>
                      {r.issued ? (
                        <>
                          <span className="badge badgeInfo">{r.issued.letterNo}</span>
                          <div className="hrMuted">
                            {fmtDate(r.issued.letterDate)}
                            {r.issued.count > 1 && ` · ${r.issued.count} letters`}
                          </div>
                        </>
                      ) : (
                        <span className="cellMuted">—</span>
                      )}
                    </td>
                    <td>
                      <button type="button" className="button buttonGhost buttonSm" onClick={() => showPreview(r.id)} disabled={previewing !== null}>
                        {previewing === r.id && <span className="spinner" />} Preview
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data && data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
          </div>
        </>
      )}

      {preview && (
        <Modal title={`Preview · ${preview.employeeName}`} subtitle="As it will print. The letter number is given when you save." onClose={() => setPreview(null)} width="62rem">
          <div style={{ background: "var(--surface-muted)", padding: "1rem", borderRadius: "var(--radius)" }}>
            <LetterSheet letter={preview} />
          </div>
        </Modal>
      )}
    </>
  );
}
