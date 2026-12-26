"use client";

import { Suspense, useState, type FormEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { IconSearch, IconRefresh } from "@/components/icons";
import { saFetch, errMsg, qs } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, Badge, Tabs, SkeletonRows, Empty, ErrorState, Field, Alert, Pager, Skeleton, useLoad, useToast, useDebounced } from "../_components/ui";
import { SessionsTable } from "../_components/sessions";
import { fmtDateTime, actionLabel, fmtNum } from "../_components/format";

interface EventRow {
  id: string;
  adminId: string | null;
  email: string;
  event: string;
  ip: string | null;
  userAgent: string | null;
  reason: string | null;
  suspicious: boolean;
  createdAt: string;
}

interface Policy {
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  requireMfa: boolean;
  ipAllowlist: string[];
  maxFailedAttempts: number;
  lockoutMinutes: number;
}

const BAD = new Set(["LOGIN_FAILED", "MFA_FAILED", "ACCOUNT_LOCKED", "IP_BLOCKED"]);

export default function SecurityPage() {
  return (
    <Suspense>
      <Security />
    </Suspense>
  );
}

function Security() {
  const { can } = useMe();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab = (["events", "sessions", "policy"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "events") as "events" | "sessions" | "policy";
  if (!can("security.view")) {
    return (
      <Card>
        <Empty title="Security isn't part of your role">Your own sessions are on the My account page.</Empty>
      </Card>
    );
  }
  return (
    <>
      <PageHead title="Security" description="Console sign-ins, live sessions and the rules every administrator signs in under." />
      <Tabs
        tabs={[
          { key: "events", label: "Sign-in history" },
          { key: "sessions", label: "Active sessions" },
          { key: "policy", label: "Policy" },
        ]}
        value={tab}
        onChange={(k) => router.replace(k === "events" ? pathname : `${pathname}?tab=${k}`)}
      />
      {tab === "events" && <Events />}
      {tab === "sessions" && <Sessions />}
      {tab === "policy" && <PolicyForm />}
    </>
  );
}

function Events() {
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [event, setEvent] = useState("");
  const [suspicious, setSuspicious] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const params = qs({ q: dq, event, suspicious: suspicious ? 1 : null, from, to, page });
  const { data, error, loading, reload } = useLoad(
    () => saFetch<{ items: EventRow[]; total: number; page: number; limit: number; summary: Record<string, number> }>(`/api/superadmin/security/events${params}`),
    [params]
  );
  const s = data?.summary;
  return (
    <div className="paStack">
      <div className="paKpis">
        <div className="paKpi">
          <div className="paKpiLabel">Failed sign-ins, 24 h</div>
          <div className="paKpiValue">{s ? fmtNum(s.failed24h) : <Skeleton w={40} h={24} />}</div>
        </div>
        <button type="button" className="paKpi" style={{ textAlign: "left", border: 0, background: suspicious ? "var(--pa-accent-soft)" : "transparent", cursor: "pointer", font: "inherit" }} onClick={() => { setSuspicious((x) => !x); setPage(1); }} aria-pressed={suspicious}>
          <div className="paKpiLabel">New-address sign-ins, 7 days</div>
          <div className="paKpiValue">{s ? fmtNum(s.suspicious7d) : <Skeleton w={40} h={24} />}</div>
          <div className="paKpiNote">{suspicious ? "Showing only these" : "Select to filter"}</div>
        </button>
        <div className="paKpi">
          <div className="paKpiLabel">Locked administrators</div>
          <div className="paKpiValue">{s ? fmtNum(s.locked) : <Skeleton w={40} h={24} />}</div>
        </div>
        <div className="paKpi">
          <div className="paKpiLabel">Without two-step verification</div>
          <div className="paKpiValue">{s ? fmtNum(s.withoutMfa) : <Skeleton w={40} h={24} />}</div>
        </div>
      </div>
      <Card flush>
        <div className="paToolbar">
          <div className="paSearchField">
            <IconSearch />
            <input className="paInput" type="search" placeholder="Email or IP address" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search sign-in events" />
          </div>
          <select className="paSelect" style={{ width: "auto" }} value={event} onChange={(e) => { setEvent(e.target.value); setPage(1); }} aria-label="Event">
            <option value="">All events</option>
            <option value="FAILURES">Failures only</option>
            <option value="LOGIN_SUCCESS">Successful sign-ins</option>
            <option value="LOGIN_FAILED">Wrong password</option>
            <option value="MFA_FAILED">Wrong code</option>
            <option value="ACCOUNT_LOCKED">Locked out</option>
            <option value="IP_BLOCKED">Blocked address</option>
            <option value="SESSION_REVOKED">Session ended</option>
            <option value="PASSWORD_CHANGED">Password changed</option>
            <option value="MFA_ENABLED">Two-step turned on</option>
            <option value="MFA_DISABLED">Two-step turned off</option>
          </select>
          <input type="date" className="paInput" style={{ width: 150 }} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} aria-label="From" />
          <input type="date" className="paInput" style={{ width: 150 }} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label="To" />
          <div className="paTopSpacer" />
          <button type="button" className="paIconBtn" onClick={reload} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
        <div className="paTableWrap">
          <table className="paTable">
            <thead>
              <tr>
                <th>When</th>
                <th>Account</th>
                <th>Event</th>
                <th>Detail</th>
                <th>IP address</th>
                <th>Device</th>
              </tr>
            </thead>
            {loading && !data ? (
              <SkeletonRows rows={8} cols={6} />
            ) : (
              <tbody>
                {data?.items.map((e) => (
                  <tr key={e.id}>
                    <td className="num" title={new Date(e.createdAt).toLocaleString()}>
                      {fmtDateTime(e.createdAt)}
                    </td>
                    <td>{e.email}</td>
                    <td>
                      <span className="paRow" style={{ gap: 4 }}>
                        <Badge kind={e.event === "LOGIN_SUCCESS" ? "ok" : BAD.has(e.event) ? "bad" : undefined}>{actionLabel(e.event.toLowerCase())}</Badge>
                        {e.suspicious && <Badge kind="warn" plain>New address</Badge>}
                      </span>
                    </td>
                    <td className="paCellSub">{e.reason ?? ""}</td>
                    <td className="paMono">{e.ip ?? "—"}</td>
                    <td className="paCellSub paTruncate" style={{ maxWidth: 260 }} title={e.userAgent ?? undefined}>
                      {e.userAgent ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
        {error && <ErrorState message={error} onRetry={reload} />}
        {data && data.items.length === 0 && <Empty title="No events match" />}
        {data && data.total > 0 && <Pager page={data.page} limit={data.limit} total={data.total} onPage={setPage} />}
      </Card>
    </div>
  );
}

function Sessions() {
  return <SessionsTable />;
}

function PolicyForm() {
  const { can, me } = useMe();
  const toast = useToast();
  const { data, error, reload, setData } = useLoad(() => saFetch<{ policy: Policy; yourIp: string | null }>("/api/superadmin/security/policy"), []);
  const [draft, setDraft] = useState<(Policy & { allowText: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const editable = can("security.manage");

  if (error) return <Card><ErrorState message={error} onRetry={reload} /></Card>;
  if (!data) return <Card><Skeleton h={200} /></Card>;
  const f = draft ?? { ...data.policy, allowText: data.policy.ipAllowlist.join("\n") };
  const set = (patch: Partial<typeof f>) => setDraft({ ...f, ...patch });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body: Policy = {
        sessionIdleMinutes: Number(f.sessionIdleMinutes),
        sessionMaxHours: Number(f.sessionMaxHours),
        requireMfa: f.requireMfa,
        maxFailedAttempts: Number(f.maxFailedAttempts),
        lockoutMinutes: Number(f.lockoutMinutes),
        ipAllowlist: f.allowText.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
      };
      const r = await saFetch<{ policy: Policy }>("/api/superadmin/security/policy", { method: "PUT", json: body });
      setData({ policy: r.policy, yourIp: data!.yourIp });
      setDraft(null);
      toast.success("Security policy saved.");
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} noValidate>
      <fieldset disabled={!editable || busy} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="paGrid paGrid2">
          <Card title="Sessions">
            <div className="paStack">
              <Field label="Sign out after idle (minutes)" help="5 to 480.">
                <input className="paInput" type="number" min={5} max={480} value={f.sessionIdleMinutes} onChange={(e) => set({ sessionIdleMinutes: Number(e.target.value) })} />
              </Field>
              <Field label="Longest session (hours)" help="1 to 8. Applies to new sign-ins.">
                <input className="paInput" type="number" min={1} max={8} value={f.sessionMaxHours} onChange={(e) => set({ sessionMaxHours: Number(e.target.value) })} />
              </Field>
            </div>
          </Card>
          <Card title="Sign-in protection">
            <div className="paStack">
              <Field label="Failed attempts before lockout" help="3 to 20, per administrator.">
                <input className="paInput" type="number" min={3} max={20} value={f.maxFailedAttempts} onChange={(e) => set({ maxFailedAttempts: Number(e.target.value) })} />
              </Field>
              <Field label="Lockout (minutes)">
                <input className="paInput" type="number" min={1} max={1440} value={f.lockoutMinutes} onChange={(e) => set({ lockoutMinutes: Number(e.target.value) })} />
              </Field>
              <label className="paCheck">
                <input type="checkbox" checked={f.requireMfa} onChange={(e) => set({ requireMfa: e.target.checked })} />
                <span>
                  Require two-step verification for every administrator
                  <span className="paHelp" style={{ display: "block" }}>
                    Anyone without it can only open My account until they set it up.{!me.mfaEnabled && " Turn it on for your own account first."}
                  </span>
                </span>
              </label>
            </div>
          </Card>
          <Card title="IP allowlist" description="Leave empty to allow any address.">
            <Field label="Addresses and ranges" help={<>One per line: an exact address (203.0.113.7) or an IPv4 range (203.0.113.0/24). Your address now: <span className="paMono">{data.yourIp ?? "unknown"}</span>.</>}>
              <textarea className="paTextarea paMono" rows={6} value={f.allowText} onChange={(e) => set({ allowText: e.target.value })} />
            </Field>
            <div style={{ marginTop: 10 }}>
              <Alert kind="warn">The address comes from the proxy&apos;s X-Forwarded-For header. Use the allowlist only when Staffloom runs behind a proxy that sets it. If everyone is locked out, run scripts/superadmin-reset.mjs on the server.</Alert>
            </div>
          </Card>
        </div>
      </fieldset>
      {err && <div style={{ marginTop: 16 }}><Alert kind="bad">{err}</Alert></div>}
      {editable && (
        <div className="paRow" style={{ justifyContent: "flex-end", marginTop: 16 }}>
          <button type="button" className="paBtn" disabled={!draft || busy} onClick={() => setDraft(null)}>
            Discard changes
          </button>
          <button type="submit" className="paBtn paBtnPrimary" disabled={!draft || busy} data-save>
            {busy && <span className="paSpin" />} Save policy
          </button>
        </div>
      )}
    </form>
  );
}
