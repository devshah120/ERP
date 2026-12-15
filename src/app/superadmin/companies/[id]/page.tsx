"use client";

import { Suspense, useState } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { IconDownload, IconKey, IconPause, IconCheckCircle, IconCopy } from "@/components/icons";
import { saFetch, errMsg } from "../../_components/api";
import { useMe } from "../../_components/Shell";
import { PageHead, Card, StatusBadge, ProductTags, OrgMark, Badge, Tabs, ErrorState, Skeleton, ConfirmDialog, Dialog, Field, Alert, useLoad, useToast } from "../../_components/ui";
import type { OrgDetail } from "./types";
import { OverviewTab, DetailsTab, SubscriptionTab, UsersTab, UsageTab, ActivityTab, SecurityTab } from "./tabs";

type TabKey = "overview" | "details" | "subscription" | "users" | "usage" | "activity" | "security";

export default function OrganizationPage() {
  return (
    <Suspense>
      <Organization />
    </Suspense>
  );
}

function Organization() {
  const { id } = useParams<{ id: string }>();
  const { can } = useMe();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const toast = useToast();
  const { data: org, error, loading, reload, setData } = useLoad(() => saFetch<OrgDetail>(`/api/superadmin/companies/${id}`), [id]);
  const [confirm, setConfirm] = useState<"suspend" | "activate" | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  const tabs: { key: TabKey; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "details", label: "Business information" },
    { key: "subscription", label: "Products & subscription" },
    { key: "users", label: "Users" },
    { key: "usage", label: "Usage & limits" },
    { key: "activity", label: "Activity" },
    ...(can("orgs.security") ? [{ key: "security" as const, label: "Security" }] : []),
  ];
  const tab = (tabs.find((t) => t.key === sp.get("tab"))?.key ?? "overview") as TabKey;
  const setTab = (k: TabKey) => router.replace(`${pathname}${k === "overview" ? "" : `?tab=${k}`}`, { scroll: false });

  async function setStatus(status: "ACTIVE" | "SUSPENDED", reason: string) {
    const next = await saFetch<OrgDetail>(`/api/superadmin/companies/${id}`, { method: "PATCH", json: { status: { status, reason: reason || undefined } } });
    setData(next);
    toast.success(status === "SUSPENDED" ? "Organization suspended. Its users are signed out within 15 minutes." : "Organization is active.");
  }

  if (error) {
    return (
      <>
        <PageHead title="Organization" crumbs={[{ href: "/superadmin/companies", label: "Organizations" }]} />
        <Card>
          <ErrorState message={error} onRetry={reload} />
        </Card>
      </>
    );
  }
  if (!org || loading) {
    return (
      <>
        <Skeleton w={260} h={30} />
        <div style={{ height: 20 }} />
        <Skeleton h={300} />
      </>
    );
  }

  const pending = org.status === "PENDING_VERIFICATION";
  return (
    <>
      <PageHead
        crumbs={[{ href: "/superadmin/companies", label: "Organizations" }, { label: org.legalName }]}
        title={
          <span className="paRow" style={{ gap: 12 }}>
            <OrgMark name={org.legalName} logoUrl={org.logoUrl} large />
            <span>
              {org.legalName}
              <span className="paRow" style={{ gap: 6, marginTop: 4, fontSize: 13, fontWeight: 400 }}>
                <StatusBadge status={org.status} />
                <ProductTags products={org.products} />
                {org.plan && <span className="paTag">{org.plan}</span>}
                {org.expired && <Badge kind="bad" plain>Subscription expired</Badge>}
                <CopyId id={org.id} />
              </span>
            </span>
          </span>
        }
        actions={
          <>
            {can("orgs.export") && (
              <a className="paBtn" href={`/api/superadmin/companies/export?q=${org.id}`} download>
                <IconDownload /> Export
              </a>
            )}
            {can("orgs.owner-password") && org.owner && (
              <button type="button" className="paBtn" onClick={() => setResetOpen(true)}>
                <IconKey /> Reset owner password
              </button>
            )}
            {can("orgs.suspend") &&
              (org.status === "ACTIVE" ? (
                <button type="button" className="paBtn" style={{ color: "var(--pa-bad)" }} onClick={() => setConfirm("suspend")}>
                  <IconPause /> Suspend
                </button>
              ) : (
                <button type="button" className="paBtn paBtnPrimary" onClick={() => setConfirm("activate")}>
                  <IconCheckCircle /> {pending ? "Verify and activate" : "Activate"}
                </button>
              ))}
          </>
        }
      />

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === "overview" && <OverviewTab org={org} onChange={reload} />}
      {tab === "details" && <DetailsTab org={org} onSaved={setData} />}
      {tab === "subscription" && <SubscriptionTab org={org} onSaved={setData} />}
      {tab === "users" && <UsersTab id={org.id} />}
      {tab === "usage" && <UsageTab org={org} />}
      {tab === "activity" && <ActivityTab id={org.id} />}
      {tab === "security" && <SecurityTab id={org.id} />}

      {confirm === "suspend" && (
        <ConfirmDialog
          title={`Suspend ${org.legalName}?`}
          description="Nobody in this workspace can sign in, on the web or in the app, until it's activated again. Their data is kept."
          confirmLabel="Suspend organization"
          danger
          requireText={org.domain}
          reasonLabel="Reason (kept in the administrative log)"
          reasonRequired
          onConfirm={(reason) => setStatus("SUSPENDED", reason)}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === "activate" && (
        <ConfirmDialog
          title={pending ? `Verify and activate ${org.legalName}?` : `Activate ${org.legalName}?`}
          description={pending ? "The workspace becomes active and the owner's email is marked as verified, so they can sign in." : "Its users can sign in again."}
          confirmLabel={pending ? "Verify and activate" : "Activate"}
          reasonLabel="Note (optional)"
          onConfirm={(reason) => setStatus("ACTIVE", reason)}
          onClose={() => setConfirm(null)}
        />
      )}
      {resetOpen && org.owner && <ResetOwnerPassword id={org.id} ownerEmail={org.owner.email} onClose={() => setResetOpen(false)} />}
    </>
  );
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="paTag"
      style={{ cursor: "pointer", gap: 4 }}
      title="Copy organization ID"
      onClick={() => {
        void navigator.clipboard?.writeText(id);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <IconCopy style={{ width: 12, height: 12 }} />
      <span className="paMono">{copied ? "Copied" : id}</span>
    </button>
  );
}

function strongPassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "@#$%&*!"];
  const all = sets.slice(0, 3).join("");
  const rnd = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  const chars = [...sets.map((s) => s[rnd(s.length)]), ...Array.from({ length: 10 }, () => all[rnd(all.length)])];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function ResetOwnerPassword({ id, ownerEmail, onClose }: { id: string; ownerEmail: string; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState(strongPassword);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await saFetch(`/api/superadmin/companies/${id}/owner-password`, { method: "POST", json: { password } });
      setDone(true);
      toast.success("Owner password reset.");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Reset the owner's password"
      description={<>Sets a temporary password on <strong>{ownerEmail}</strong>, unlocks the login and signs it out everywhere. They must choose a new one at next sign-in.</>}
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
            <button type="button" className="paBtn paBtnDanger" onClick={go} disabled={busy || password.length < 8}>
              {busy && <span className="paSpin" />} Reset password
            </button>
          </>
        )
      }
    >
      <div className="paStack" style={{ gap: 12 }}>
        <Field label="Temporary password" help="Share it with the owner over a trusted channel. It isn't shown again.">
          <div className="paRow" style={{ flexWrap: "nowrap" }}>
            <input className="paInput paMono" value={password} onChange={(e) => setPassword(e.target.value)} readOnly={done} />
            <button type="button" className="paBtn" onClick={() => void navigator.clipboard?.writeText(password)}>
              <IconCopy /> Copy
            </button>
            {!done && (
              <button type="button" className="paBtn" onClick={() => setPassword(strongPassword())}>
                New
              </button>
            )}
          </div>
        </Field>
        {done && <Alert kind="info">Done. The owner signs in with this password and is then asked to set their own.</Alert>}
        {error && <Alert kind="bad">{error}</Alert>}
      </div>
    </Dialog>
  );
}
