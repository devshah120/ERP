"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { getPath, setPath } from "@/lib/resources/ui/paths";
import type { ResourceUi, FieldConfig } from "@/lib/resources/ui/types";
import { COMPUTED_FIELDS } from "@/lib/resources/ui/computed";
import { phoneProblem, PHONE_MAX_LENGTH } from "@/lib/validation/phone";
import { SALARY_HEADS, amountFromHeads, previewPayslip, previewSalary, sameHeads, type FormStructure, type PreviewRules, type SalaryBasis } from "@/lib/hr/salaryForm";
import SalaryBreakdown from "@/components/hr/SalaryBreakdown";
import VariantsEditor, { type VariantRow } from "./VariantsEditor";
import LinesEditor, { type LineRow, type ReferenceOption } from "./LinesEditor";
import SearchSelect from "./SearchSelect";
import MultiReferenceField from "./MultiReferenceField";
import ImageField, { type PendingImage } from "./ImageField";
import RichTextEditor from "./RichTextEditor";
import PageHeader from "@/components/ui/PageHeader";
import { SkeletonBlock } from "@/components/ui/States";
import DeleteDialog from "@/components/resource/DeleteDialog";
import { useToast } from "@/components/ui/Toast";
import { MODULE_DESCRIPTIONS } from "@/lib/ui/moduleDescriptions";
import { IconArrowLeft, IconEdit, IconTrash } from "@/components/icons";
import { useShortcutScope, useUnsavedChangesWarning } from "@/lib/shortcuts/ShortcutProvider";
import { useAuth } from "@/app/(app)/AuthProvider";
import Select from "@/components/ui/Select";

type FormState = Record<string, unknown>;

