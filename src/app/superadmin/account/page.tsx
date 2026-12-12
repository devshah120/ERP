"use client";

import { useState, type FormEvent } from "react";
import { IconCopy, IconShield, IconKey } from "@/components/icons";
import { saFetch, errMsg } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, Badge, Field, Alert, Dialog, useToast } from "../_components/ui";
import { SessionsTable } from "../_components/sessions";
import { fmtDateTime } from "../_components/format";

export default function AccountPage() {
  const { me } = useMe();
  return (
    <>
      <PageHead title="My account" description="Your console sign-in, two-step verification and sessions." />
      {me.mustChangePassword && <div style={{ marginBottom: 16 }}><Alert kind="warn">You signed in with a temporary password. Choose your own to continue.</Alert></div>}
      {me.mfaSetupRequired && !me.mustChangePassword && <div style={{ marginBottom: 16 }}><Alert kind="warn">The security policy requires two-step verification. Set it up below to continue.</Alert></div>}
      <div className="paStack">
        <div className="paGrid paGrid2">
          <Card title="Profile">
            <dl className="paDl">
              <dt>Name</dt>
              <dd>{me.name}</dd>
              <dt>Email</dt>
              <dd>{me.email}</dd>
              <dt>Role</dt>
              <dd className="paRow">
                {me.isOwner && <IconShield style={{ width: 14, height: 14, color: "var(--pa-accent)" }} />}
                {me.roleName}
              </dd>
              <dt>Last sign-in</dt>
              <dd>
                {fmtDateTime(me.lastLoginAt)} {me.lastLoginIp && <span className="paCellSub paMono">from {me.lastLoginIp}</span>}
              </dd>
            </dl>
          </Card>
          <PasswordCard />
        </div>
        <MfaCard />
        <SessionsTable mineOnly />
      </div>
    </>
  );
}

function PasswordCard() {
  const { me, reload } = useMe();
  const toast = useToast();
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = f.confirm.length > 0 && f.next !== f.confirm;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (f.next !== f.confirm) return;
    setBusy(true);
    setError(null);
    try {
      const r = await saFetch<{ otherSessionsEnded: number }>("/api/superadmin/me/password", { method: "POST", json: { currentPassword: f.current, newPassword: f.next } });
      setF({ current: "", next: "", confirm: "" });
      toast.success(r.otherSessionsEnded ? `Password changed. ${r.otherSessionsEnded} other session(s) signed out.` : "Password changed.");
      await reload();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Password" description={me.usesServerPassword ? "You sign in with the password set on the server. Setting one here replaces it for the console." : "Changing it signs you out on your other devices."}>
      <form onSubmit={save} className="paStack" noValidate>
        <Field label="Current password">
          <input className="paInput" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
        </Field>
        <Field label="New password" help="At least 12 characters with upper and lower case, a digit and a symbol.">
          <input className="paInput" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} />
        </Field>
        <Field label="Confirm new password" error={mismatch ? "The passwords don't match." : undefined}>
          <input className="paInput" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} aria-invalid={mismatch} />
        </Field>
        {error && <Alert kind="bad">{error}</Alert>}
        <div className="paRow" style={{ justifyContent: "flex-end" }}>
          <button type="submit" className="paBtn paBtnPrimary" disabled={busy || !f.current || !f.next || f.next !== f.confirm} data-save>
            {busy && <span className="paSpin" />} Change password
          </button>
        </div>
      </form>
    </Card>
  );
}

function Codes({ codes }: { codes: string[] }) {
  return (
    <div className="paStack" style={{ gap: 8 }}>
      <Alert kind="warn">Save these recovery codes somewhere safe. Each works once if you lose your phone. They won&apos;t be shown again.</Alert>
      <div className="paCodes">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <button type="button" className="paBtn" onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>
        <IconCopy /> Copy codes
      </button>
    </div>
  );
}

