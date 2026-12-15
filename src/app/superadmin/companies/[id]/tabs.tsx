"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { IconEdit, IconPin, IconTrash, IconClose } from "@/components/icons";
import { PRODUCTS, PRODUCT_LABELS, PLANS } from "@/lib/products";
import { saFetch, errMsg, fieldErrors, qs } from "../../_components/api";
import { useMe } from "../../_components/Shell";
import { Card, StatusBadge, Badge, Empty, ErrorState, Skeleton, SkeletonRows, Dialog, Field, Alert, Pager, ConfirmDialog, useLoad, useToast } from "../../_components/ui";
import { ChartCard, columnsOption } from "../../_components/charts";
import { fmtNum, fmtDate, fmtDateTime, fmtRelative, fmtBytes, actionLabel, ymd } from "../../_components/format";
import type { OrgDetail, AuditRow } from "./types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function Meter({ value, max }: { value: number; max: number | null }) {
  if (!max) return <span className="paCellSub">No limit</span>;
  const pct = Math.min(100, Math.round((value / max) * 100));
  return (
    <div>
      <div className="paMeter" data-level={pct >= 100 ? "bad" : pct >= 85 ? "warn" : undefined} role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label="Employees used">
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="paCellSub num" style={{ marginTop: 4 }}>
        {fmtNum(value)} of {fmtNum(max)} ({pct}%)
      </div>
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────

export function OverviewTab({ org, onChange }: { org: OrgDetail; onChange: () => void }) {
  return (
    <div className="paGrid paGridMain">
      <div className="paStack">
        <div className="paGrid paGrid2">
          <Card title="Owner">
            {org.owner ? (
              <dl className="paDl">
                <dt>Name</dt>
                <dd>{org.owner.name}</dd>
                <dt>Login email</dt>
                <dd>{org.owner.email}</dd>
                <dt>Phone</dt>
                <dd>{org.owner.phone || "—"}</dd>
                <dt>Login</dt>
                <dd className="paRow">
                  <StatusBadge status={org.owner.status} />
                  {!org.owner.emailVerified && <Badge kind="warn" plain>Email not verified</Badge>}
                  {org.owner.mustChangePassword && <Badge kind="info" plain>Temporary password</Badge>}
                </dd>
                <dt>Last sign-in</dt>
                <dd>{fmtRelative(org.owner.lastLoginAt)}</dd>
              </dl>
            ) : (
              <Empty title="No owner login found" />
            )}
          </Card>
          <Card title="Subscription">
            <dl className="paDl">
              <dt>Plan</dt>
              <dd>{org.plan ?? "—"}</dd>
              <dt>Products</dt>
              <dd>{org.products.join(" + ")}</dd>
              <dt>Ends</dt>
              <dd>
                {org.subscriptionEndsAt ? (
                  <span className="paRow">
                    {fmtDate(org.subscriptionEndsAt)}
                    {org.expired ? <Badge kind="bad" plain>Expired</Badge> : org.daysLeft !== null && org.daysLeft <= 30 && <Badge kind="warn" plain>{org.daysLeft} days left</Badge>}
                  </span>
                ) : (
                  "No expiry"
                )}
              </dd>
              <dt>Employees</dt>
              <dd>
                <Meter value={org.employeeCount} max={org.maxEmployees} />
              </dd>
              <dt>Users</dt>
              <dd className="num">{fmtNum(org.userCount)}</dd>
              <dt>Registered</dt>
              <dd>
                {fmtDate(org.createdAt)} <span className="paCellSub">({org.provisionedBy === "SUPERADMIN" ? "created by BondByte" : "self sign-up"})</span>
              </dd>
              <dt>Last activity</dt>
              <dd>{fmtRelative(org.lastActivityAt)}</dd>
            </dl>
          </Card>
        </div>
        <Notes id={org.id} />
      </div>
      <AccountProfile org={org} onChange={onChange} />
    </div>
  );
}

function AccountProfile({ org, onChange }: { org: OrgDetail; onChange: () => void }) {
  const { can } = useMe();
  const toast = useToast();
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const admins = useLoad(
    () => (can("admins.view") ? saFetch<{ items: { id: string; name: string; email: string; status: string }[] }>("/api/superadmin/admins") : Promise.resolve({ items: [] })),
    []
  );
  const editable = can("orgs.edit");

  async function save(body: { tags?: string[]; accountManagerId?: string | null }) {
    setBusy(true);
    try {
      await saFetch(`/api/superadmin/companies/${org.id}/profile`, { method: "PUT", json: body });
      onChange();
      toast.success("Saved.");
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Account" description="Internal only. The customer never sees these.">
      <div className="paStack">
        <Field label="Account manager">
          {editable && can("admins.view") ? (
            <select
              className="paSelect"
              value={org.accountManager?.id ?? ""}
              disabled={busy}
              onChange={(e) => void save({ accountManagerId: e.target.value || null })}
            >
              <option value="">Not assigned</option>
              {admins.data?.items
                .filter((a) => a.status === "ACTIVE" || a.id === org.accountManager?.id)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.email})
                  </option>
                ))}
            </select>
          ) : (
            <span>{org.accountManager ? `${org.accountManager.name} (${org.accountManager.email})` : "Not assigned"}</span>
          )}
        </Field>
        <Field label="Tags" help={editable ? "Lower-case labels, e.g. key-account, gst-pending." : undefined}>
          <div className="paTags">
            {org.tags.length === 0 && <span className="paMuted">No tags</span>}
            {org.tags.map((t) => (
              <span key={t} className="paTag" style={{ gap: 4 }}>
                {t}
                {editable && (
                  <button type="button" className="paIconBtn" style={{ width: 16, height: 16 }} aria-label={`Remove tag ${t}`} disabled={busy} onClick={() => void save({ tags: org.tags.filter((x) => x !== t) })}>
                    <IconClose style={{ width: 12, height: 12 }} />
                  </button>
                )}
              </span>
            ))}
          </div>
          {editable && (
            <form
              className="paRow"
              style={{ flexWrap: "nowrap", marginTop: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                const t = tag.trim().toLowerCase();
                if (!t || org.tags.includes(t)) return;
                setTag("");
                void save({ tags: [...org.tags, t] });
              }}
            >
              <input className="paInput" value={tag} onChange={(e) => setTag(e.target.value)} maxLength={30} placeholder="Add a tag" aria-label="New tag" />
              <button type="submit" className="paBtn" disabled={busy || !tag.trim()}>
                Add
              </button>
            </form>
          )}
        </Field>
        <dl className="paDl">
          <dt>Workspace</dt>
          <dd className="paMono">{org.domain}</dd>
          <dt>Currency</dt>
          <dd>{org.currency}</dd>
          <dt>Time zone</dt>
          <dd>{org.timeZone}</dd>
        </dl>
      </div>
    </Card>
  );
}

