"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import { apiFetch, ApiError } from "@/lib/api/client";
import { isHeld } from "@/lib/approvals/catalog";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useUnsavedChangesWarning } from "@/lib/shortcuts/ShortcutProvider";
import { SETTINGS_SECTIONS } from "@/lib/settings/definitions";
import PageHeader from "@/components/ui/PageHeader";
import { SkeletonBlock } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import SimpleField from "@/components/forms/SimpleField";
import { IconArrowLeft, IconInfo, IconChevronDown } from "@/components/icons";
import AccessDenied from "@/components/ui/AccessDenied";
import { PERMISSION_MODULES } from "@/lib/auth/permissionCatalog";
import type { FieldConfig } from "@/lib/resources/ui/types";

/** One settings section as an editable form: shown with the section's view permission, editable with its edit permission. */
export default function SettingsFormView({ sectionKey }: { sectionKey: string }) {
  const section = SETTINGS_SECTIONS[sectionKey];
  const { hasPermission } = useAuth();
  const toast = useToast();
  const canEdit = hasPermission(section.editPermission);
  const canView = canEdit || hasPermission(section.viewPermission);
  const rightsLabel = PERMISSION_MODULES.get(section.editPermission.split(".")[0])?.label ?? section.title;

  const [values, setValues] = useState<Record<string, unknown> | null>(null);
  const [options, setOptions] = useState<Record<string, { value: string; label: string }[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Accordion: the first group starts open. Tabs: the first tab shows.
  const [openGroup, setOpenGroup] = useState<string | null>(section.groups?.[0]?.title ?? null);
  const [tab, setTab] = useState(section.groups?.[0]?.title ?? "");

  useEffect(() => {
    let cancelled = false;
    apiFetch<Record<string, unknown>>(`/api/settings/${section.key}`)
      .then((v) => !cancelled && setValues(v))
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Could not load settings"));

    const refs = section.fields.filter((f) => (f.type === "reference" || f.type === "multiReference") && f.reference);
    Promise.all(
      refs.map(async (f) => {
        const res = await apiFetch<{ items: Record<string, unknown>[] }>(`/api/masters/${f.reference!.resource}?pageSize=200&status=ACTIVE`);
        return [f.name, res.items.map((i) => ({ value: String(i.id), label: String(i[f.reference!.labelField] ?? i.id) }))] as const;
      })
    )
      .then((entries) => !cancelled && setOptions(Object.fromEntries(entries)))
      .catch(() => {
        /* the picker stays empty; saving still works */
      });
    return () => {
      cancelled = true;
    };
  }, [section]);

  useUnsavedChangesWarning(dirty && !saving);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!values || !canEdit) return;
    setSaving(true);
    setError(null);
    setFieldErrors({});
    try {
      const saved = await apiFetch<Record<string, unknown>>(`/api/settings/${section.key}`, {
        method: "PUT",
        body: JSON.stringify(values),
      });
      if (isHeld(saved)) {
        // Held for approval: show the settings as they still are.
        setValues(await apiFetch<Record<string, unknown>>(`/api/settings/${section.key}`));
        setDirty(false);
        toast.info("Sent for approval", saved.approvalMessage);
        return;
      }
      setValues(saved);
      setDirty(false);
      toast.success(`${section.title} saved`);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (Array.isArray(err.errors)) {
          const next: Record<string, string> = {};
          for (const issue of err.errors as { path?: (string | number)[]; message: string }[]) {
            if (issue.path?.length) next[issue.path.join(".")] = issue.message;
          }
          setFieldErrors(next);
        }
      } else setError("Could not save settings");
    } finally {
      setSaving(false);
    }
  }

  function renderField(f: FieldConfig) {
    // A field that depends on a box above it (showWhen) appears only while that box has one of the listed values.
    if (f.showWhen && !f.showWhen.values.includes(String(values?.[f.showWhen.field] ?? ""))) return null;
    return (
      <SimpleField
        key={f.name}
        field={f}
        value={values?.[f.name]}
        options={options[f.name]}
        error={fieldErrors[f.name]}
        onChange={(v) => {
          setValues((s) => ({ ...(s ?? {}), [f.name]: v }));
          setDirty(true);
        }}
      />
    );
  }

  if (!canView) return <AccessDenied detail={`Opening ${section.title} needs the ${rightsLabel} · view permission.`} />;

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={section.back?.href ?? "/settings"} className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <IconArrowLeft /> {section.back?.label ?? "Settings"}
          </Link>
        }
        title={section.title}
        description={section.description}
        help={section.help}
      />

      <div style={{ maxWidth: "62rem" }}>
        <div className="banner bannerInfo" style={{ marginBottom: "1rem" }}>
          <IconInfo />
          <span>
            <strong>Where this applies:</strong> {section.usedBy}
          </span>
        </div>
        {!canEdit && (
          <div className="banner bannerLocked" style={{ marginBottom: "1rem" }}>
            <span>You can view these settings. Changing them needs the {rightsLabel} · edit permission.</span>
          </div>
        )}
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}

        {!values && !error && <SkeletonBlock lines={5} />}

        {values && (
          <form onSubmit={save}>
            <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
              {section.groups && section.tabs ? (
                <>
                  <div className="tabBar" role="tablist">
                    {section.groups.map((g) => {
                      const hasError = g.fields.some((n) => fieldErrors[n]);
                      return (
                        <button key={g.title} type="button" role="tab" className="tabBarItem" aria-selected={tab === g.title} onClick={() => setTab(g.title)}>
                          {g.title}
                          {hasError && <span className="fieldError" aria-label="has an error"> •</span>}
                        </button>
                      );
                    })}
                  </div>
                  {section.groups
                    .filter((g) => g.title === tab)
                    .map((g) => (
                      <section key={g.title} className="formSection">
                        {g.description && (
                          <div className="formSectionHead">
                            <div className="formSectionDesc">{g.description}</div>
                          </div>
                        )}
                        <div className="formSectionBody">
                          <div className="formGrid">
                            {g.fields
                              .map((n) => section.fields.find((f) => f.name === n))
                              .filter((f): f is FieldConfig => Boolean(f))
                              .map(renderField)}
                          </div>
                        </div>
                      </section>
                    ))}
                </>
              ) : section.groups ? (
                section.groups.map((g) => {
                  const open = openGroup === g.title;
                  const fields = g.fields.map((n) => section.fields.find((f) => f.name === n)).filter((f): f is FieldConfig => Boolean(f));
                  const hasError = fields.some((f) => fieldErrors[f.name]);
                  return (
                    <section key={g.title} className="formSection settingsAccordion">
                      <button type="button" className="settingsAccordionHead" aria-expanded={open || hasError} onClick={() => setOpenGroup(open ? null : g.title)}>
                        <span>
                          <span className="formSectionTitle">{g.title}</span>
                          {g.description && <span className="formSectionDesc" style={{ display: "block" }}>{g.description}</span>}
                        </span>
                        <IconChevronDown style={{ transform: open || hasError ? "rotate(180deg)" : undefined }} />
                      </button>
                      {(open || hasError) && (
                        <div className="formSectionBody">
                          <div className="formGrid">{fields.map(renderField)}</div>
                        </div>
                      )}
                    </section>
                  );
                })
              ) : (
                <section className="formSection">
                  <div className="formSectionBody">
                    <div className="formGrid">{section.fields.map(renderField)}</div>
                  </div>
                </section>
              )}
            </fieldset>
            {canEdit && (
              <div className="formActionsBar">
                <span className="formActionsNote">
                  {dirty ? "Unsaved changes" : "All changes saved"}
                  <span className="hideMobile"> · Ctrl + S to save</span>
                </span>
                <Button
                  type="submit"
                  data-save
                  variant="contained"
                  size="small"
                  disabled={saving || !dirty}
                  startIcon={saving ? <CircularProgress size={14} color="inherit" /> : undefined}
                  disableElevation
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  {saving ? "Saving…" : "Save settings"}
                </Button>
              </div>
            )}
          </form>
        )}
      </div>
    </>
  );
}
