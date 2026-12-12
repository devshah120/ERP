"use client";

import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { IconPlus, IconDots, IconShield, IconUsers, IconCopy } from "@/components/icons";
import type { PlatformPermission } from "@/lib/platform/permissions";
import { saFetch, errMsg, fieldErrors } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, StatusBadge, Badge, Tabs, SkeletonRows, Empty, ErrorState, Dialog, ConfirmDialog, Field, Alert, useLoad, useToast } from "../_components/ui";
import { fmtRelative, fmtDate, initials } from "../_components/format";

interface Admin {
  id: string;
  email: string;
  name: string;
  roleKey: string;
  roleName: string;
  status: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  locked: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  activeSessions: number;
  createdAt: string;
}

interface Role {
  key: string;
  name: string;
  description: string;
  permissions: string[];
  system: boolean;
  locked: boolean;
  members: number;
}

export default function AdministratorsPage() {
  return (
    <Suspense>
      <Administrators />
    </Suspense>
  );
}

function Administrators() {
  const { can, me } = useMe();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab = sp.get("tab") === "roles" ? "roles" : "admins";
  const admins = useLoad(() => saFetch<{ items: Admin[] }>("/api/superadmin/admins"), []);
  const roles = useLoad(() => saFetch<{ items: Role[]; catalog: PlatformPermission[] }>("/api/superadmin/roles"), []);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (sp.get("new") === "1" && can("admins.manage")) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAdding(true);
      router.replace(pathname);
    }
  }, [sp, can, router, pathname]);

  if (!can("admins.view")) {
    return (
      <Card>
        <Empty title="Administrators aren't part of your role" />
      </Card>
    );
  }

  return (
    <>
      <PageHead
        title="Administrators"
        description="BondByte people who can use this console, and what each role allows."
        actions={
          tab === "admins" && can("admins.manage") ? (
            <button type="button" className="paBtn paBtnPrimary" onClick={() => setAdding(true)}>
              <IconPlus /> Add administrator
            </button>
          ) : undefined
        }
      />
      <Tabs
        tabs={[
          { key: "admins", label: "Administrators" },
          { key: "roles", label: "Roles and permissions" },
        ]}
        value={tab}
        onChange={(k) => router.replace(k === "roles" ? `${pathname}?tab=roles` : pathname)}
      />
      {tab === "admins" ? (
        <AdminTable admins={admins} roles={roles.data?.items ?? []} focus={sp.get("focus")} />
      ) : (
        <RolesPanel roles={roles} isOwner={me.isOwner} />
      )}
      {adding && roles.data && (
        <AddAdmin
          roles={roles.data.items}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            admins.reload();
            roles.reload();
          }}
        />
      )}
    </>
  );
}

type AdminAction = "edit" | "reset-password" | "reset-mfa" | "unlock" | "logout" | "disable" | "enable";

