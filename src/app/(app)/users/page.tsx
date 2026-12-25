"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "../AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import StatusBadge from "@/components/ui/StatusBadge";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { initials } from "@/components/shell/UserMenu";
import { IconRefresh, IconPlus, IconCopy, IconAlertCircle, IconKey } from "@/components/icons";
import Select from "@/components/ui/Select";
import { phoneProblem, PHONE_MAX_LENGTH } from "@/lib/validation/phone";

interface UserRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: string;
  roleId: string | null;
  role: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

interface RoleOption {
  id: string;
  name: string;
  isActive: boolean;
}

function when(iso: string | null) {
  if (!iso) return "Never";
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  const time = d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return days === 0 ? `Today, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : time;
}

/** A password that satisfies the policy: upper, lower, digit, symbol, 12 chars. */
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

function fieldErrorsFrom(err: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (err instanceof ApiError && Array.isArray(err.errors)) {
    for (const issue of err.errors as { path?: (string | number)[]; message: string }[]) {
      if (issue.path?.length) out[issue.path.join(".")] = issue.message;
    }
  }
  return out;
}

/** Who can sign in to this workspace, and controls to add, edit and disable them. */
export default function UsersPage() {
  const { me, hasPermission } = useAuth();
  const toast = useToast();
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Edit dialog: setting a new password for someone else.
  const [pwOpen, setPwOpen] = useState(false);
  const [mustChange, setMustChange] = useState(true);
  const [passwordDone, setPasswordDone] = useState<{ email: string; password: string; mustChange: boolean } | null>(null);

  const canCreate = hasPermission("users.create");
  const canEdit = hasPermission("users.edit");
  const canDisable = hasPermission("users.disable");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await apiFetch<{ items: UserRow[] }>("/api/admin/users")).items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    apiFetch<{ items: RoleOption[] }>("/api/admin/roles")
      .then((r) => setRoles(r.items.filter((x) => x.isActive)))
      .catch(() => setRoles([]));
  }, [load]);

  useShortcutScope({ onRefresh: load, onNew: canCreate ? () => openInvite() : undefined });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !rows) return rows ?? [];
    return rows.filter((r) => [r.name, r.email, r.role ?? ""].some((v) => v.toLowerCase().includes(q)));
  }, [rows, query]);

  function resetForm(values: Record<string, string>) {
    setForm(values);
    setFormError(null);
    setFieldErrors({});
  }

  function openInvite() {
    resetForm({ name: "", email: "", phone: "", roleId: roles.find((r) => r.name !== "Owner")?.id ?? roles[0]?.id ?? "", password: generatePassword() });
    setCreated(null);
    setInviting(true);
  }

  function openEdit(u: UserRow) {
    resetForm({ name: u.name, phone: u.phone ?? "", roleId: u.roleId ?? "" });
    setPwOpen(false);
    setMustChange(true);
    setPasswordDone(null);
    setEditing(u);
  }

  /** Checks the phone before sending, so a bad number is caught without a round trip. */
  function phoneOk(): boolean {
    const problem = phoneProblem(form.phone ?? "");
    if (!problem) return true;
    setFormError(null);
    setFieldErrors({ phone: problem });
    return false;
  }

  async function submitInvite() {
    if (!phoneOk()) return;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const res = await apiFetch<{ email: string }>("/api/admin/users", { method: "POST", body: JSON.stringify(form) });
      setCreated({ email: res.email, password: form.password });
      toast.success("Employee added");
      load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not add the employee");
      setFieldErrors(fieldErrorsFrom(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit() {
    if (!editing) return;
    if (!phoneOk()) return;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    const { password, ...details } = form;
    const body = pwOpen ? { ...details, password, mustChangePassword: mustChange } : details;
    try {
      await apiFetch(`/api/admin/users/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      load();
      if (pwOpen) {
        // Keep the dialog open to hand over the new sign-in details.
        toast.success("Password changed", `${editing.name} has been signed out everywhere`);
        setPasswordDone({ email: editing.email, password, mustChange });
      } else {
        toast.success("Employee updated");
        setEditing(null);
      }
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not save");
      setFieldErrors(fieldErrorsFrom(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(u: UserRow, status: "ACTIVE" | "DISABLED") {
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      toast.success(status === "DISABLED" ? `${u.name} can no longer sign in` : `${u.name} can sign in again`);
      load();
    } catch (err) {
      toast.error("Couldn't change status", err instanceof ApiError ? err.message : undefined);
    }
  }

  function input(name: string, label: string, opts: { type?: string; hint?: string } = {}) {
    return (
      <div className="field">
        <label htmlFor={`u-${name}`}>
          {label}
          {opts.hint && <span className="hint"> · {opts.hint}</span>}
        </label>
        <input
          id={`u-${name}`}
          className="input"
          type={opts.type ?? "text"}
          value={form[name] ?? ""}
          aria-invalid={fieldErrors[name] ? true : undefined}
          inputMode={opts.type === "tel" ? "tel" : undefined}
          maxLength={opts.type === "tel" ? PHONE_MAX_LENGTH : undefined}
          placeholder={opts.type === "tel" ? "98765 43210" : undefined}
          onChange={(e) => {
            setForm((f) => ({ ...f, [name]: e.target.value }));
            if (fieldErrors[name]) setFieldErrors((errs) => Object.fromEntries(Object.entries(errs).filter(([k]) => k !== name)));
          }}
        />
        {fieldErrors[name] && <span className="fieldError">{fieldErrors[name]}</span>}
      </div>
    );
  }

  const roleSelect = (
    <div className="field">
      <label htmlFor="u-role">Role</label>
      <Select id="u-role" className="select" value={form.roleId ?? ""} onChange={(e) => setForm((f) => ({ ...f, roleId: e.target.value }))}>
        {roles.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </Select>
      {fieldErrors.roleId && <span className="fieldError">{fieldErrors.roleId}</span>}
    </div>
  );

  const tv = useTableView<UserRow>(
    "users",
    [
      { key: "name", label: "Employee", value: (r) => `${r.name} ${r.email}` },
      { key: "role", label: "Role" },
      { key: "phone", label: "Phone" },
      { key: "status", label: "Status", options: [{ value: "ACTIVE", label: "Active" }, { value: "DISABLED", label: "Disabled" }, { value: "LOCKED", label: "Locked" }] },
      { key: "lastLoginAt", label: "Last sign-in", type: "datetime" },
      { key: "createdAt", label: "Added", type: "datetime" },
      (canEdit || canDisable) && { key: "actions", label: "Actions", fixed: true },
    ],
    filtered
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const cols = canEdit || canDisable ? 7 : 6;

  return (
    <>
      <PageHeader
        title="Employees"
        count={rows?.length ?? null}
        description="Everyone who can sign in to this workspace, their role and when they were last active."
        actions={
          <>
            <Link href="/user-roles" className="button buttonSecondary">
              User roles
            </Link>
            {canCreate && (
              <button type="button" className="button buttonPrimary" onClick={openInvite}>
                <IconPlus /> Add employee
              </button>
            )}
          </>
        }
      />

      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder="Search name, email or role…" width="20rem" />
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} disabled={loading} aria-label="Refresh" title="Refresh (Ctrl + R)">
            {loading ? <span className="spinner" /> : <IconRefresh />}
          </button>
        </div>
      </div>

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Role</th>
              <th>Phone</th>
              <th>Status</th>
              <th>Last sign-in</th>
              <th>Added</th>
              {(canEdit || canDisable) && <th style={{ textAlign: "right" }}>Actions</th>}
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!rows && !error && <SkeletonRows columns={cols} rows={4} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load employees."} onRetry={load} />
                </td>
              </tr>
            )}
            {rows && filtered.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState variant="search" title="No matching employees" />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((u) => {
              const isSelf = u.id === me?.id;
              return (
                <tr key={u.id}>
                  <td>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.625rem" }}>
                      <span className="avatar">{initials(u.name)}</span>
                      <span>
                        <span className="cellPrimary">{u.name}</span>
                        {isSelf && <span className="badge badgeAccent badgePlain" style={{ marginLeft: "0.375rem" }}>You</span>}
                        <span className="cellSub">{u.email}</span>
                      </span>
                    </span>
                  </td>
                  <td>{u.role ?? <span className="cellMuted">—</span>}</td>
                  <td className="cellMuted tabular">{u.phone ?? "—"}</td>
                  <td>
                    <StatusBadge status={u.status} kind="active" />
                  </td>
                  <td className="cellMuted">{when(u.lastLoginAt)}</td>
                  <td className="cellMuted">{new Date(u.createdAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}</td>
                  {(canEdit || canDisable) && (
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {canEdit && (
                        <button type="button" className="button buttonGhost buttonSm" onClick={() => openEdit(u)}>
                          Edit
                        </button>
                      )}
                      {canDisable && !isSelf && u.status !== "DISABLED" && (
                        <button type="button" className="button buttonGhost buttonSm" style={{ color: "var(--danger)" }} onClick={() => setStatus(u, "DISABLED")}>
                          Disable
                        </button>
                      )}
                      {canDisable && !isSelf && u.status !== "ACTIVE" && (
                        <button type="button" className="button buttonGhost buttonSm" onClick={() => setStatus(u, "ACTIVE")}>
                          {u.status === "LOCKED" ? "Unlock" : "Enable"}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {inviting && (
        <Modal
          title={created ? "Employee added" : "Add employee"}
          saveKey={!created}
          subtitle={created ? "Share these sign-in details with them. The password is not shown again." : "They sign in with a temporary password you share with them."}
          onClose={() => setInviting(false)}
          busy={busy}
          footer={
            <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem" }}>
              <button type="button" className="button buttonSecondary" onClick={() => setInviting(false)} disabled={busy}>
                {created ? "Done" : "Cancel"}
              </button>
              {!created && (
                <button type="button" className="button buttonPrimary" onClick={submitInvite} disabled={busy}>
                  {busy && <span className="spinner" />} Add employee
                </button>
              )}
            </div>
          }
        >
          {created ? (
            <div style={{ display: "grid", gap: "0.75rem" }}>
              <dl className="settingsList">
                <div className="settingsRow">
                  <dt>Email (sign-in)</dt>
                  <dd className="cellMono">{created.email}</dd>
                </div>
                <div className="settingsRow">
                  <dt>Temporary password</dt>
                  <dd className="cellMono">{created.password}</dd>
                </div>
              </dl>
              <button
                type="button"
                className="button buttonSecondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(`Email: ${created.email}\nPassword: ${created.password}`);
                    toast.success("Sign-in details copied");
                  } catch {
                    toast.error("Couldn't copy", "Your browser blocked clipboard access.");
                  }
                }}
              >
                <IconCopy /> Copy sign-in details
              </button>
              <p className="fieldHint">Ask them to set their own password with “Forgot password” on the sign-in screen.</p>
            </div>
          ) : (
            <>
              {formError && (
                <div className="banner bannerError" style={{ marginBottom: "0.75rem" }}>
                  <IconAlertCircle />
                  <span>{formError}</span>
                </div>
              )}
              <div className="formGrid">
                {input("name", "Full name")}
                {input("email", "Email", { type: "email", hint: "used to sign in" })}
                {input("phone", "Phone", { type: "tel" })}
                {roleSelect}
                <div className="field">
                  <label htmlFor="u-password">Temporary password</label>
                  <div style={{ display: "flex", gap: "0.375rem" }}>
                    <input id="u-password" className="input cellMono" value={form.password ?? ""} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
                    <button type="button" className="button buttonSecondary buttonSm" onClick={() => setForm((f) => ({ ...f, password: generatePassword() }))}>
                      New
                    </button>
                  </div>
                  {fieldErrors.password && <span className="fieldError">{fieldErrors.password}</span>}
                </div>
              </div>
            </>
          )}
        </Modal>
      )}

      {editing && (
        <Modal
          title={`Edit ${editing.name}`}
          subtitle={editing.email}
          onClose={() => setEditing(null)}
          busy={busy}
          footer={
            passwordDone ? (
              <div style={{ marginLeft: "auto" }}>
                <button type="button" className="button buttonPrimary" onClick={() => setEditing(null)}>
                  Done
                </button>
              </div>
            ) : (
              <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem" }}>
                <button type="button" className="button buttonSecondary" onClick={() => setEditing(null)} disabled={busy}>
                  Cancel
                </button>
                <button type="button" className="button buttonPrimary" onClick={submitEdit} disabled={busy}>
                  {busy && <span className="spinner" />} Save
                </button>
              </div>
            )
          }
        >
          {passwordDone ? (
            <div style={{ display: "grid", gap: "0.875rem" }}>
              <p style={{ margin: 0 }}>The new password is saved and {editing.name} has been signed out on every device. Share these details with them privately:</p>
              <dl className="settingsList" style={{ margin: 0 }}>
                <div className="settingsRow">
                  <dt>Email (sign-in)</dt>
                  <dd className="cellMono">{passwordDone.email}</dd>
                </div>
                <div className="settingsRow">
                  <dt>New password</dt>
                  <dd className="cellMono">{passwordDone.password}</dd>
                </div>
              </dl>
              <button
                type="button"
                className="button buttonSecondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(`Email: ${passwordDone.email}\nPassword: ${passwordDone.password}`);
                    toast.success("Sign-in details copied");
                  } catch {
                    toast.error("Couldn't copy", "Your browser blocked clipboard access.");
                  }
                }}
              >
                <IconCopy /> Copy sign-in details
              </button>
              <p className="fieldHint" style={{ margin: 0 }}>
                {passwordDone.mustChange
                  ? "They will be asked to choose their own password when they next sign in."
                  : "They can keep using this password until they change it."}
              </p>
            </div>
          ) : (
            <>
              {formError && (
                <div className="banner bannerError" style={{ marginBottom: "0.75rem" }}>
                  <IconAlertCircle />
                  <span>{formError}</span>
                </div>
              )}
              <div className="formGrid">
                {input("name", "Full name")}
                {input("phone", "Phone", { type: "tel" })}
                {editing.id !== me?.id && roleSelect}
              </div>
              {editing.id !== me?.id && <p className="fieldHint" style={{ marginTop: "0.75rem" }}>Changing the role signs them out so the new access applies at once.</p>}

              <div style={{ marginTop: "1rem", paddingTop: "1rem", borderTop: "1px solid var(--border)" }}>
                {editing.id === me?.id ? (
                  <p className="fieldHint" style={{ margin: 0 }}>
                    To change your own password, use <Link href="/change-password">Change password</Link>.
                  </p>
                ) : !pwOpen ? (
                  <button
                    type="button"
                    className="button buttonSecondary buttonSm"
                    onClick={() => {
                      setPwOpen(true);
                      setForm((f) => ({ ...f, password: generatePassword() }));
                    }}
                  >
                    <IconKey /> Change password
                  </button>
                ) : (
                  <div style={{ display: "grid", gap: "0.625rem" }}>
                    <div className="field">
                      <label htmlFor="u-new-password">New password</label>
                      <div style={{ display: "flex", gap: "0.375rem" }}>
                        <input
                          id="u-new-password"
                          className="input cellMono"
                          value={form.password ?? ""}
                          autoComplete="new-password"
                          spellCheck={false}
                          aria-invalid={fieldErrors.password ? true : undefined}
                          onChange={(e) => {
                            setForm((f) => ({ ...f, password: e.target.value }));
                            if (fieldErrors.password) setFieldErrors((errs) => Object.fromEntries(Object.entries(errs).filter(([k]) => k !== "password")));
                          }}
                        />
                        <button type="button" className="button buttonSecondary buttonSm" onClick={() => setForm((f) => ({ ...f, password: generatePassword() }))}>
                          New
                        </button>
                        <button
                          type="button"
                          className="button buttonGhost buttonSm"
                          onClick={() => {
                            setPwOpen(false);
                            setForm(({ password: _drop, ...rest }) => {
                              void _drop;
                              return rest;
                            });
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                      {fieldErrors.password ? (
                        <span className="fieldError">{fieldErrors.password}</span>
                      ) : (
                        <span className="fieldHint">At least 8 characters with an uppercase letter, a lowercase letter, a digit and a symbol.</span>
                      )}
                    </div>
                    <label className="checkboxRow">
                      <input type="checkbox" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
                      Ask them to choose their own password at next sign-in
                    </label>
                    <p className="fieldHint" style={{ margin: 0 }}>Saving signs them out on every device.</p>
                  </div>
                )}
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
