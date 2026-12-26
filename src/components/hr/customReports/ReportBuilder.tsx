"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import Modal from "@/components/ui/Modal";
import Select from "@/components/ui/Select";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import { IconArrowLeft, IconArrowRight, IconCheck, IconCopy, IconDownload, IconLock, IconPrint, IconRefresh, IconSave, IconUsers, IconFactory } from "@/components/icons";
import {
  AGG_LABELS,
  CATEGORY_LABELS,
  COUNT_PEOPLE,
  COUNT_ROWS,
  DISPLAY_LABELS,
  MAX_GROUP_BY,
  PERIOD_KINDS,
  PERIOD_LABELS,
  aggregationsFor,
  type AggFn,
  type Catalog,
  type ReportCategory,
  type ReportConfig,
  type ReportResult,
} from "@/lib/hr/customReports/types";
import ColumnPicker from "./ColumnPicker";
import FilterBuilder from "./FilterBuilder";
import ReportTable from "./ReportTable";
import { exportConfig, formatValue } from "./client";
import { availableFields, blankConfig, configProblem, filterProblem, lockedSourceFor, prune, runKey, toggleModule } from "./logic";

const STEPS = ["Select Category", "Select Modules", "Select Columns", "Configure Report", "Apply Filters", "Group & Summarize", "Preview", "Save & Generate"] as const;

const CATEGORY_INFO: Record<ReportCategory, { icon: typeof IconUsers; text: string; areas: string[] }> = {
  EMPLOYEE: {
    icon: IconUsers,
    text: "Combine employee records with attendance, leave, payroll, advances, claims, assets and incentives.",
    areas: ["Employees", "Time & Leave", "Payroll", "Advance & Claim", "Asset Management", "Incentive Reports"],
  },
  CONTRACTOR: {
    icon: IconFactory,
    text: "Contractors, their workers, labour attendance, overtime, wages, labour payroll and incentive.",
    areas: ["Contractor Labour"],
  },
};