function MfaCard() {
  const { me, reload } = useMe();
  const toast = useToast();
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"disable" | "regen" | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      setSetup(await saFetch("/api/superadmin/me/mfa", { method: "POST", json: { action: "start" } }));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await saFetch<{ recoveryCodes: string[] }>("/api/superadmin/me/mfa", { method: "POST", json: { action: "confirm", code } });
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode("");
      toast.success("Two-step verification is on.");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={
        <span className="paRow" style={{ gap: 8 }}>
          <IconKey style={{ width: 16, height: 16 }} /> Two-step verification {me.mfaEnabled ? <Badge kind="ok">On</Badge> : <Badge kind="warn">Off</Badge>}
        </span>
      }
      description="A 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy) at every sign-in."
    >
      {codes ? (
        <div className="paStack">
          <Codes codes={codes} />
          <div className="paRow" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="paBtn paBtnPrimary" onClick={() => { setCodes(null); void reload(); }}>
              I&apos;ve saved them
            </button>
          </div>
        </div>
      ) : me.mfaEnabled ? (
        <div className="paSpread" style={{ flexWrap: "wrap" }}>
          <span className="paMuted">
            {me.recoveryCodesLeft} recovery code{me.recoveryCodesLeft === 1 ? "" : "s"} left.
            {me.recoveryCodesLeft <= 3 && " Make new ones soon."}
          </span>
          <span className="paRow">
            <button type="button" className="paBtn" onClick={() => setDialog("regen")}>
              New recovery codes
            </button>
            {me.mfaRequiredByPolicy ? (
              <span className="paHelp">Required by the security policy</span>
            ) : (
              <button type="button" className="paBtn" style={{ color: "var(--pa-bad)" }} onClick={() => setDialog("disable")}>
                Turn off
              </button>
            )}
          </span>
        </div>
      ) : setup ? (
        <form onSubmit={confirm} className="paStack" noValidate>
          <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8 }}>
            <li>
              In your authenticator app, add an account by entering this key (time-based):
              <div className="paRow" style={{ marginTop: 6, flexWrap: "nowrap" }}>
                <code className="paCodes" style={{ display: "block", flex: 1, wordBreak: "break-all" }}>
                  {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
                </code>
                <button type="button" className="paBtn" onClick={() => void navigator.clipboard?.writeText(setup.secret)}>
                  <IconCopy /> Copy
                </button>
              </div>
              <div className="paHelp" style={{ marginTop: 4 }}>
                On a phone, you can open this <a href={setup.otpauthUrl}>setup link</a> instead.
              </div>
            </li>
            <li>
              Enter the 6-digit code it shows:
              <input
                className="paInput paMono"
                style={{ marginTop: 6, maxWidth: 200, fontSize: 18, letterSpacing: "0.3em" }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                aria-label="Authentication code"
                autoFocus
              />
            </li>
          </ol>
          {error && <Alert kind="bad">{error}</Alert>}
          <div className="paRow" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="paBtn" onClick={() => setSetup(null)} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="paBtn paBtnPrimary" disabled={busy || code.length !== 6}>
              {busy && <span className="paSpin" />} Turn on
            </button>
          </div>
        </form>
      ) : (
        <div className="paStack">
          {error && <Alert kind="bad">{error}</Alert>}
          <div className="paRow" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="paBtn paBtnPrimary" onClick={start} disabled={busy}>
              {busy && <span className="paSpin" />} Set up two-step verification
            </button>
          </div>
        </div>
      )}
      {dialog && <MfaDialog kind={dialog} onClose={() => setDialog(null)} onCodes={(c) => { setCodes(c); setDialog(null); }} onDisabled={() => { setDialog(null); void reload(); toast.success("Two-step verification is off."); }} />}
    </Card>
  );
}

function MfaDialog({ kind, onClose, onCodes, onDisabled }: { kind: "disable" | "regen"; onClose: () => void; onCodes: (c: string[]) => void; onDisabled: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (kind === "regen") {
        const r = await saFetch<{ recoveryCodes: string[] }>("/api/superadmin/me/mfa", { method: "POST", json: { action: "recovery-codes", code } });
        onCodes(r.recoveryCodes);
      } else {
        await saFetch("/api/superadmin/me/mfa", { method: "POST", json: { action: "disable", password, code } });
        onDisabled();
      }
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={kind === "regen" ? "New recovery codes" : "Turn off two-step verification?"}
      description={kind === "regen" ? "Your old codes stop working." : "Signing in will need only your password."}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="pa-mfa-dlg" className={`paBtn ${kind === "disable" ? "paBtnDanger" : "paBtnPrimary"}`} disabled={busy || code.length !== 6 || (kind === "disable" && !password)}>
            {busy && <span className="paSpin" />} {kind === "regen" ? "Make new codes" : "Turn off"}
          </button>
        </>
      }
    >
      <form id="pa-mfa-dlg" onSubmit={go} className="paStack" noValidate>
        {kind === "disable" && (
          <Field label="Password">
            <input className="paInput" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        )}
        <Field label="Code from your authenticator">
          <input className="paInput paMono" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        </Field>
        {error && <Alert kind="bad">{error}</Alert>}
      </form>
    </Dialog>
  );
}