/** A strong temporary password: upper, lower, digit and symbol, 12 characters, no look-alikes. */
function generatePassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "@#$%&*!?"];
  const all = sets.join("");
  const pick = (s: string) => s[crypto.getRandomValues(new Uint32Array(1))[0] % s.length];
  const chars = [...sets.map(pick), ...Array.from({ length: 8 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function buildInitialState(config: ResourceUi): FormState {
  let state: FormState = {};
  for (const section of config.sections) {
    for (const field of section.fields) {
      const fallback =
        field.type === "checkbox"
          ? false
          : field.type === "variants" || field.type === "lines" || field.type === "multiReference"
            ? []
            : field.type === "number"
              ? 0
              : "";
      state = setPath(state, field.name, field.defaultValue ?? fallback);
    }
  }
  return state;
}

/**
 * False while a field's `showWhen` condition is not met, or while the field it depends on is itself
 * hidden (e.g. the OT day matrix follows "OT applicable as", which follows "OT applicable").
 */
function isShown(field: FieldConfig, state: FormState, config?: ResourceUi, depth = 0): boolean {
  if (!field.showWhen) return true;
  if (!field.showWhen.values.includes(String(getPath(state, field.showWhen.field) ?? ""))) return false;
  if (!config || depth > 5) return true;
  const parent = config.sections.flatMap((s) => s.fields).find((f) => f.name === field.showWhen!.field);
  return parent ? isShown(parent, state, config, depth + 1) : true;
}

/** Copies a loaded record's values into form state, normalising dates to
 * yyyy-mm-dd so the date input can show them. */
function stateFromRecord(config: ResourceUi, record: Record<string, unknown>): FormState {
  let next = buildInitialState(config);
  for (const section of config.sections) {
    for (const field of section.fields) {
      // An image field holds the record's photo stamp (set when a photo exists).
      let value = field.type === "image" ? getPath(record, field.image?.versionField ?? "") : getPath(record, field.name);
      if (value === undefined || value === null) continue;
      if (field.type === "date" && typeof value === "string") value = value.slice(0, 10);
      next = setPath(next, field.name, value);
    }
  }
  return next;
}

/** Strips empty optional values so the API's zod schemas see `undefined`
 * rather than "" for fields like email that validate format when present. */
function buildPayload(config: ResourceUi, state: FormState): Record<string, unknown> {
  let payload: Record<string, unknown> = {};

  for (const section of config.sections) {
    for (const field of section.fields) {
      if (!isShown(field, state, config)) continue;
      if (field.type === "image") continue; // uploaded on its own after the record is saved
      if (field.compute) continue; // worked out on the server from the other fields
      const value = getPath(state, field.name);

      if (field.type === "lines") {
        const cols = field.columns ?? [];
        const rows = ((value as LineRow[]) ?? [])
          // A row the user added but never filled in is not an error to report. Rows are judged by
          // their text columns (numbers start pre-filled); a table of only numbers, like incentive
          // slabs, by its numbers.
          .filter((row) => {
            const keyCols = cols.some((c) => c.type !== "number") ? cols.filter((c) => c.type !== "number") : cols;
            return keyCols.some((c) => String(row[c.name] ?? "").trim() !== "");
          })
          .map((row) => {
            const out: LineRow = {};
            for (const c of cols) {
              const v = row[c.name];
              if (c.type === "number") out[c.name] = v === "" || v === null || v === undefined ? 0 : Number(v);
              else if (v !== undefined && v !== null && String(v).trim() !== "") out[c.name] = v;
            }
            return out;
          });
        payload = setPath(payload, field.name, rows);
        continue;
      }
      if (field.type === "date") {
        // "" is sent on purpose: it is how an edit clears a date.
        payload = setPath(payload, field.name, value ?? "");
        continue;
      }
      if (field.type === "number") {
        payload = setPath(payload, field.name, value === "" || value === null ? 0 : Number(value));
        continue;
      }
      if (field.type === "checkbox") {
        payload = setPath(payload, field.name, Boolean(value));
        continue;
      }
      if (field.type === "variants" || field.type === "multiReference") {
        payload = setPath(payload, field.name, value ?? []);
        continue;
      }
      if (typeof value === "string" && value.trim() === "" && !field.required && !field.sendBlank) {
        continue; // omit blank optional fields entirely
      }
      payload = setPath(payload, field.name, value);
    }
  }

  return payload;
}

/** Scrolls a field to the middle of the screen (clear of the top bar) and focuses it. */
function goToField(name: string | undefined) {
  const el = name ? document.getElementById(`f-${name}`) : null;
  el?.scrollIntoView({ block: "center" });
  el?.focus({ preventScroll: true });
}

/** Required fields on screen that are still blank. Dropdowns are not native controls, so the browser doesn't check them. */
function missingRequired(config: ResourceUi, state: FormState): FieldConfig[] {
  return config.sections
    .flatMap((s) => s.fields)
    .filter((f) => f.required && isShown(f, state, config) && !["checkbox", "lines", "variants", "multiReference", "image"].includes(f.type))
    .filter((f) => String(getPath(state, f.name) ?? "").trim() === "");
}

/** Phone fields on screen holding a number that isn't one, with what is wrong. */
function badPhones(config: ResourceUi, state: FormState): [FieldConfig, string][] {
  return config.sections
    .flatMap((s) => s.fields)
    .filter((f) => f.type === "tel" && isShown(f, state, config))
    .flatMap((f): [FieldConfig, string][] => {
      const value = String(getPath(state, f.name) ?? "").trim();
      const problem = value === "" ? null : phoneProblem(value);
      return problem ? [[f, problem]] : [];
    });
}

export default function ResourceFormView({
  config,
  recordId,
}: {
  config: ResourceUi;
  recordId?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isEdit = Boolean(recordId);
  const { hasPermission } = useAuth();
  /** View mode (`?mode=view`, the list's eye): the record shown read-only, with an Edit button. */
  const readOnly = isEdit && searchParams.get("mode") === "view";
  const canEdit = hasPermission(config.permissions?.edit ?? `${config.key}.edit`);
  /** The sections this form shows: create-only sections are left out of an edit, permission-gated sections and fields without the permission. */
  const view = useMemo<ResourceUi>(() => {
    const allowed = (perms?: string[]) => (perms ?? []).every((p) => hasPermission(p));
    return {
      ...config,
      sections: config.sections
        .filter((s) => (!s.createOnly || !isEdit) && allowed(s.permissions))
        .map((s) => ({ ...s, fields: s.fields.filter((f) => allowed(f.permissions)) }))
        .filter((s) => s.fields.length > 0),
    };
  }, [config, isEdit, hasPermission]);
  /** Copy: prefill a new record from an existing one of the same type. */
  const copyFromId = searchParams.get("copyFrom");

  const [formState, setState] = useState<FormState>(() => buildInitialState(config));
  const [loading, setLoading] = useState(isEdit);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toast = useToast();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [referenceOptions, setReferenceOptions] = useState<Record<string, ReferenceOption[]>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const [headerCode, setHeaderCode] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  /** Salary split (employee form): the structures with their lines, how the amount is entered, and whether the heads follow them. */
  const [structures, setStructures] = useState<Record<string, FormStructure>>({});
  const [salaryBasis, setSalaryBasis] = useState<SalaryBasis | null>(null);
  // A saved employee keeps their stored heads until the structure or amount changes: a revision may have moved them since.
  const [resplit, setResplit] = useState(!recordId);
  /** Photos chosen or removed on screen, sent once the record is saved (field name → change). */
  const [pendingImages, setPendingImages] = useState<Record<string, PendingImage>>({});

  const structure = config.salarySplit ? structures[String(formState.salaryStructureId ?? "")] : undefined;
  const salary = useMemo(() => (structure && salaryBasis ? previewSalary(structure, formState.salaryAmount, salaryBasis) : null), [structure, salaryBasis, formState.salaryAmount]);
  /** What the form shows and sends: the typed values, with the salary heads worked out from the structure. */
  const state = useMemo<FormState>(() => (salary && resplit ? { ...formState, ...salary.heads } : formState), [formState, salary, resplit]);
  /** PF / ESI / PT rules, for the month's deductions and net pay under the earnings. */
  const [payRules, setPayRules] = useState<PreviewRules | null>(null);
  const [payRulesError, setPayRulesError] = useState<string | null>(null);
  const payslip = useMemo(() => (salary && payRules ? previewPayslip(state, payRules, new Date().getMonth() + 1) : null), [salary, payRules, state]);

  useEffect(() => {
    if (!config.salarySplit) return;
    let cancelled = false;
    apiFetch<{ salaryAmountBasis?: SalaryBasis }>("/api/settings/hr-payroll-settings")
      .then((s) => {
        if (!cancelled) setSalaryBasis(s.salaryAmountBasis === "ANNUAL" ? "ANNUAL" : "MONTHLY");
      })
      .catch(() => {
        /* no live split; the server still works the heads out on save */
      });
    apiFetch<PreviewRules>("/api/hr/employees/salary-rules")
      .then((r) => {
        if (!cancelled) setPayRules(r);
      })
      .catch((err) => {
        if (!cancelled) setPayRulesError(err instanceof ApiError ? err.message : "could not load PF / ESI / PT rules");
      });
    return () => {
      cancelled = true;
    };
  }, [config]);

  // Load the record being edited.
  useEffect(() => {
    if (!recordId) return;
    let cancelled = false;

    apiFetch<Record<string, unknown>>(`${config.apiPath}/${recordId}`)
      .then((record) => {
        if (cancelled) return;
        setState(stateFromRecord(config, record));
        const codeKey = config.columns[0]?.type === "reference" ? undefined : config.columns[0]?.key;
        if (codeKey) setHeaderCode(String(getPath(record, codeKey) ?? ""));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load record"))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [config, recordId]);

  /**
   * Copy: prefills a new record from an existing one.
   *
   * Only the configured form fields are carried over — the auto-generated
   * code and audit stamps are not, so the copy gets its own identity rather
   * than colliding with the record it came from.
   */
  useEffect(() => {
    if (!copyFromId || isEdit) return;
    let cancelled = false;

    apiFetch<Record<string, unknown>>(`${config.apiPath}/${copyFromId}`)
      .then((record) => {
        if (cancelled) return;
        // A copy starts without the original's photo.
        const imageFields = config.sections.flatMap((s) => s.fields).filter((f) => f.type === "image");
        setState(imageFields.reduce((next, f) => setPath(next, f.name, ""), stateFromRecord(config, record)));
        toast.info("Copied", "Change what you need, then save to create a new record.");
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load the record to copy"));

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast is stable; run once per copy source
  }, [config, copyFromId, isEdit]);

  // A brand-new record starts from the workspace's saved defaults (e.g. Item
  // Settings). Not applied to edits or copies, which have their own values.
  useEffect(() => {
    const defaults = config.settingsDefaults;
    if (!defaults || isEdit || copyFromId) return;
    let cancelled = false;
    apiFetch<Record<string, unknown>>(`/api/settings/${defaults.section}`)
      .then((settings) => {
        if (cancelled) return;
        setState((s) => {
          let next = s;
          for (const [field, key] of Object.entries(defaults.map)) {
            if (settings[key] !== undefined && settings[key] !== "") next = setPath(next, field, settings[key]);
          }
          return next;
        });
      })
      .catch(() => {
        /* the built-in defaults stay */
      });
    return () => {
      cancelled = true;
    };
  }, [config, isEdit, copyFromId]);

  useEffect(() => {
    if (isEdit) return;
    const generated = config.sections.flatMap((s) => s.fields).filter((f) => f.generate === "password");
    if (generated.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off client-only fill (random values can't be rendered on the server)
    setState((s) => generated.reduce((next, f) => (getPath(next, f.name) ? next : setPath(next, f.name, generatePassword())), s));
  }, [config, isEdit]);

  useUnsavedChangesWarning(dirty && !submitting);

  useShortcutScope({
    onSave: () => {
      if (!submitting && !readOnly) handleSubmit();
    },
  });

  // Load option lists for reference (foreign-key) fields.
  useEffect(() => {
    // Top-level reference fields, plus reference columns inside "lines" fields
    // (keyed "<field>.<column>").
    const refs: { key: string; reference: NonNullable<FieldConfig["reference"]> }[] = [];
    for (const field of view.sections.flatMap((s) => s.fields)) {
      if ((field.type === "reference" || field.type === "multiReference") && field.reference) refs.push({ key: field.name, reference: field.reference });
      for (const col of field.columns ?? []) {
        if (col.type === "reference" && col.reference) refs.push({ key: `${field.name}.${col.name}`, reference: col.reference });
      }
    }

    let cancelled = false;
    // Several fields often point at the same master; fetch each one once.
    const cache = new Map<string, Promise<{ items: Record<string, unknown>[] }>>();

    Promise.all(
      refs.map(async ({ key, reference }) => {
        const url = reference.url ?? `/api/masters/${reference.resource}?pageSize=200&status=ACTIVE`;
        if (!cache.has(url)) {
          // A custom list (e.g. roles) that can't be read leaves just that picker empty rather than failing the form.
          cache.set(url, reference.url ? apiFetch<{ items: Record<string, unknown>[] }>(url).catch(() => ({ items: [] })) : apiFetch(url));
        }
        const res = await cache.get(url)!;
        if (config.salarySplit && key === "salaryStructureId" && !cancelled) {
          setStructures(Object.fromEntries(res.items.map((i) => [String(i.id), { lines: (i.lines as FormStructure["lines"]) ?? [], roundingDecimals: Number(i.roundingDecimals ?? 0) }])));
        }
        return [
          key,
          res.items
            .filter((item) => item.isActive !== false)
            .map((item): ReferenceOption => {
            const variants = Array.isArray(item.variants)
              ? (item.variants as { sku: string; color?: string; size?: string; isActive?: boolean }[])
                  .filter((v) => v.isActive !== false)
                  .map((v) => ({ sku: v.sku, label: [v.size, v.color].filter(Boolean).join(" / ") || v.sku }))
              : undefined;
            const code = item.itemCode ? `${String(item.itemCode)} · ` : "";
            return {
              value: String(reference.valueField ? item[reference.valueField] : item.id),
              label: `${reference.resource === "items" ? code : ""}${String(item[reference.labelField] ?? item.id)}`,
              detail: reference.detailField && item[reference.detailField] ? String(item[reference.detailField]) : undefined,
              variants: variants && variants.length > 0 ? variants : undefined,
            };
          }),
        ] as const;
      })
    )
      .then((entries) => {
        if (cancelled) return;
        setReferenceOptions(Object.fromEntries(entries));
        if (isEdit) return;
        // Preselect a default by label on a new record (e.g. the "Employee (Self Service)" role).
        setState((s) => {
          let next = s;
          for (const { key, reference } of refs) {
            if (!reference.defaultLabel || getPath(next, key)) continue;
            const match = (entries.find(([k]) => k === key)?.[1] ?? []).find((o) => o.label === reference.defaultLabel);
            if (match) next = setPath(next, key, match.value);
          }
          return next;
        });
      })
      .catch((err) => {
        // Surfaced rather than swallowed — an empty picker with no message
        // looks identical to "no data exists" and hides real failures.
        if (!cancelled) {
          setError(
            err instanceof ApiError ? `Could not load selection lists: ${err.message}` : "Could not load selection lists."
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [view, isEdit, config.salarySplit]);

  /**
   * Uploads (or removes) the photos changed on screen, once the record exists.
   * A failed upload doesn't undo the saved record: it is reported and the
   * photo stays pending so saving again retries it. Returns the new photo
   * stamps by field name.
   */
  async function sendImages(id: string): Promise<Record<string, string>> {
    const stamps: Record<string, string> = {};
    for (const field of view.sections.flatMap((s) => s.fields)) {
      const change = pendingImages[field.name];
      if (field.type !== "image" || !field.image || change === undefined) continue;
      const url = field.image.url.replace(":id", id);
      try {
        if (change === "remove") {
          await apiFetch(url, { method: "DELETE" });
          stamps[field.name] = "";
        } else {
          const body = new FormData();
          body.append("file", change);
          await apiFetch(url, { method: "POST", body });
          stamps[field.name] = new Date().toISOString();
        }
        setPendingImages((p) => ({ ...p, [field.name]: undefined }));
      } catch (err) {
        toast.error(`${config.singular} saved, but the ${field.label.toLowerCase()} was not`, err instanceof ApiError ? err.message : undefined);
      }
    }
    return stamps;
  }

  async function handleSubmit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    setFieldErrors({});

    const missing = missingRequired(view, state);
    if (missing.length > 0) {
      const names = missing.map((f) => f.label).join(", ");
      setError(`Fill in the required fields: ${names}`);
      setFieldErrors(Object.fromEntries(missing.map((f) => [f.name, "Required"])));
      toast.error("Fill in the required fields", names);
      goToField(missing[0].name);
      return;
    }
    const phones = badPhones(view, state);
    if (phones.length > 0) {
      setError(phones.map(([f, problem]) => `${f.label}: ${problem}`).join(". "));
      setFieldErrors(Object.fromEntries(phones.map(([f, problem]) => [f.name, problem])));
      goToField(phones[0][0].name);
      return;
    }
    // Then the browser's own checks (email and number formats).
    if (formRef.current && !formRef.current.reportValidity()) return;
    setSubmitting(true);

    try {
      const payload = buildPayload(view, state);

      if (isEdit) {
        const res = await apiFetch<unknown>(`${config.apiPath}/${recordId}`, { method: "PATCH", body: JSON.stringify(payload) });
        // A held change is not written yet; its pictures wait with the record as it is.
        const held = notifyHeld(toast, res);
        if (!held) await sendImages(recordId!);
        setDirty(false);
        if (!held) toast.success(`${config.singular} saved`);
        router.push(config.basePath);
      } else {
        const record = await apiFetch<{ id: string }>(config.apiPath, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        // Held for approval: there is no record yet to attach pictures to.
        const held = notifyHeld(toast, record);
        if (!held) await sendImages(record.id);
        setDirty(false);
        if (!held) toast.success(`${config.singular} created`);
        router.push(config.basePath);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (Array.isArray(err.errors)) {
          const next: Record<string, string> = {};
          for (const issue of err.errors as { path?: (string | number)[]; message: string }[]) {
            const key = issue.path?.join(".");
            if (key) next[key] = issue.message;
          }
          setFieldErrors(next);
          goToField(Object.keys(next)[0]);
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(cascade = false) {
    if (!recordId) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await apiFetch<unknown>(`${config.apiPath}/${recordId}${cascade ? "?cascade=1" : ""}`, { method: "DELETE" });
      setDirty(false);
      if (!notifyHeld(toast, res)) toast.success(`${config.singular} deleted`);
      router.push(config.basePath);
    } catch (err) {
      setConfirmDelete(false);
      setError(err instanceof ApiError ? err.message : "Failed to delete");
      setDeleting(false);
    }
  }

  function updateField(name: string, value: unknown) {
    // What was wrong with this field was about the old value.
    if (fieldErrors[name]) setFieldErrors((errs) => Object.fromEntries(Object.entries(errs).filter(([k]) => k !== name)));
    if (config.salarySplit && (name === "salaryStructureId" || name === "salaryAmount")) {
      // Someone whose heads were typed by hand: start the structure from what they earn now.
      const start = name === "salaryStructureId" && value && salaryBasis && !Number(formState.salaryAmount) ? amountFromHeads(formState, salaryBasis) : null;
      setState((s) => ({ ...s, [name]: value, ...(start ? { salaryAmount: start } : {}) }));
      setResplit(true);
      setDirty(true);
      return;
    }
    setState((s) => setPath(s, name, value));
    // Arms the before-unload warning so a half-typed record is not lost to a
    // stray tab close.
    setDirty(true);
  }

  /** Under the salary amount: what it comes to a month, why it can't be split, or that the heads have moved away from it. */
  function salaryNote() {
    if (!salary) return null;
    if (salary.problem) return <span className="fieldError">{salary.problem}</span>;
    if (salary.monthlyGross.lte(0)) return null;
    if (!resplit && !sameHeads(salary.heads, formState)) {
      return (
        <span className="hint">
          The heads below were changed after this amount was split (a salary revision or a new structure).{" "}
          <button type="button" className="textLink" style={{ border: 0, background: "none", padding: 0, font: "inherit", fontWeight: 600, cursor: "pointer" }} onClick={() => (setResplit(true), setDirty(true))}>
            Split again
          </button>
        </span>
      );
    }
    return salaryBasis === "ANNUAL" ? <span className="hint">₹{salary.monthlyGross.toString()} a month</span> : null;
  }

  function renderField(field: FieldConfig) {
    if (!isShown(field, state, config)) return null;
    // With a structure chosen the heads are worked out, not typed: one earnings / deductions sheet stands in for them.
    if (salary && (SALARY_HEADS.some((f) => f === field.name) || field.name === "extraHeads")) {
      if (field.name !== SALARY_HEADS[0]) return null;
      const headOptions = referenceOptions["extraHeads.code"] ?? [];
      return (
        <SalaryBreakdown
          key="salaryBreakdown"
          state={state}
          salary={salary}
          rules={payRules}
          rulesError={payRulesError}
          payslip={payslip}
          headName={(code) => payRules?.heads.find((h) => h.code === code)?.name ?? headOptions.find((o) => o.value === code)?.label ?? code}
        />
      );
    }
    const value = getPath(state, field.name);
    const error = fieldErrors[field.name];
    const salaryHead = salary ? SALARY_HEADS.find((f) => f === field.name) : undefined;
    const hint =
      salary && salaryHead ? salary.rules[salaryHead] : config.salarySplit && field.name === "salaryAmount" && salaryBasis ? (salaryBasis === "ANNUAL" ? "Per year" : "Per month") : field.hint;

    const control = (() => {
      if (field.compute) {
        const computed = COMPUTED_FIELDS[field.compute](state);
        return <input id={`f-${field.name}`} className="input" value={computed === undefined || computed === null ? "" : String(computed)} readOnly tabIndex={-1} aria-readonly="true" />;
      }
      if (field.variantOf) {
        const itemId = String(getPath(state, field.variantOf) ?? "");
        const variants = (referenceOptions[field.variantOf] ?? []).find((o) => o.value === itemId)?.variants ?? [];
        return (
          <Select
            id={`f-${field.name}`}
            aria-invalid={error ? true : undefined}
            className="select"
            value={String(value ?? "")}
            onChange={(e) => updateField(field.name, e.target.value)}
            disabled={variants.length === 0}
          >
            <option value="">{variants.length === 0 ? "No size/colour variants" : "— choose —"}</option>
            {variants.map((v) => (
              <option key={v.sku} value={v.sku}>
                {v.label} ({v.sku})
              </option>
            ))}
          </Select>
        );
      }
      switch (field.type) {
        case "date":
          return (
            <input
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="input"
              type="date"
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
              required={field.required}
            />
          );
        case "lines":
          return (
            <LinesEditor
              fieldName={field.name}
              columns={field.columns ?? []}
              value={(value as LineRow[]) ?? []}
              onChange={(rows) => updateField(field.name, rows)}
              options={referenceOptions}
              errors={fieldErrors}
              addLabel={field.addLabel}
              reorderable={field.reorderable}
              // The added salary heads follow the structure, like the built-in heads above them.
              readOnly={Boolean(salary) && field.name === "extraHeads"}
            />
          );
        case "textarea":
          return (
            <textarea
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="input"
              rows={3}
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
            />
          );
        case "select":
          return (
            <Select
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="select"
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
            >
              {field.options?.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          );
        case "reference":
          if (field.reference?.searchable) {
            return (
              <SearchSelect
                id={`f-${field.name}`}
                value={String(value ?? "")}
                options={referenceOptions[field.name] ?? []}
                onChange={(next) => updateField(field.name, next)}
                placeholder={field.placeholder}
                invalid={Boolean(error)}
              />
            );
          }
          return (
            <Select
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="select"
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
              required={field.required}
            >
              <option value="">{field.required ? "— choose —" : "— none —"}</option>
              {(referenceOptions[field.name] ?? []).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          );
        case "richText":
          return (
            <RichTextEditor
              id={`f-${field.name}`}
              value={String(value ?? "")}
              onChange={(html) => updateField(field.name, html)}
              fields={field.richText?.fields}
              invalid={Boolean(error)}
              readOnly={readOnly}
            />
          );
        case "multiReference":
          return (
            <MultiReferenceField
              id={`f-${field.name}`}
              value={Array.isArray(value) ? (value as string[]) : []}
              options={referenceOptions[field.name] ?? []}
              onChange={(next) => updateField(field.name, next)}
              invalid={Boolean(error)}
            />
          );
        case "image": {
          const stamp = String(value ?? "");
          const currentUrl = stamp && recordId && field.image ? `${field.image.url.replace(":id", recordId)}?v=${encodeURIComponent(stamp)}` : null;
          const nameForInitials = String(getPath(state, field.image?.fallbackFrom ?? "name") ?? "");
          return (
            <ImageField
              id={`f-${field.name}`}
              currentUrl={currentUrl}
              pending={pendingImages[field.name]}
              kind={field.image?.kind}
              fallback={nameForInitials
                .split(/\s+/)
                .filter(Boolean)
                .slice(0, 2)
                .map((w) => w[0]!.toUpperCase())
                .join("")}
              onChange={(next) => {
                setPendingImages((p) => ({ ...p, [field.name]: next }));
                setDirty(true);
              }}
            />
          );
        }
        case "checkbox":
          return (
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={Boolean(value)}
                onChange={(e) => updateField(field.name, e.target.checked)}
              />
              {field.label}
            </label>
          );
        case "variants":
          return (
            <VariantsEditor
              value={(value as VariantRow[]) ?? []}
              onChange={(rows) => updateField(field.name, rows)}
              skuPrefix={String(getPath(state, "name") ?? "")}
              categoryId={String(getPath(state, "categoryId") ?? "")}
            />
          );
        case "number":
          return (
            <input
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="input"
              type="number"
              step="any"
              value={value === undefined || value === null ? "" : String(value)}
              onChange={(e) => updateField(field.name, e.target.value)}
              required={field.required}
            />
          );
        case "money":
          return (
            <input
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="input"
              inputMode="decimal"
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
              required={field.required}
              readOnly={Boolean(salaryHead)}
            />
          );
        default:
          if (field.generate === "password") {
            return (
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  id={`f-${field.name}`}
                  aria-invalid={error ? true : undefined}
                  className="input cellMono"
                  value={String(value ?? "")}
                  onChange={(e) => updateField(field.name, e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                />
                <button type="button" className="button buttonSecondary buttonSm" onClick={() => updateField(field.name, generatePassword())}>
                  New
                </button>
              </div>
            );
          }
          return (
            <input
              id={`f-${field.name}`}
              aria-invalid={error ? true : undefined}
              className="input"
              type={field.type === "email" ? "email" : field.type === "tel" ? "tel" : "text"}
              inputMode={field.type === "tel" ? "tel" : undefined}
              maxLength={field.type === "tel" ? PHONE_MAX_LENGTH : undefined}
              value={String(value ?? "")}
              onChange={(e) => updateField(field.name, e.target.value)}
              onBlur={field.type === "tel" ? (e) => {
                const problem = e.target.value.trim() === "" ? null : phoneProblem(e.target.value);
                if (problem) setFieldErrors((errs) => ({ ...errs, [field.name]: problem }));
              } : undefined}
              placeholder={field.placeholder ?? (field.type === "tel" ? "98765 43210" : undefined)}
              required={field.required}
            />
          );
      }
    })();

    if (field.type === "lines") {
      // A table sharing its section with other fields gets its own label; alone, the section heading names it.
      const shared = view.sections.some((sec) => sec.fields.length > 1 && sec.fields.some((f) => f.name === field.name));
      return (
        <div key={field.name} className="fieldSpanFull" data-field={field.name}>
          {shared && (
            <div className="field" style={{ marginBottom: "0.375rem" }}>
              <label>
                {field.label}
                {field.hint && <span className="hint"> · {field.hint}</span>}
              </label>
            </div>
          )}
          {control}
        </div>
      );
    }

    if (field.type === "checkbox") {
      return (
        <div key={field.name} className={field.fullWidth ? "fieldSpanFull" : undefined} data-field={field.name}>
          {control}
        </div>
      );
    }

    return (
      <div key={field.name} className={`field ${field.fullWidth ? "fieldSpanFull" : ""}`} data-field={field.name} title={error === "Required" ? "This field is required" : undefined}>
        <label htmlFor={`f-${field.name}`}>
          {field.label}
          {field.required && <span className="req" aria-hidden>*</span>}
          {hint && <span className="hint"> · {hint}</span>}
        </label>
        {control}
        {config.salarySplit && field.name === "salaryAmount" && salaryNote()}
        {field.required && field.type === "reference" && !field.reference?.url && referenceOptions[field.name]?.length === 0 && (
          <span className="hint">
            None set up yet.{" "}
            <Link href={`/${field.reference!.resource}/new`} className="textLink">
              Add one
            </Link>{" "}
            first.
          </span>
        )}
        {/* A blank required field only gets the hover tooltip above; other problems are spelled out. */}
        {error && error !== "Required" && <span className="fieldError">{error}</span>}
      </div>
    );
  }

  if (loading) {
    return (
      <div aria-busy="true" style={{ display: "grid", gap: "1rem", maxWidth: "60rem" }}>
        <span className="skeleton" style={{ width: "14rem", height: "1.25rem" }} />
        <SkeletonBlock lines={4} />
        <SkeletonBlock lines={3} />
      </div>
    );
  }

  const singularLower = config.singular.toLowerCase();
  const sectionId = (label: string) => `section-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={config.basePath} className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <IconArrowLeft /> {config.title}
          </Link>
        }
        title={
          isEdit ? (
            <>
              {String(getPath(state, config.titleField ?? "name") ?? config.singular) || config.singular}
              {headerCode && headerCode !== String(getPath(state, config.titleField ?? "name") ?? "") && (
                <span className="pageTitleCount cellMono">{headerCode}</span>
              )}
            </>
          ) : (
            `New ${singularLower}`
          )
        }
        description={
          readOnly
            ? `Viewing this ${singularLower}. Choose Edit to make changes.`
            : isEdit
              ? `Changes apply to new documents. Documents already raised keep the details they were created with.`
              : MODULE_DESCRIPTIONS[config.key]
        }
        help={config.help}
        actions={
          readOnly
            ? canEdit && (
                <Button
                  component={Link}
                  href={`${config.basePath}/${recordId}`}
                  variant="contained"
                  size="small"
                  startIcon={<IconEdit />}
                  disableElevation
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  Edit
                </Button>
              )
            : isEdit && (
                <Button
                  variant="outlined"
                  color="error"
                  size="small"
                  onClick={() => setConfirmDelete(true)}
                  disabled={deleting}
                  startIcon={<IconTrash />}
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  Delete
                </Button>
              )
        }
      />

      <form ref={formRef} onSubmit={handleSubmit} noValidate>
        <div className={view.sections.length > 2 ? "formLayout" : undefined}>
          {view.sections.length > 2 && (
            <nav className="formNav" aria-label="Form sections">
              {view.sections.map((s) => (
                <a key={s.label} href={`#${sectionId(s.label)}`}>
                  {s.label}
                </a>
              ))}
            </nav>
          )}

          <div style={{ minWidth: 0, maxWidth: "62rem" }}>
            {error && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {error}
              </Alert>
            )}

            {/* View mode: a disabled fieldset turns every field inside read-only. */}
            <fieldset className="formFieldset" disabled={readOnly}>
              {view.sections.map((section) => (
                <section key={section.label} id={sectionId(section.label)} className="formSection">
                  <div className="formSectionHead">
                    <h2 className="formSectionTitle">{section.label}</h2>
                    {(section.description ?? SECTION_HINTS[section.label]) && <p className="formSectionDesc">{section.description ?? SECTION_HINTS[section.label]}</p>}
                  </div>
                  <div className="formSectionBody">
                    <div className="formGrid">{section.fields.map(renderField)}</div>
                  </div>
                </section>
              ))}
            </fieldset>

            {readOnly ? (
              <div className="formActionsBar">
                <span className="formActionsNote">View only</span>
                <Button
                  component={Link}
                  href={config.basePath}
                  variant="outlined"
                  color="inherit"
                  size="small"
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  Close
                </Button>
                {canEdit && (
                  <Button
                    component={Link}
                    href={`${config.basePath}/${recordId}`}
                    variant="contained"
                    size="small"
                    startIcon={<IconEdit />}
                    disableElevation
                    sx={{ textTransform: "none", fontWeight: 600 }}
                  >
                    Edit
                  </Button>
                )}
              </div>
            ) : (
            <div className="formActionsBar">
              <span className="formActionsNote">
                {dirty ? "Unsaved changes" : isEdit ? "All changes saved" : "Fields marked * are required"}
                <span className="hideMobile"> · Ctrl + S to save</span>
              </span>
              <Button
                component={Link}
                href={config.basePath}
                variant="outlined"
                color="inherit"
                size="small"
                sx={{ textTransform: "none", fontWeight: 600 }}
              >
                {isEdit ? "Close" : "Cancel"}
              </Button>
              <Button
                type="submit"
                variant="contained"
                size="small"
                disabled={submitting}
                startIcon={submitting ? <CircularProgress size={14} color="inherit" /> : undefined}
                disableElevation
                sx={{ textTransform: "none", fontWeight: 600 }}
              >
                {submitting ? "Saving…" : isEdit ? "Save changes" : `Create ${singularLower}`}
              </Button>
            </div>
            )}
          </div>
        </div>
      </form>

      {confirmDelete && (
        <DeleteDialog
          recordUrl={recordId ? `${config.apiPath}/${recordId}` : undefined}
          title={`Delete this ${singularLower}?`}
          message="It will be hidden from lists and pickers. Documents that already use it keep working — nothing is removed from the database."
          busy={deleting}
          error={null}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={handleDelete}
        />
      )}
    </>
  );
}

/** One-line purpose under each form section heading. */
const SECTION_HINTS: Record<string, string> = {
  "Basic details": "Name, identifiers and how to reach them.",
  "Account details": "How this account appears in the chart of accounts.",
  "Commercial terms": "Credit period, credit limit and the balance carried in from before.",
  "Agent details": "Contact details and the commission rate applied to their sales.",
  "Transporter details": "Used on delivery challans and e-way bills.",
  "Category details": "Categories can sit under a parent to form a hierarchy.",
  "Brand details": "The label products are sold under.",
  "Unit details": "Decimal places control how quantities in this unit can be entered.",
  "Pricing & tax": "Default prices on new documents, plus the HSN code and GST rate used to compute tax.",
  "Stock levels": "When stock falls to the reorder level, it shows up in low-stock alerts.",
  "Garment attributes": "Fabric, style, season and fit — used for filtering and reports.",
  "Size / colour variants": "Each size and colour combination is stocked and sold as its own SKU.",
  "Warehouse details": "Every stock movement is recorded against a warehouse.",
  "Branch details": "Documents are raised from a branch.",
};