function AdminTable({ admins, roles, focus }: { admins: ReturnType<typeof useLoad<{ items: Admin[] }>>; roles: Role[]; focus: string | null }) {
  const { can, me } = useMe();
  const toast = useToast();
  const [menu, setMenu] = useState<string | null>(null);
  const [act, setAct] = useState<{ admin: Admin; action: AdminAction } | null>(null);
  const manage = can("admins.manage");

  async function run(admin: Admin, action: AdminAction, extra: Record<string, unknown> = {}) {
    if (action === "disable" || action === "enable") {
      await saFetch(`/api/superadmin/admins/${admin.id}`, { method: "PATCH", json: { status: action === "disable" ? "DISABLED" : "ACTIVE" } });
      toast.success(action === "disable" ? `${admin.name} can no longer sign in.` : `${admin.name} can sign in again.`);
    } else {
      await saFetch(`/api/superadmin/admins/${admin.id}/actions`, { method: "POST", json: { action, ...extra } });
      toast.success(
        action === "reset-mfa" ? "Two-step verification removed." : action === "unlock" ? "Account unlocked." : action === "logout" ? "Sessions ended." : "Done."
      );
    }
    admins.reload();
  }

  return (
    <Card flush>
      <div className="paTableWrap">
        <table className="paTable">
          <thead>
            <tr>
              <th>Administrator</th>
              <th>Role</th>
              <th>Status</th>
              <th>Two-step</th>
              <th>Last sign-in</th>
              <th className="r">Sessions</th>
              <th>Added</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          {admins.loading && !admins.data ? (
            <SkeletonRows rows={4} cols={8} />
          ) : (
            <tbody>
              {admins.data?.items.map((a) => (
                <tr key={a.id} style={focus === a.id ? { background: "var(--pa-accent-soft)" } : undefined}>
                  <td>
                    <div className="paCellMain">
                      <span className="paAvatar">{initials(a.name)}</span>
                      <div>
                        <div className="paCellTitle">
                          {a.name} {a.id === me.id && <span className="paMuted">(you)</span>}
                        </div>
                        <div className="paCellSub">{a.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className="paRow" style={{ gap: 6 }}>
                      {a.isOwner && <IconShield style={{ width: 14, height: 14, color: "var(--pa-accent)" }} />}
                      {a.roleName}
                    </span>
                  </td>
                  <td>
                    <span className="paRow" style={{ gap: 4 }}>
                      <StatusBadge status={a.status} />
                      {a.locked && <Badge kind="bad" plain>Locked</Badge>}
                      {a.mustChangePassword && <Badge kind="info" plain>Temporary password</Badge>}
                    </span>
                  </td>
                  <td>{a.mfaEnabled ? <Badge kind="ok">On</Badge> : <Badge kind="warn">Off</Badge>}</td>
                  <td>
                    <div>{fmtRelative(a.lastLoginAt)}</div>
                    {a.lastLoginIp && <div className="paCellSub paMono">{a.lastLoginIp}</div>}
                  </td>
                  <td className="r">{a.activeSessions}</td>
                  <td>{fmtDate(a.createdAt)}</td>
                  <td className="r" style={{ position: "relative" }}>
                    {manage && !a.isOwner && (
                      <div className="paMenuWrap">
                        <button type="button" className="paIconBtn" aria-label={`Actions for ${a.name}`} aria-haspopup="menu" onClick={() => setMenu(menu === a.id ? null : a.id)}>
                          <IconDots />
                        </button>
                        {menu === a.id && (
                          <div className="paMenu" role="menu" onClick={() => setMenu(null)}>
                            <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "edit" })}>
                              Change name or role
                            </button>
                            <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "reset-password" })}>
                              Set a temporary password
                            </button>
                            {a.mfaEnabled && (
                              <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "reset-mfa" })}>
                                Remove two-step verification
                              </button>
                            )}
                            {a.locked && (
                              <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "unlock" })}>
                                Unlock
                              </button>
                            )}
                            {a.activeSessions > 0 && (
                              <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "logout" })}>
                                End all sessions
                              </button>
                            )}
                            {a.id !== me.id &&
                              (a.status === "ACTIVE" ? (
                                <button type="button" className="paMenuItem paMenuItemDanger" role="menuitem" onClick={() => setAct({ admin: a, action: "disable" })}>
                                  Disable
                                </button>
                              ) : (
                                <button type="button" className="paMenuItem" role="menuitem" onClick={() => setAct({ admin: a, action: "enable" })}>
                                  Enable
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
      {menu && <div style={{ position: "fixed", inset: 0, zIndex: 40 }} onClick={() => setMenu(null)} />}
      {admins.error && <ErrorState message={admins.error} onRetry={admins.reload} />}

      {act?.action === "edit" && <EditAdmin admin={act.admin} roles={roles} onClose={() => setAct(null)} onDone={() => { setAct(null); admins.reload(); }} />}
      {act?.action === "reset-password" && <TempPassword admin={act.admin} onClose={() => setAct(null)} />}
      {act && ["reset-mfa", "unlock", "logout", "disable", "enable"].includes(act.action) && (
        <ConfirmDialog
          title={
            {
              "reset-mfa": `Remove ${act.admin.name}'s two-step verification?`,
              unlock: `Unlock ${act.admin.name}?`,
              logout: `End all of ${act.admin.name}'s sessions?`,
              disable: `Disable ${act.admin.name}?`,
              enable: `Enable ${act.admin.name}?`,
            }[act.action as string] ?? ""
          }
          description={
            {
              "reset-mfa": "For a lost phone. They are signed out and set it up again at next sign-in.",
              unlock: "They can try signing in again straight away.",
              logout: "They are signed out on every device.",
              disable: "They are signed out everywhere and can't sign in until enabled again. Their history stays.",
              enable: "They can sign in again with their current password.",
            }[act.action as string] ?? ""
          }
          confirmLabel={{ "reset-mfa": "Remove", unlock: "Unlock", logout: "End sessions", disable: "Disable", enable: "Enable" }[act.action as string] ?? "Confirm"}
          danger={act.action === "disable" || act.action === "reset-mfa"}
          onConfirm={() => run(act.admin, act.action)}
          onClose={() => setAct(null)}
        />
      )}
    </Card>
  );
}

function genPassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "@#$%&*!"];
  const all = sets.slice(0, 3).join("");
  const rnd = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  const chars = [...sets.map((s) => s[rnd(s.length)]), ...Array.from({ length: 12 }, () => all[rnd(all.length)])];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function assignable(roles: Role[], isOwner: boolean) {
  return roles.filter((r) => !r.locked && (isOwner || !r.permissions.includes("*")));
}