interface Note {
  id: string;
  body: string;
  pinned: boolean;
  authorName: string;
  authorId: string;
  createdAt: string;
}

function Notes({ id }: { id: string }) {
  const { me, can } = useMe();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => saFetch<{ items: Note[] }>(`/api/superadmin/companies/${id}/notes`), [id]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Note | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await saFetch(`/api/superadmin/companies/${id}/notes`, { method: "POST", json: { body } });
      setBody("");
      reload();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function pin(n: Note) {
    try {
      await saFetch(`/api/superadmin/companies/${id}/notes/${n.id}`, { method: "PATCH", json: { pinned: !n.pinned } });
      reload();
    } catch (err) {
      toast.error(errMsg(err));
    }
  }

  return (
    <Card title="Internal notes" description="Visible to BondByte administrators only." flush>
      {can("orgs.edit") && (
        <form onSubmit={add} className="paCardBody" style={{ borderBottom: "1px solid var(--pa-border)" }}>
          <textarea className="paTextarea" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a note: a call, a promise made, something to follow up" maxLength={4000} aria-label="New note" />
          <div className="paSpread" style={{ marginTop: 8 }}>
            <span className="paCellSub">{body.length > 0 ? `${body.length} / 4000` : ""}</span>
            <button type="submit" className="paBtn paBtnPrimary paBtnSm" disabled={busy || !body.trim()}>
              {busy && <span className="paSpin" />} Add note
            </button>
          </div>
        </form>
      )}
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <div className="paCardBody">
          <Skeleton h={48} />
        </div>
      ) : data.items.length === 0 ? (
        <Empty title="No notes yet" />
      ) : (
        <ul className="paList">
          {data.items.map((n) => (
            <li key={n.id} className="paListItem" style={{ alignItems: "flex-start" }}>
              <div className="paListGrow">
                <div style={{ whiteSpace: "pre-wrap" }}>{n.body}</div>
                <div className="paCellSub" style={{ marginTop: 4 }}>
                  {n.pinned && <Badge kind="info" plain>Pinned</Badge>} {n.authorName} · {fmtDateTime(n.createdAt)}
                </div>
              </div>
              {can("orgs.edit") && (
                <div className="paRow" style={{ gap: 2 }}>
                  <button type="button" className="paIconBtn" aria-label={n.pinned ? "Unpin note" : "Pin note"} onClick={() => void pin(n)}>
                    <IconPin />
                  </button>
                  {(n.authorId === me.id || me.isOwner) && (
                    <button type="button" className="paIconBtn" aria-label="Delete note" onClick={() => setDeleting(n)}>
                      <IconTrash />
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this note?"
          description="It disappears from the notes list. The administrative log keeps a copy."
          confirmLabel="Delete note"
          danger
          onConfirm={async () => {
            await saFetch(`/api/superadmin/companies/${id}/notes/${deleting.id}`, { method: "PATCH", json: { delete: true } });
            reload();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </Card>
  );
}

// ── Business information ────────────────────────────────────────────────────

export function DetailsTab({ org, onSaved }: { org: OrgDetail; onSaved: (o: OrgDetail) => void }) {
  const { can } = useMe();
  const [editing, setEditing] = useState(false);
  return (
    <Card
      title="Business information"
      description="The company's profile as the workspace shows it. Currency, time zone and financial year are set by the customer."
      actions={
        can("orgs.edit") ? (
          <button type="button" className="paBtn paBtnSm" onClick={() => setEditing(true)}>
            <IconEdit /> Edit
          </button>
        ) : undefined
      }
    >
      <dl className="paDl">
        <dt>Legal name</dt>
        <dd>{org.legalName}</dd>
        <dt>Trade name</dt>
        <dd>{org.tradeName}</dd>
        <dt>Business type</dt>
        <dd>{org.businessType}</dd>
        <dt>Company email</dt>
        <dd>{org.email}</dd>
        <dt>Phone</dt>
        <dd>{org.phone || "—"}</dd>
        <dt>Address</dt>
        <dd>{[org.address, org.city, org.state, org.country].filter(Boolean).join(", ") || "—"}</dd>
        <dt>GSTIN</dt>
        <dd className="paMono">{org.gstin ?? "—"}</dd>
        <dt>Registration number</dt>
        <dd>{org.registrationNumber ?? "—"}</dd>
        <dt>Currency</dt>
        <dd>{org.currency}</dd>
        <dt>Time zone</dt>
        <dd>{org.timeZone}</dd>
        <dt>Financial year starts</dt>
        <dd>{MONTHS[org.financialYearStartMonth - 1]}</dd>
        <dt>Last changed</dt>
        <dd>{fmtDateTime(org.updatedAt)}</dd>
      </dl>
      {editing && <EditDetails org={org} onClose={() => setEditing(false)} onSaved={(o) => { onSaved(o); setEditing(false); }} />}
    </Card>
  );
}

function EditDetails({ org, onClose, onSaved }: { org: OrgDetail; onClose: () => void; onSaved: (o: OrgDetail) => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    legalName: org.legalName,
    tradeName: org.tradeName,
    businessType: org.businessType,
    email: org.email,
    phone: org.phone ?? "",
    country: org.country,
    state: org.state,
    city: org.city,
    address: org.address,
    gstin: org.gstin ?? "",
    registrationNumber: org.registrationNumber ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const o = await saFetch<OrgDetail>(`/api/superadmin/companies/${org.id}`, { method: "PATCH", json: { details: f } });
      toast.success("Business information saved.");
      onSaved(o);
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const input = (k: keyof typeof f, label: string, opts: { required?: boolean; span?: boolean; type?: string } = {}) => (
    <Field label={label} required={opts.required} error={errors[k]} className={opts.span ? "span2" : undefined}>
      <input className="paInput" type={opts.type ?? "text"} value={f[k]} onChange={set(k)} aria-invalid={Boolean(errors[k])} />
    </Field>
  );

  return (
    <Dialog
      drawer
      width={600}
      title="Edit business information"
      description="Changes show in the workspace at once and are recorded in both logs."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="pa-edit-org" className="paBtn paBtnPrimary" disabled={busy} data-save>
            {busy && <span className="paSpin" />} Save changes
          </button>
        </>
      }
    >
      <form id="pa-edit-org" onSubmit={save} className="paStack" noValidate>
        <div className="paFormGrid">
          {input("legalName", "Legal name", { required: true, span: true })}
          {input("tradeName", "Trade name", { required: true })}
          {input("businessType", "Business type", { required: true })}
          {input("email", "Company email", { required: true, type: "email" })}
          {input("phone", "Phone", { type: "tel" })}
          {input("address", "Address", { span: true })}
          {input("city", "City")}
          {input("state", "State")}
          {input("country", "Country", { required: true })}
          {input("gstin", "GSTIN")}
          {input("registrationNumber", "Registration number")}
        </div>
        <Alert kind="info">The owner&apos;s login email is separate and doesn&apos;t change here.</Alert>
        {error && <Alert kind="bad">{error}</Alert>}
      </form>
    </Dialog>
  );
}

// ── Products & subscription ─────────────────────────────────────────────────

export function SubscriptionTab({ org, onSaved }: { org: OrgDetail; onSaved: (o: OrgDetail) => void }) {
  const { can } = useMe();
  const toast = useToast();
  const editable = can("orgs.subscription");
  const [products, setProducts] = useState<string[]>(org.products);
  const [plan, setPlan] = useState(org.plan ?? "STARTER");
  const [limit, setLimit] = useState(org.maxEmployees === null ? "" : String(org.maxEmployees));
  const [ends, setEnds] = useState(org.subscriptionEndsAt ? ymd(org.subscriptionEndsAt) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quick, setQuick] = useState<{ kind: "extend" | "trial"; days: number } | null>(null);
  const history = useLoad(() => saFetch<{ items: AuditRow[] }>(`/api/superadmin/companies/${org.id}/activity?action=subscription&limit=50`), [org.id, org.updatedAt]);

  const planOptions = [...new Set([...PLANS, ...(org.plan ? [org.plan] : [])])];
  const dirty =
    products.slice().sort().join() !== org.products.slice().sort().join() ||
    plan !== (org.plan ?? "STARTER") ||
    limit !== (org.maxEmployees === null ? "" : String(org.maxEmployees)) ||
    ends !== (org.subscriptionEndsAt ? ymd(org.subscriptionEndsAt) : "");
  const turningOffHr = org.products.includes("HRMS") && !products.includes("HRMS");
  const limitBelow = limit !== "" && Number(limit) < org.employeeCount;

  async function patch(subscription: Record<string, unknown>, message: string) {
    const o = await saFetch<OrgDetail>(`/api/superadmin/companies/${org.id}`, { method: "PATCH", json: { subscription } });
    onSaved(o);
    toast.success(message);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await patch({ products, plan, maxEmployees: limit === "" ? null : Number(limit), subscriptionEndsAt: ends || null }, "Subscription saved. Signed-in users see it within 15 minutes.");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="paGrid paGridMain">
      <Card title="Products and limits" description="What the workspace can use. Sign-in, product access and the employee limit are enforced on the server.">
        <form onSubmit={save} className="paStack" noValidate>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }} disabled={!editable || busy}>
            <legend className="paLabel" style={{ marginBottom: 8 }}>
              Products
            </legend>
            <div className="paGrid paGrid2" style={{ gap: 8 }}>
              {PRODUCTS.map((p) => (
                <label key={p} className="paCheck paPermGroup">
                  <input type="checkbox" checked={products.includes(p)} onChange={(e) => setProducts((xs) => (e.target.checked ? [...xs, p] : xs.filter((x) => x !== p)))} />
                  <span>
                    <strong style={{ fontWeight: 500 }}>{p}</strong>
                    <span className="paCellSub" style={{ display: "block" }}>
                      {PRODUCT_LABELS[p]}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="paFormGrid" style={{ marginTop: 14 }}>
              <Field label="Plan">
                <select className="paSelect" value={plan} onChange={(e) => setPlan(e.target.value)}>
                  {planOptions.map((p) => (
                    <option key={p} value={p}>
                      {p.charAt(0) + p.slice(1).toLowerCase()}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Employee limit" help="Blank = no limit. Checked when HR adds or imports employees." error={limitBelow ? `They already have ${org.employeeCount} active employees: no new ones until some leave.` : undefined}>
                <input className="paInput" type="number" min={1} max={100000} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" />
              </Field>
              <Field label="Subscription ends" help="Blank = no expiry. Sign-in stops after this day.">
                <input className="paInput" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
              </Field>
            </div>
          </fieldset>
          {products.length === 0 && <Alert kind="bad">Keep at least one product.</Alert>}
          {turningOffHr && <Alert kind="warn">Removing HRMS hides every HR screen from this workspace. Its HR data is kept and returns if HRMS is turned on again.</Alert>}
          {!org.products.includes("HRMS") && products.includes("HRMS") && <Alert kind="info">Turning HRMS on creates the HR starter setup: shifts, leave types, departments and the HR roles.</Alert>}
          {error && <Alert kind="bad">{error}</Alert>}
          {editable && (
            <div className="paRow" style={{ justifyContent: "flex-end" }}>
              <button type="submit" className="paBtn paBtnPrimary" disabled={!dirty || busy || products.length === 0} data-save>
                {busy && <span className="paSpin" />} Save subscription
              </button>
            </div>
          )}
        </form>
      </Card>

      <div className="paStack">
        {editable && (
          <Card title="Quick changes">
            <div className="paStack" style={{ gap: 10 }}>
              <div>
                <div className="paLabel">Extend the subscription</div>
                <div className="paHelp" style={{ marginBottom: 6 }}>
                  {org.subscriptionEndsAt ? `From ${org.expired ? "today" : fmtDate(org.subscriptionEndsAt)}.` : "Set an end date first: this one has no expiry."}
                </div>
                <div className="paRow">
                  {[30, 90, 365].map((d) => (
                    <button key={d} type="button" className="paBtn paBtnSm" disabled={!org.subscriptionEndsAt} onClick={() => setQuick({ kind: "extend", days: d })}>
                      +{d === 365 ? "1 year" : `${d} days`}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="paLabel">Start a trial</div>
                <div className="paHelp" style={{ marginBottom: 6 }}>
                  Plan becomes Trial, ending that many days from today.
                </div>
                <div className="paRow">
                  {[7, 14, 30].map((d) => (
                    <button key={d} type="button" className="paBtn paBtnSm" onClick={() => setQuick({ kind: "trial", days: d })}>
                      {d} days
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        )}
        <Card title="Subscription history" flush>
          {history.error ? (
            <ErrorState message={history.error} onRetry={history.reload} />
          ) : !history.data ? (
            <div className="paCardBody">
              <Skeleton h={60} />
            </div>
          ) : history.data.items.length === 0 ? (
            <Empty title="No changes since it was created" />
          ) : (
            <div className="paCardBody">
              <Timeline items={history.data.items} />
            </div>
          )}
        </Card>
      </div>

      {quick && (
        <ConfirmDialog
          title={quick.kind === "extend" ? `Extend by ${quick.days} days?` : `Start a ${quick.days}-day trial?`}
          description={quick.kind === "extend" ? "The end date moves out. Products and plan don't change." : "The plan becomes Trial and the subscription ends after the trial. Products don't change."}
          confirmLabel={quick.kind === "extend" ? "Extend" : "Start trial"}
          onConfirm={() => patch(quick.kind === "extend" ? { extendDays: quick.days } : { trialDays: quick.days }, quick.kind === "extend" ? "Subscription extended." : "Trial started.")}
          onClose={() => setQuick(null)}
        />
      )}
    </div>
  );
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.join(" + ") || "—";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDate(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function Timeline({ items }: { items: AuditRow[] }) {
  return (
    <ul className="paTimeline">
      {items.map((e) => {
        const keys = [...new Set([...Object.keys(e.before ?? {}), ...Object.keys(e.after ?? {})])];
        return (
          <li key={e.id} data-failed={!e.success}>
            <div className="paSpread" style={{ alignItems: "flex-start" }}>
              <strong style={{ fontWeight: 500 }}>{actionLabel(e.action)}</strong>
              <span className="paCellSub" title={new Date(e.createdAt).toLocaleString()}>
                {fmtDateTime(e.createdAt)}
              </span>
            </div>
            <div className="paCellSub">
              {e.actorEmail}
              {e.ip ? ` · ${e.ip}` : ""}
            </div>
            {keys.length > 0 && e.before && (
              <table className="paTable" style={{ marginTop: 6, border: "1px solid var(--pa-border)", borderRadius: 6 }}>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k}>
                      <td className="paCellSub" style={{ width: "30%" }}>{k}</td>
                      <td style={{ textDecoration: "line-through", color: "var(--pa-text-3)" }}>{show(e.before?.[k])}</td>
                      <td>{show(e.after?.[k])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {e.message && <div style={{ marginTop: 4 }}>“{e.message}”</div>}
          </li>
        );
      })}
    </ul>
  );
}

// ── Users ───────────────────────────────────────────────────────────────────

interface OrgUser {
  id: string;
  name: string;
  email: string;
  status: string;
  group: string | null;
  lastLoginAt: string | null;
  locked: boolean;
  createdAt: string;
}

export function UsersTab({ id }: { id: string }) {
  const { data, error, loading, reload } = useLoad(() => saFetch<{ items: OrgUser[]; total: number }>(`/api/superadmin/companies/${id}/users`), [id]);
  return (
    <Card title="Users" description="The workspace's logins. View only: the owner manages users and roles from the workspace." flush>
      <div className="paTableWrap">
        <table className="paTable">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last sign-in</th>
              <th>Added</th>
            </tr>
          </thead>
          {loading ? (
            <SkeletonRows rows={4} cols={6} />
          ) : (
            <tbody>
              {data?.items.map((u) => (
                <tr key={u.id}>
                  <td className="paCellTitle">{u.name}</td>
                  <td>{u.email}</td>
                  <td>{u.group ?? "—"}</td>
                  <td className="paRow">
                    <StatusBadge status={u.status} />
                    {u.locked && <Badge kind="bad" plain>Locked out</Badge>}
                  </td>
                  <td>{fmtRelative(u.lastLoginAt)}</td>
                  <td>{fmtDate(u.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.items.length === 0 && <Empty title="No users" />}
    </Card>
  );
}

// ── Usage & limits ──────────────────────────────────────────────────────────

interface Usage {
  users: { total: number; byStatus: Record<string, number>; activeLast30Days: number };
  roles: number;
  employees: { active: number; limit: number | null };
  storage: { bytes: number; files: number };
  products: string[];
  months: { month: string; logins: number; activeUsers: number }[];
}

export function UsageTab({ org }: { org: OrgDetail }) {
  const { data, error, reload } = useLoad(() => saFetch<Usage>(`/api/superadmin/companies/${org.id}/usage`), [org.id]);
  if (error) return <Card><ErrorState message={error} onRetry={reload} /></Card>;
  if (!data) return <Skeleton h={240} />;
  const labels = data.months.map((m) => new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }));
  return (
    <div className="paStack">
      <div className="paKpis">
        <div className="paKpi">
          <div className="paKpiLabel">Users</div>
          <div className="paKpiValue">{fmtNum(data.users.total)}</div>
          <div className="paKpiNote">{fmtNum(data.users.byStatus.ACTIVE ?? 0)} active</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Signed in, last 30 days</div>
          <div className="paKpiValue">{fmtNum(data.users.activeLast30Days)}</div>
          <div className="paKpiNote">{data.users.total ? Math.round((data.users.activeLast30Days / data.users.total) * 100) : 0}% of users</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Active employees</div>
          <div className="paKpiValue">{fmtNum(data.employees.active)}</div>
          <div className="paKpiNote">{data.employees.limit ? `Limit ${fmtNum(data.employees.limit)}` : "No limit"}</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Files stored</div>
          <div className="paKpiValue">{fmtBytes(data.storage.bytes)}</div>
          <div className="paKpiNote">{fmtNum(data.storage.files)} files</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Roles</div>
          <div className="paKpiValue">{fmtNum(data.roles)}</div>
        </div>
      </div>
      <div className="paGrid paGridMain">
        <ChartCard
          title="Sign-ins per month"
          description="Successful workspace sign-ins, last 6 months."
          option={columnsOption(labels, [{ name: "Sign-ins", data: data.months.map((m) => m.logins) }])}
          table={{ columns: ["Month", "Sign-ins", "People"], rows: data.months.map((m, i) => [labels[i], m.logins, m.activeUsers]) }}
          empty={data.months.every((m) => m.logins === 0)}
          height={220}
        />
        <Card title="Limits">
          <dl className="paDl">
            <dt>Employees</dt>
            <dd>
              <Meter value={data.employees.active} max={data.employees.limit} />
            </dd>
            <dt>Products</dt>
            <dd>{data.products.join(" + ")}</dd>
            <dt>Users by status</dt>
            <dd>
              {Object.entries(data.users.byStatus).map(([s, n]) => (
                <div key={s} className="paSpread">
                  <StatusBadge status={s} />
                  <span className="num">{fmtNum(n)}</span>
                </div>
              ))}
            </dd>
          </dl>
        </Card>
      </div>
    </div>
  );
}

// ── Activity ────────────────────────────────────────────────────────────────

export function ActivityTab({ id }: { id: string }) {
  const { can } = useMe();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad(() => saFetch<{ items: AuditRow[]; total: number; page: number; limit: number }>(`/api/superadmin/companies/${id}/activity${qs({ page })}`), [id, page]);
  return (
    <Card
      title="Activity"
      description="Everything BondByte administrators did to this organization. The workspace's own activity stays private to it."
      flush
      actions={can("audit.view") ? <Link className="paBtn paBtnSm" href={`/superadmin/audit-logs?businessId=${id}`}>Open in audit log</Link> : undefined}
    >
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <div className="paCardBody">
          <Skeleton h={80} />
        </div>
      ) : data.items.length === 0 ? (
        <Empty title="No administrator activity yet" />
      ) : (
        <>
          <div className="paCardBody">
            <Timeline items={data.items} />
          </div>
          <Pager page={data.page} limit={data.limit} total={data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

// ── Security ────────────────────────────────────────────────────────────────

interface OrgSecurity {
  failedLogins7d: number;
  failedLogins30d: number;
  lockedUsers: number;
  events: { id: string; user: string; event: string; reason: string | null; ip: string | null; createdAt: string }[];
}

export function SecurityTab({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => saFetch<OrgSecurity>(`/api/superadmin/companies/${id}/security`), [id]);
  if (error) return <Card><ErrorState message={error} onRetry={reload} /></Card>;
  if (!data) return <Skeleton h={240} />;
  return (
    <div className="paStack">
      <div className="paKpis">
        <div className="paKpi">
          <div className="paKpiLabel">Failed sign-ins, 7 days</div>
          <div className="paKpiValue">{fmtNum(data.failedLogins7d)}</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Failed sign-ins, 30 days</div>
          <div className="paKpiValue">{fmtNum(data.failedLogins30d)}</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Locked logins</div>
          <div className="paKpiValue">{fmtNum(data.lockedUsers)}</div>
          <div className="paKpiNote">{data.lockedUsers > 0 ? "Owner can unlock, or reset the owner's password" : "None"}</div>
        </div>
      </div>
      <Card title="Recent sign-in events" description="The last 30 sign-in events of this workspace's users." flush>
        {data.events.length === 0 ? (
          <Empty title="No sign-in events yet" />
        ) : (
          <div className="paTableWrap">
            <table className="paTable">
              <thead>
                <tr>
                  <th>When</th>
                  <th>User</th>
                  <th>Event</th>
                  <th>Detail</th>
                  <th>IP address</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td className="num">{fmtDateTime(e.createdAt)}</td>
                    <td>{e.user || "—"}</td>
                    <td>
                      <Badge kind={e.event === "LOGIN_SUCCESS" ? "ok" : e.event === "LOGIN_FAILED" || e.event === "ACCOUNT_LOCKED" ? "bad" : undefined}>{actionLabel(e.event.toLowerCase())}</Badge>
                    </td>
                    <td className="paCellSub">{e.reason ?? ""}</td>
                    <td className="paMono">{e.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