interface SavedInfo {
  id: string;
  name: string;
  mine: boolean;
  canEdit: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  config: ReportConfig;
}

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export default function ReportBuilder({ id }: { id?: string }) {
  const router = useRouter();
  const toast = useToast();
  const { hasPermission, me } = useAuth();
  const canCreate = hasPermission("hr-custom-reports.create");

  const [config, setConfig] = useState<ReportConfig | null>(null);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [catalogTick, setCatalogTick] = useState(0);
  const [saved, setSaved] = useState<SavedInfo | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [snapshot, setSnapshot] = useState("");

  const [result, setResult] = useState<ReportResult | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [tick, setTick] = useState(0);

  const [saving, setSaving] = useState(false);
  const [saveAs, setSaveAs] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingCategory, setPendingCategory] = useState<ReportCategory | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [printRows, setPrintRows] = useState<ReportResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const go = (n: number) => {
    setStep(n);
    setReached((r) => Math.max(r, n));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  /* Load a saved report. */
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    apiFetch<SavedInfo>(`/api/hr/custom-reports/${id}`)
      .then((r) => {
        if (cancelled) return;
        setSaved(r);
        setConfig(r.config);
        setCategory(r.config.category);
        setSnapshot(JSON.stringify(r.config));
        const run = new URLSearchParams(window.location.search).get("run") === "1";
        setStep(run ? 7 : 6);
        setReached(7);
      })
      .catch((e) => !cancelled && setLoadError(e));
    return () => {
      cancelled = true;
    };
  }, [id]);

  /* The fields of the chosen category. */
  useEffect(() => {
    if (!category) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear the old category's fields while the new ones load
    setCatalog(null);
    setCatalogError(null);
    apiFetch<Catalog>(`/api/hr/custom-reports/catalog?category=${category}`)
      // A saved report may name fields this reader can't use; the server leaves them out and says so.
      .then((c) => !cancelled && setCatalog(c))
      .catch((e) => !cancelled && setCatalogError(e));
    return () => {
      cancelled = true;
    };
  }, [category, catalogTick]);

  const update = useCallback((fn: (c: ReportConfig) => ReportConfig) => setConfig((c) => (c ? fn(c) : c)), []);
  const problem = config ? configProblem(catalog, config) : "Choose a category";
  const key = config ? runKey(config) : "";
  const showResult = step >= 6;

  /* Preview: fetched again (after a pause) whenever something that changes the figures changes. */
  useEffect(() => {
    if (!config || !catalog || !showResult || problem) return;
    let cancelled = false;
    const t = setTimeout(() => {
      setRunning(true);
      setRunError(null);
      apiFetch<ReportResult>("/api/hr/custom-reports/run", { method: "POST", body: JSON.stringify({ config, page, pageSize }) })
        .then((r) => !cancelled && setResult(r))
        .catch((e) => !cancelled && (setRunError(errText(e, "Could not build the report")), setResult(null)))
        .finally(() => !cancelled && setRunning(false));
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // config is read through `key` (widths alone don't refetch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, catalog, showResult, problem, page, pageSize, tick]);

  // A changed report starts again from its first page.
  const prevKey = useRef(key);
  useEffect(() => {
    if (prevKey.current !== key) {
      prevKey.current = key;
      setPage(1);
    }
  }, [key]);

  const dirty = config ? JSON.stringify(config) !== snapshot : false;
  const readOnly = Boolean(saved && !saved.canEdit);

  /* ---------------- actions ---------------- */

  const chooseCategory = (c: ReportCategory) => {
    if (config && category && category !== c && (config.modules.length > 0 || config.columns.length > 0)) {
      setPendingCategory(c);
      return;
    }
    if (category !== c) {
      setCategory(c);
      setConfig((old) => ({ ...blankConfig(c), name: old?.name ?? "", description: old?.description ?? "", visibility: old?.visibility ?? "PRIVATE" }));
      setResult(null);
    }
    go(1);
  };

  const save = async (asNew: boolean, name?: string) => {
    if (!config) return;
    const body = { ...config, name: (name ?? config.name).trim() };
    if (!body.name) {
      toast.error("Give the report a name", "The report name is required to save it.");
      go(3);
      setTimeout(() => nameRef.current?.focus(), 300);
      return;
    }
    if (problem) {
      toast.error("The report isn't ready to save", problem);
      return;
    }
    setSaving(true);
    try {
      const r = asNew || !saved ? await apiFetch<SavedInfo>("/api/hr/custom-reports", { method: "POST", body: JSON.stringify(body) }) : await apiFetch<SavedInfo>(`/api/hr/custom-reports/${saved.id}`, { method: "PUT", body: JSON.stringify(body) });
      setSaved(r);
      setConfig(r.config);
      setSnapshot(JSON.stringify(r.config));
      setSaveAs(null);
      toast.success(`Report "${r.name}" saved`);
      if (!saved || asNew) router.replace(`/hr/reports/custom/${r.id}`);
    } catch (e) {
      toast.error("Could not save the report", errText(e, "Try again."));
    } finally {
      setSaving(false);
    }
  };

  const doReset = () => {
    setConfirmReset(false);
    if (saved) {
      setConfig(saved.config);
      setCategory(saved.config.category);
    } else if (category) {
      setConfig(blankConfig(category));
      go(1);
    }
    setResult(null);
    toast.info(saved ? "Back to the saved report" : "Report cleared");
  };

  const doExport = async (format: "xlsx" | "csv" | "pdf") => {
    if (!config || problem) return;
    setExporting(format);
    try {
      await exportConfig({ ...config, name: config.name || "Custom report" }, format);
    } catch (e) {
      toast.error("Export failed", errText(e, "Try again."));
    } finally {
      setExporting(null);
    }
  };

  const doPrint = async () => {
    if (!config || problem) return;
    setExporting("print");
    try {
      const r = await apiFetch<ReportResult>("/api/hr/custom-reports/run", { method: "POST", body: JSON.stringify({ config: { ...config, name: config.name || "Custom report" }, page: 1, pageSize: 500 }) });
      if (r.total > r.rows.length) toast.info(`Printing the first ${r.rows.length} of ${r.total} rows`, "Export PDF to get every row.");
      setPrintRows(r);
      setTimeout(() => {
        window.print();
        setPrintRows(null);
      }, 150);
    } catch (e) {
      toast.error("Could not print", errText(e, "Try again."));
    } finally {
      setExporting(null);
    }
  };

  const generate = () => {
    if (problem) {
      toast.error("The report isn't ready", problem);
      return;
    }
    go(7);
    setTick((t) => t + 1);
  };

  useShortcutScope({
    onSave: () => (readOnly ? undefined : save(false)),
    onPrint: () => void doPrint(),
    onExport: () => void doExport("xlsx"),
    onRefresh: () => setTick((t) => t + 1),
  });

  /* ---------------- render ---------------- */

  if (!canCreate && !id) return <AccessDenied detail="Building a report needs the Custom reports › create right." />;
  if (loadError) {
    if (isForbidden(loadError)) return <AccessDenied detail={(loadError as Error).message} />;
    return <ErrorState title="Report not found" message={errText(loadError, "This report could not be opened.")} />;
  }
  if (id && !config) return <SkeletonBlock lines={8} />;

  const fieldsOffered = config && catalog ? [...availableFields(catalog, config.modules)] : [];
  const nextBlocked = (() => {
    if (!config) return "Choose a category";
    if (step === 1 && config.modules.length === 0) return "Choose at least one module";
    if (step === 2 && config.columns.length === 0) return "Choose at least one column";
    if (step === 3 && !config.name.trim()) return "Give the report a name";
    if (step === 4 && catalog) return filterProblem(catalog, config);
    return null;
  })();

  return (
    <div className="crb">
      <div className="crbNoPrint">
        <PageHeader
          eyebrow={
            <Link href="/hr/reports/custom" className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
              <IconArrowLeft /> Custom Reports
            </Link>
          }
          title={config?.name?.trim() || (saved ? saved.name : "New custom report")}
          description={
            saved ? (
              <>
                Created by {saved.createdBy} on {formatValue(saved.createdAt.slice(0, 10), "date")} · last changed {formatValue(saved.updatedAt.slice(0, 10), "date")}
                {saved.updatedBy ? ` by ${saved.updatedBy}` : ""}
              </>
            ) : (
              "Pick the fields you need from any HRMS module, filter, group and add them up, then save the report to run again."
            )
          }
          actions={
            config && category ? (
              <div className="crbActions">
                {dirty && <span className="crbDirty">Unsaved changes</span>}
                {readOnly && (
                  <span className="crbDirty" title="Shared by someone else; save your own copy with Save As">
                    <IconLock /> View only
                  </span>
                )}
                <button type="button" className="button buttonPrimary" onClick={generate} disabled={Boolean(problem)} title={problem ?? "Generate the report"}>
                  <IconRefresh /> Generate Report
                </button>
                {canCreate && (
                  <button type="button" className="button buttonSecondary" data-save onClick={() => save(false)} disabled={saving || readOnly || (!dirty && Boolean(saved))} title={readOnly ? "You can't change this report; use Save As" : "Save (Ctrl + S)"}>
                    <IconSave /> Save Report
                  </button>
                )}
                {canCreate && (
                  <button type="button" className="button buttonSecondary" onClick={() => setSaveAs(`${config.name || "Custom report"}${saved ? " (copy)" : ""}`)} disabled={saving || Boolean(problem)}>
                    <IconCopy /> Save As
                  </button>
                )}
                <button type="button" className="button buttonGhost" onClick={() => setConfirmReset(true)}>
                  Reset
                </button>
              </div>
            ) : undefined
          }
        />

        {/* Stepper */}
        <nav className="crbStepper" aria-label="Report builder steps">
          {STEPS.map((label, i) => {
            const state = i === step ? "current" : i <= reached ? "done" : "todo";
            const locked = i > 0 && !config;
            return (
              <button key={label} type="button" className={`crbStep crbStep-${state}`} disabled={locked || i > reached} aria-current={i === step ? "step" : undefined} onClick={() => go(i)}>
                <span className="crbStepNo">{state === "done" && i !== step ? <IconCheck /> : i + 1}</span>
                <span className="crbStepLabel">{label}</span>
              </button>
            );
          })}
        </nav>

        {note && (
          <div className="banner bannerInfo" style={{ marginBottom: "0.75rem" }}>
            <span>{note}</span>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => setNote(null)}>
              OK
            </button>
          </div>
        )}
        {catalogError !== null && <ErrorState title="Fields unavailable" message={errText(catalogError, "Could not load the fields.")} onRetry={() => setCatalogTick((t) => t + 1)} />}

        <div className="crbBody">
          {/* 1. Category */}
          {step === 0 && (
            <section className="crbStepPanel">
              <h2 className="crbStepTitle">What is the report about?</h2>
              <p className="crbStepSub">Choose one. Employee reports and contractor reports use different records, so a report is one or the other.</p>
              <div className="crbCategoryGrid">
                {(["EMPLOYEE", "CONTRACTOR"] as ReportCategory[]).map((c) => {
                  const info = CATEGORY_INFO[c];
                  const Icon = info.icon;
                  return (
                    <button key={c} type="button" className={`crbCategory${category === c ? " crbCategoryOn" : ""}`} onClick={() => chooseCategory(c)} aria-pressed={category === c}>
                      <span className="crbCategoryIcon">
                        <Icon />
                      </span>
                      <span className="crbCategoryTitle">{CATEGORY_LABELS[c]}</span>
                      <span className="crbCategoryText">{info.text}</span>
                      <span className="crbChips">
                        {info.areas.map((a) => (
                          <span key={a} className="crbChip">
                            {a}
                          </span>
                        ))}
                      </span>
                      {category === c && (
                        <span className="crbCategoryCheck">
                          <IconCheck /> Selected
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* 2. Modules */}
          {step === 1 && config && (
            <section className="crbStepPanel">
              <h2 className="crbStepTitle">Which modules should the report draw from?</h2>
              <p className="crbStepSub">Pick one or more. Their fields appear in the next step. Only modules you have access to are listed.</p>
              {!catalog ? (
                <SkeletonBlock lines={6} />
              ) : (
                <ModuleGrid
                  catalog={catalog}
                  selected={config.modules}
                  onToggle={(k) => {
                    const { config: next, note: n } = toggleModule(catalog, config, k);
                    setConfig(next);
                    if (n) setNote(n);
                  }}
                  onSection={(keys, on) => {
                    let next = config;
                    for (const k of keys) if (next.modules.includes(k) !== on) next = toggleModule(catalog, next, k).config;
                    setConfig(next);
                  }}
                />
              )}
            </section>
          )}

          {/* 3. Columns */}
          {step === 2 && config && catalog && (
            <section className="crbStepPanel">
              <h2 className="crbStepTitle">Choose the columns</h2>
              <p className="crbStepSub">
                Any combination works: employee or contractor details, monthly figures and one kind of record (such as daily attendance or claims) side by side. The report shows one row per employee, per month or per record, depending on what you pick.
              </p>
              <ColumnPicker catalog={catalog} modules={config.modules} columns={config.columns} lockedSource={lockedSourceFor(catalog, config)} onChange={(columns) => update((c) => ({ ...c, columns }))} />
            </section>
          )}

          {/* 4. Configure */}
          {step === 3 && config && (
            <section className="crbStepPanel">
              <h2 className="crbStepTitle">Configure the report</h2>
              <div className="crbFormGrid">
                <label className="field">
                  <span className="fieldLabel">
                    Report name <span className="req">*</span>
                  </span>
                  <input ref={nameRef} className="input" value={config.name} maxLength={120} placeholder="e.g. Monthly Employee Salary & Attendance Report" onChange={(e) => update((c) => ({ ...c, name: e.target.value }))} aria-invalid={!config.name.trim() || undefined} autoFocus />
                  {!config.name.trim() && <span className="fieldHint">Required.</span>}
                </label>
                <label className="field">
                  <span className="fieldLabel">Description</span>
                  <input className="input" value={config.description} maxLength={500} placeholder="What the report is for (optional)" onChange={(e) => update((c) => ({ ...c, description: e.target.value }))} />
                </label>
              </div>

              <h3 className="crbSubTitle">Report display type</h3>
              <div className="crbTypeGrid">
                {(["SUMMARY", "DETAILED"] as const).map((t) => (
                  <button key={t} type="button" className={`crbTypeCard${config.displayType === t ? " crbTypeOn" : ""}`} aria-pressed={config.displayType === t} onClick={() => update((c) => ({ ...c, displayType: t }))}>
                    <span className="crbTypeTitle">{DISPLAY_LABELS[t]} report</span>
                    <span className="crbTypeText">
                      {t === "SUMMARY" ? "Totals only: overall, or one line per department, month, contractor… (choose in Group & Summarize)." : "Every record with all the chosen columns, with optional subtotals per group and a grand total."}
                    </span>
                  </button>
                ))}
              </div>

              <h3 className="crbSubTitle">Period</h3>
              <PeriodPicker value={config.period} onChange={(period) => update((c) => ({ ...c, period }))} />
              <p className="crbMuted">Monthly figures cover each month of the period; records (attendance, claims, leave…) are those dated in it. Employee details are as of today.</p>

              <div className="crbToggles">
                <label className="checkboxRow">
                  <input type="checkbox" checked={config.includeExited} onChange={(e) => update((c) => ({ ...c, includeExited: e.target.checked }))} />
                  {config.category === "EMPLOYEE" ? "Include employees who have left" : "Include inactive contractors and workers who have left"}
                </label>
                {(!saved || saved.mine) && (
                  <label className="checkboxRow">
                    <input type="checkbox" checked={config.visibility === "SHARED"} onChange={(e) => update((c) => ({ ...c, visibility: e.target.checked ? "SHARED" : "PRIVATE" }))} />
                    Share with everyone who can open Custom Reports (each still sees only data they have access to)
                  </label>
                )}
              </div>
            </section>
          )}

          {/* 5. Filters */}
          {step === 4 && config && catalog && (
            <section className="crbStepPanel">
              <h2 className="crbStepTitle">Apply filters</h2>
              <p className="crbStepSub">Only fields of the chosen modules are offered. The period was set in the previous step.</p>
              <FilterBuilder catalog={catalog} fieldKeys={fieldsOffered} groups={config.filters} onChange={(filters) => update((c) => ({ ...c, filters }))} />
            </section>
          )}

          {/* 6. Group & summarize */}
          {step === 5 && config && catalog && <GroupStep catalog={catalog} config={config} fields={fieldsOffered} onChange={setConfig} />}

          {/* 7 + 8. Preview / generated report */}
          {showResult && config && (
            <section className="crbStepPanel">
              <div className="crbResultHead">
                <div>
                  <h2 className="crbStepTitle">{step === 6 ? "Live preview" : config.name || "Custom report"}</h2>
                  <p className="crbStepSub">
                    {result ? (
                      <>
                        {result.periodLabel} · {result.grainNote} · {DISPLAY_LABELS[config.displayType]}
                      </>
                    ) : (
                      "Changes to columns, filters or grouping update the preview."
                    )}
                  </p>
                </div>
                <div className="crbResultTools">
                  <Select className="select" style={{ width: "auto" }} value={config.displayType} onChange={(e) => update((c) => ({ ...c, displayType: e.target.value as ReportConfig["displayType"] }))} aria-label="Display type">
                    <option value="SUMMARY">Summary</option>
                    <option value="DETAILED">Detailed</option>
                  </Select>
                  <button type="button" className="button buttonSecondary buttonIcon" onClick={() => setTick((t) => t + 1)} disabled={running} aria-label="Refresh">
                    {running ? <span className="spinner" /> : <IconRefresh />}
                  </button>
                  {step === 7 && (
                    <>
                      <button type="button" className="button buttonSecondary" onClick={() => doExport("xlsx")} disabled={Boolean(problem) || exporting !== null}>
                        {exporting === "xlsx" ? <span className="spinner" /> : <IconDownload />} Export Excel
                      </button>
                      <button type="button" className="button buttonSecondary" onClick={() => doExport("pdf")} disabled={Boolean(problem) || exporting !== null}>
                        {exporting === "pdf" ? <span className="spinner" /> : <IconDownload />} Export PDF
                      </button>
                      <button type="button" className="button buttonGhost" onClick={() => doExport("csv")} disabled={Boolean(problem) || exporting !== null}>
                        CSV
                      </button>
                      <button type="button" className="button buttonSecondary" onClick={doPrint} disabled={Boolean(problem) || exporting !== null}>
                        {exporting === "print" ? <span className="spinner" /> : <IconPrint />} Print Report
                      </button>
                    </>
                  )}
                </div>
              </div>

              {problem && <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}><span>{problem}</span></div>}
              {runError && <div className="banner bannerError" style={{ marginBottom: "0.75rem" }}><span>{runError}</span></div>}
              {result?.issues.map((i) => (
                <div key={i.message} className={`banner ${i.level === "error" ? "bannerError" : "bannerWarning"}`} style={{ marginBottom: "0.75rem" }}>
                  <span>{i.message}</span>
                </div>
              ))}
              {result && result.summary.length > 0 && (
                <div className="hrKpis">
                  {result.summary.map((s) => (
                    <div key={s.label} className="hrKpi">
                      <span className="hrKpiLabel">{s.label}</span>
                      <span className="hrKpiValue">{formatValue(s.value, s.type)}</span>
                    </div>
                  ))}
                </div>
              )}
              {result?.filterNote && <p className="hrMuted">{result.filterNote}</p>}
              {!problem && !runError && (
                <ReportTable
                  result={running && !result ? null : result}
                  loading={running}
                  sort={config.sort ?? null}
                  onSort={(field) => update((c) => ({ ...c, sort: c.sort?.field === field ? (c.sort.dir === "asc" ? { field, dir: "desc" } : null) : { field, dir: "asc" } }))}
                  widths={Object.fromEntries(config.columns.filter((x) => x.width > 0).map((x) => [x.key, x.width]))}
                  onResize={(k, w) => update((c) => ({ ...c, columns: c.columns.map((x) => (x.key === k ? { ...x, width: w } : x)) }))}
                  onPage={setPage}
                  onPageSize={(s) => (setPageSize(s), setPage(1))}
                />
              )}
              {step === 6 && (
                <p className="crbMuted" style={{ marginTop: "0.75rem" }}>
                  The preview shows {pageSize} rows at a time. Click a heading to sort, drag its edge to resize. Happy with it? Continue to save and generate.
                </p>
              )}
            </section>
          )}
        </div>

        {/* Footer navigation */}
        {config && (
          <div className="crbFooter">
            <button type="button" className="button buttonSecondary" onClick={() => go(step - 1)} disabled={step === 0}>
              <IconArrowLeft /> Back
            </button>
            <span className="crbFooterInfo">
              {config.modules.length} module{config.modules.length === 1 ? "" : "s"} · {config.columns.length} column{config.columns.length === 1 ? "" : "s"} · {config.filters.reduce((t, g) => t + g.rules.length, 0)} filter{config.filters.reduce((t, g) => t + g.rules.length, 0) === 1 ? "" : "s"}
              {config.groupBy.length > 0 ? ` · grouped by ${config.groupBy.map((k) => catalog?.fields[k]?.label ?? k).join(", ")}` : ""}
            </span>
            {step < 7 ? (
              <button type="button" className="button buttonPrimary" onClick={() => go(step + 1)} disabled={Boolean(nextBlocked)} title={nextBlocked ?? undefined}>
                Next: {STEPS[step + 1]} <IconArrowRight />
              </button>
            ) : (
              canCreate && (
                <button type="button" className="button buttonPrimary" onClick={() => save(false)} disabled={saving || readOnly || (!dirty && Boolean(saved))}>
                  <IconSave /> {saved ? "Save changes" : "Save Report"}
                </button>
              )
            )}
          </div>
        )}
      </div>

      {/* What Print prints. */}
      {printRows && (
        <div className="printOnly crbPrint">
          <div className="printReportHead">
            <strong>{me?.business?.name ?? "Staffloom"}</strong>
            <span>{printRows.title}</span>
          </div>
          <p className="hrMuted">
            {printRows.periodLabel} · {printRows.grainNote}
          </p>
          <ReportTable result={printRows} loading={false} sort={null} onSort={() => {}} widths={{}} onResize={() => {}} onPage={() => {}} onPageSize={() => {}} />
        </div>
      )}

      {saveAs !== null && (
        <Modal
          title="Save as a new report"
          onClose={() => setSaveAs(null)}
          busy={saving}
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setSaveAs(null)} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="button buttonPrimary" onClick={() => save(true, saveAs)} disabled={saving || !saveAs.trim()}>
                {saving ? <span className="spinner" /> : <IconSave />} Save
              </button>
            </>
          }
        >
          <label className="field">
            <span className="fieldLabel">
              Report name <span className="req">*</span>
            </span>
            <input className="input" value={saveAs} maxLength={120} onChange={(e) => setSaveAs(e.target.value)} autoFocus />
          </label>
          <p className="crbMuted">The copy is private to you until you share it.</p>
        </Modal>
      )}
      {confirmReset && (
        <ConfirmDialog
          title={saved ? "Undo your changes?" : "Clear this report?"}
          message={saved ? "The report goes back to how it was last saved." : "The chosen modules, columns, filters and grouping are cleared."}
          confirmLabel={saved ? "Undo changes" : "Clear"}
          onConfirm={doReset}
          onCancel={() => setConfirmReset(false)}
        />
      )}
      {pendingCategory && (
        <ConfirmDialog
          title={`Switch to ${CATEGORY_LABELS[pendingCategory]}?`}
          message="Employee and contractor reports use different fields, so the modules, columns, filters and grouping chosen so far are cleared."
          confirmLabel="Switch"
          tone="primary"
          onConfirm={() => {
            const c = pendingCategory;
            setPendingCategory(null);
            setCategory(c);
            setConfig((old) => ({ ...blankConfig(c), name: old?.name ?? "", description: old?.description ?? "", visibility: old?.visibility ?? "PRIVATE" }));
            setResult(null);
            go(1);
          }}
          onCancel={() => setPendingCategory(null)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modules                                                             */
/* ------------------------------------------------------------------ */

function ModuleGrid({ catalog, selected, onToggle, onSection }: { catalog: Catalog; selected: string[]; onToggle: (k: string) => void; onSection: (keys: string[], on: boolean) => void }) {
  const sections = [...new Set(catalog.modules.map((m) => m.section))];
  if (catalog.modules.length === 0) return <p className="crbEmptyNote">You don&apos;t have access to any module in this category. Ask your administrator for the rights of the screens you need.</p>;
  return (
    <div className="crbSections">
      {sections.map((s) => {
        const mods = catalog.modules.filter((m) => m.section === s);
        const selectable = mods.filter((m) => !m.standalone).map((m) => m.key);
        const allOn = selectable.length > 0 && selectable.every((k) => selected.includes(k));
        return (
          <section key={s} className="crbSection">
            <header className="crbSectionHead">
              <h3>{s}</h3>
              {selectable.length > 1 && (
                <button type="button" className="button buttonGhost buttonSm" onClick={() => onSection(selectable, !allOn)}>
                  {allOn ? "Clear section" : "Select all"}
                </button>
              )}
            </header>
            <div className="crbModuleGrid">
              {mods.map((m) => {
                const on = selected.includes(m.key);
                return (
                  <label key={m.key} className={`crbModule${on ? " crbModuleOn" : ""}`}>
                    <input type="checkbox" checked={on} onChange={() => onToggle(m.key)} />
                    <span className="crbModuleText">
                      <span className="crbModuleTitle">
                        {m.label}
                        {m.standalone && <span className="crbChip">On its own</span>}
                      </span>
                      <span className="crbModuleDesc">{m.description}</span>
                      <span className="crbModuleMeta">
                        {m.fields.length} fields{m.suggestedFilter ? " · adds a filter" : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        );
      })}
      {catalog.locked.length > 0 && (
        <p className="crbMuted">
          <IconLock /> Not available to you: {catalog.locked.map((l) => l.label).join(", ")}.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Period                                                              */
/* ------------------------------------------------------------------ */

function PeriodPicker({ value, onChange }: { value: ReportConfig["period"]; onChange: (p: ReportConfig["period"]) => void }) {
  const year = new Date().getFullYear();
  const fyNow = new Date().getMonth() >= 3 ? year : year - 1;
  return (
    <div className="crbPeriod">
      <Select className="select" style={{ width: "auto", minWidth: "12rem" }} value={value.kind} onChange={(e) => onChange({ kind: e.target.value as ReportConfig["period"]["kind"] })} aria-label="Period">
        {PERIOD_KINDS.map((k) => (
          <option key={k} value={k}>
            {PERIOD_LABELS[k]}
          </option>
        ))}
      </Select>
      {value.kind === "MONTH" && <input className="input" type="month" value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label="Month" style={{ width: "auto" }} />}
      {value.kind === "MONTHS" && (
        <>
          <input className="input" type="month" value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label="From month" style={{ width: "auto" }} />
          <span className="crbMuted">to</span>
          <input className="input" type="month" value={value.to ?? ""} onChange={(e) => onChange({ ...value, to: e.target.value })} aria-label="To month" style={{ width: "auto" }} />
        </>
      )}
      {value.kind === "DATES" && (
        <>
          <input className="input" type="date" value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label="From date" style={{ width: "auto" }} />
          <span className="crbMuted">to</span>
          <input className="input" type="date" value={value.to ?? ""} onChange={(e) => onChange({ ...value, to: e.target.value })} aria-label="To date" style={{ width: "auto" }} />
        </>
      )}
      {value.kind === "FY" && (
        <Select className="select" style={{ width: "auto" }} value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label="Financial year">
          <option value="">Choose…</option>
          {Array.from({ length: 8 }, (_, i) => fyNow - 6 + i).map((y) => (
            <option key={y} value={String(y)}>
              FY {y}-{String((y + 1) % 100).padStart(2, "0")} (Apr–Mar)
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Group & summarize                                                   */
/* ------------------------------------------------------------------ */

function GroupStep({ catalog, config, fields, onChange }: { catalog: Catalog; config: ReportConfig; fields: string[]; onChange: (c: ReportConfig) => void }) {
  const groupable = fields.filter((k) => catalog.fields[k]?.groupable).sort((a, b) => catalog.fields[a].label.localeCompare(catalog.fields[b].label));
  const chosen = new Set(config.columns.map((c) => c.key));
  // Selected columns first, then everything else the modules offer.
  const calcFields = [...config.columns.map((c) => c.key), ...fields.filter((k) => !chosen.has(k))].filter((k, i, all) => catalog.fields[k] && all.indexOf(k) === i);
  const numeric = calcFields.filter((k) => ["money", "number"].includes(catalog.fields[k].type));
  const other = calcFields.filter((k) => chosen.has(k) && !["money", "number"].includes(catalog.fields[k].type));
  const has = (field: string, fn: AggFn) => config.aggregations.some((a) => a.field === field && a.fn === fn);
  const toggle = (field: string, fn: AggFn) =>
    onChange(prune(catalog, { ...config, aggregations: has(field, fn) ? config.aggregations.filter((a) => !(a.field === field && a.fn === fn)) : [...config.aggregations, { field, fn }] }));
  const people = catalog.peopleLabel;

  return (
    <section className="crbStepPanel">
      <h2 className="crbStepTitle">Group & summarize</h2>
      <p className="crbStepSub">
        Group rows to get one line per department, month, contractor… In a summary report each group is one line; in a detailed report each group gets a subtotal. Choose what to add up below; with nothing chosen, the report counts the records and adds up every amount column.
      </p>

      <h3 className="crbSubTitle">Group by (up to {MAX_GROUP_BY})</h3>
      <div className="crbGroupBy">
        {Array.from({ length: Math.min(MAX_GROUP_BY, config.groupBy.length + 1) }, (_, i) => (
          <div key={i} className="crbGroupSlot">
            <span className="crbMuted">{i === 0 ? "Group by" : "then by"}</span>
            <Select
              className="select"
              style={{ minWidth: "14rem" }}
              value={config.groupBy[i] ?? ""}
              onChange={(e) => {
                const next = [...config.groupBy];
                if (e.target.value) next[i] = e.target.value;
                else next.splice(i);
                onChange({ ...config, groupBy: [...new Set(next.filter(Boolean))] });
              }}
              aria-label={`Group by ${i + 1}`}
            >
              <option value="">{i === 0 ? "No grouping" : "—"}</option>
              {groupable
                .filter((k) => k === config.groupBy[i] || !config.groupBy.includes(k))
                .map((k) => (
                  <option key={k} value={k}>
                    {catalog.fields[k].label}
                  </option>
                ))}
            </Select>
          </div>
        ))}
      </div>

      <h3 className="crbSubTitle">Calculations</h3>
      <div className="crbCounts">
        <label className="checkboxRow">
          <input type="checkbox" checked={has(COUNT_ROWS, "count")} onChange={() => toggle(COUNT_ROWS, "count")} />
          Count records
        </label>
        <label className="checkboxRow">
          <input type="checkbox" checked={has(COUNT_PEOPLE, "distinct")} onChange={() => toggle(COUNT_PEOPLE, "distinct")} />
          Count {people.toLowerCase()} (each once)
        </label>
      </div>
      {numeric.length === 0 && other.length === 0 ? (
        <p className="crbEmptyNote">The chosen modules have no amounts or day counts to add up.</p>
      ) : (
        <div className="tableWrap">
          <table className="table crbAggTable">
            <thead>
              <tr>
                <th>Field</th>
                {(["sum", "avg", "min", "max", "count", "distinct"] as AggFn[]).map((fn) => (
                  <th key={fn} className="checkCell">
                    {AGG_LABELS[fn]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...numeric, ...other].map((k) => {
                const f = catalog.fields[k];
                const allowed = aggregationsFor(f.type);
                return (
                  <tr key={k}>
                    <td>
                      {f.label}
                      {!chosen.has(k) && <span className="cellMuted"> (not a column)</span>}
                    </td>
                    {(["sum", "avg", "min", "max", "count", "distinct"] as AggFn[]).map((fn) => (
                      <td key={fn} className="checkCell">
                        {allowed.includes(fn) ? <input type="checkbox" checked={has(k, fn)} onChange={() => toggle(k, fn)} aria-label={`${AGG_LABELS[fn]} of ${f.label}`} /> : <span className="cellMuted" title="Not meaningful for this field">—</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="crbMuted">Text and date fields can only be counted; sums and averages are offered for amounts and day counts.</p>
    </section>
  );
}