function AddAdmin({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }) {
  const { me } = useMe();
  const toast = useToast();
  const options = assignable(roles, me.isOwner);
  const [f, setF] = useState({ name: "", email: "", roleKey: options.find((r) => r.key === "READ_ONLY")?.key ?? options[0]?.key ?? "", password: genPassword() });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      await saFetch("/api/superadmin/admins", { method: "POST", json: f });
      setDone(true);
      toast.success(`${f.name} added.`);
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={done ? "Administrator added" : "Add an administrator"}
      description={done ? "Share the sign-in details over a trusted channel. The password isn't shown again." : "They sign in at /superadmin/login and must choose their own password first."}
      onClose={done ? onDone : onClose}
      busy={busy}
      width={560}
      footer={
        done ? (
          <button type="button" className="paBtn paBtnPrimary" onClick={onDone}>
            Done
          </button>
        ) : (
          <>
            <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" form="pa-add-admin" className="paBtn paBtnPrimary" disabled={busy || !f.roleKey} data-save>
              {busy && <span className="paSpin" />} Add administrator
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="paStack" style={{ gap: 10 }}>
          <div className="paCodes" style={{ gridTemplateColumns: "1fr" }}>
            <div>Sign in: {typeof window !== "undefined" ? window.location.origin : ""}/superadmin/login</div>
            <div>Email: {f.email}</div>
            <div>Temporary password: {f.password}</div>
          </div>
          <button
            type="button"
            className="paBtn"
            onClick={() => void navigator.clipboard?.writeText(`Sign in: ${window.location.origin}/superadmin/login\nEmail: ${f.email}\nTemporary password: ${f.password}`)}
          >
            <IconCopy /> Copy details
          </button>
        </div>
      ) : (
        <form id="pa-add-admin" onSubmit={save} className="paStack" noValidate>
          <div className="paFormGrid">
            <Field label="Name" required error={errors.name}>
              <input className="paInput" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="Work email" required error={errors.email}>
              <input className="paInput" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" />
            </Field>
            <Field label="Role" required className="span2" help={roles.find((r) => r.key === f.roleKey)?.description}>
              <select className="paSelect" value={f.roleKey} onChange={(e) => setF({ ...f, roleKey: e.target.value })}>
                {options.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Temporary password" required className="span2" help="At least 12 characters with upper and lower case, a digit and a symbol." error={errors.password}>
              <div className="paRow" style={{ flexWrap: "nowrap" }}>
                <input className="paInput paMono" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
                <button type="button" className="paBtn" onClick={() => setF({ ...f, password: genPassword() })}>
                  New
                </button>
              </div>
            </Field>
          </div>
          {error && <Alert kind="bad">{error}</Alert>}
        </form>
      )}
    </Dialog>
  );
}

function EditAdmin({ admin, roles, onClose, onDone }: { admin: Admin; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const { me } = useMe();
  const toast = useToast();
  const options = assignable(roles, me.isOwner);
  const [name, setName] = useState(admin.name);
  const [roleKey, setRoleKey] = useState(admin.roleKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const self = admin.id === me.id;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saFetch(`/api/superadmin/admins/${admin.id}`, { method: "PATCH", json: { name: name !== admin.name ? name : undefined, roleKey: roleKey !== admin.roleKey ? roleKey : undefined } });
      toast.success("Saved.");
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`Edit ${admin.name}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="pa-edit-admin" className="paBtn paBtnPrimary" disabled={busy || (name === admin.name && roleKey === admin.roleKey)} data-save>
            {busy && <span className="paSpin" />} Save
          </button>
        </>
      }
    >
      <form id="pa-edit-admin" onSubmit={save} className="paStack" noValidate>
        <Field label="Name">
          <input className="paInput" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Role" help={self ? "You can't change your own role." : "Changing the role signs them out, so the new permissions apply at once."}>
          <select className="paSelect" value={roleKey} onChange={(e) => setRoleKey(e.target.value)} disabled={self}>
            {[...options, ...(options.some((r) => r.key === admin.roleKey) ? [] : roles.filter((r) => r.key === admin.roleKey))].map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        {error && <Alert kind="bad">{error}</Alert>}
      </form>
    </Dialog>
  );
}

function TempPassword({ admin, onClose }: { admin: Admin; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState(genPassword);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      await saFetch(`/api/superadmin/admins/${admin.id}/actions`, { method: "POST", json: { action: "reset-password", password } });
      setDone(true);
      toast.success("Temporary password set.");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={`Temporary password for ${admin.name}`}
      description="They're signed out everywhere and must choose a new password at next sign-in."
      onClose={onClose}
      busy={busy}
      footer={
        done ? (
          <button type="button" className="paBtn paBtnPrimary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="paBtn paBtnDanger" onClick={go} disabled={busy}>
              {busy && <span className="paSpin" />} Set password
            </button>
          </>
        )
      }
    >
      <div className="paStack" style={{ gap: 10 }}>
        <div className="paRow" style={{ flexWrap: "nowrap" }}>
          <input className="paInput paMono" value={password} onChange={(e) => setPassword(e.target.value)} readOnly={done} aria-label="Temporary password" />
          <button type="button" className="paBtn" onClick={() => void navigator.clipboard?.writeText(password)}>
            <IconCopy /> Copy
          </button>
        </div>
        {error && <Alert kind="bad">{error}</Alert>}
      </div>
    </Dialog>
  );
}

// ── Roles ───────────────────────────────────────────────────────────────────

function RolesPanel({ roles, isOwner }: { roles: ReturnType<typeof useLoad<{ items: Role[]; catalog: PlatformPermission[] }>>; isOwner: boolean }) {
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const toast = useToast();
  if (roles.error) return <Card><ErrorState message={roles.error} onRetry={roles.reload} /></Card>;
  if (!roles.data) return <Card><SkeletonTable /></Card>;
  const catalog = roles.data.catalog;
  return (
    <div className="paStack">
      {!isOwner && <Alert kind="info">Only the Platform Owner can create or change roles.</Alert>}
      <div className="paSpread">
        <span className="paMuted">{roles.data.items.length} roles</span>
        {isOwner && (
          <button type="button" className="paBtn paBtnPrimary" onClick={() => setEditing("new")}>
            <IconPlus /> New role
          </button>
        )}
      </div>
      <div className="paGrid paGrid3">
        {roles.data.items.map((r) => (
          <Card
            key={r.key}
            title={
              <span className="paRow" style={{ gap: 6 }}>
                {r.name} {r.system && <span className="paTag">Built-in</span>}
              </span>
            }
            description={r.description}
          >
            <div className="paSpread" style={{ marginBottom: 10 }}>
              <span className="paRow paCellSub" style={{ gap: 4 }}>
                <IconUsers style={{ width: 14, height: 14 }} /> {r.members} administrator{r.members === 1 ? "" : "s"}
              </span>
              <span className="paCellSub">{r.permissions.includes("*") ? "Full access" : `${r.permissions.length} of ${catalog.length} permissions`}</span>
            </div>
            {isOwner && !r.locked && (
              <div className="paRow">
                <button type="button" className="paBtn paBtnSm" onClick={() => setEditing(r)}>
                  Edit permissions
                </button>
                {!r.system && (
                  <button type="button" className="paBtn paBtnSm paBtnGhost" style={{ color: "var(--pa-bad)" }} onClick={() => setDeleting(r)}>
                    Delete
                  </button>
                )}
              </div>
            )}
            {!isOwner && <PermList role={r} catalog={catalog} />}
          </Card>
        ))}
      </div>
      {editing && (
        <RoleEditor
          role={editing === "new" ? null : editing}
          catalog={catalog}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            roles.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete the ${deleting.name} role?`}
          description={deleting.members > 0 ? `${deleting.members} administrator(s) still have it: move them to another role first.` : "Nobody has this role. Deleting it can't be undone."}
          confirmLabel="Delete role"
          danger
          onConfirm={async () => {
            await saFetch(`/api/superadmin/roles/${deleting.key}`, { method: "DELETE" });
            toast.success("Role deleted.");
            roles.reload();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function SkeletonTable() {
  return (
    <table className="paTable">
      <SkeletonRows rows={3} cols={3} />
    </table>
  );
}

function PermList({ role, catalog }: { role: Role; catalog: PlatformPermission[] }) {
  if (role.permissions.includes("*")) return <span className="paCellSub">Every permission{role.key === "SUPER_ADMIN" ? " except editing roles" : ""}.</span>;
  const labels = catalog.filter((p) => role.permissions.includes(p.key)).map((p) => p.label);
  return (
    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "var(--pa-text-2)" }}>
      {labels.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

function RoleEditor({ role, catalog, onClose, onDone }: { role: Role | null; catalog: PlatformPermission[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const full = role?.permissions.includes("*") ?? false;
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [perms, setPerms] = useState<string[]>(full ? catalog.map((p) => p.key) : (role?.permissions ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => {
    const m = new Map<string, PlatformPermission[]>();
    for (const p of catalog) m.set(p.group, [...(m.get(p.group) ?? []), p]);
    return [...m.entries()];
  }, [catalog]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { name, description, permissions: full ? ["*"] : perms.filter((p) => p !== "roles.manage") };
      if (role) await saFetch(`/api/superadmin/roles/${role.key}`, { method: "PATCH", json: body });
      else await saFetch("/api/superadmin/roles", { method: "POST", json: body });
      toast.success(role ? "Role saved. It applies on each administrator's next request." : "Role created.");
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      drawer
      width={600}
      title={role ? `Edit ${role.name}` : "New role"}
      description="Every permission is checked on the server for every request."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="pa-role" className="paBtn paBtnPrimary" disabled={busy || name.trim().length < 2} data-save>
            {busy && <span className="paSpin" />} {role ? "Save role" : "Create role"}
          </button>
        </>
      }
    >
      <form id="pa-role" onSubmit={save} className="paStack" noValidate>
        <Field label="Name" required>
          <input className="paInput" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </Field>
        <Field label="Description">
          <input className="paInput" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
        </Field>
        {full ? (
          <Alert kind="info">This role has full access to every permission except editing roles, which stays with the Platform Owner.</Alert>
        ) : (
          groups.map(([group, items]) => (
            <div key={group} className="paPermGroup">
              <div className="paSpread">
                <h4>{group}</h4>
                <button
                  type="button"
                  className="paBtn paBtnGhost paBtnSm"
                  onClick={() => {
                    const keys = items.filter((p) => p.key !== "roles.manage").map((p) => p.key);
                    const all = keys.every((k) => perms.includes(k));
                    setPerms((xs) => (all ? xs.filter((x) => !keys.includes(x)) : [...new Set([...xs, ...keys])]));
                  }}
                >
                  Toggle all
                </button>
              </div>
              <div className="paStack" style={{ gap: 6 }}>
                {items.map((p) => (
                  <label key={p.key} className="paCheck" style={p.key === "roles.manage" ? { opacity: 0.55, cursor: "not-allowed" } : undefined}>
                    <input
                      type="checkbox"
                      disabled={p.key === "roles.manage"}
                      checked={p.key !== "roles.manage" && perms.includes(p.key)}
                      onChange={(e) => setPerms((xs) => (e.target.checked ? [...xs, p.key] : xs.filter((x) => x !== p.key)))}
                    />
                    <span>
                      {p.label} <span className="paMono paMuted">{p.key}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ))
        )}
        {error && <Alert kind="bad">{error}</Alert>}
      </form>
    </Dialog>
  );
}
