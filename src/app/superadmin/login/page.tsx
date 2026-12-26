"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import StaffloomLogo from "@/components/ui/StaffloomLogo";
import { IconEye, IconEyeOff, IconShield } from "@/components/icons";
import { saFetch, errMsg } from "../_components/api";
import { Alert, Field } from "../_components/ui";

export default function SuperAdminLoginPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

function SignIn() {
  const router = useRouter();
  const sp = useSearchParams();
  const [step, setStep] = useState<"password" | "mfa">(sp.get("step") === "mfa" ? "mfa" : "password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (sp.get("expired") === "1") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError("Your session ended. Sign in again.");
    }
  }, [sp]);

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await saFetch<{ mfaRequired: boolean }>("/api/superadmin/login", { method: "POST", json: { email, password } });
      if (r.mfaRequired) {
        setStep("mfa");
        setPassword("");
      } else router.replace("/superadmin/dashboard");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saFetch("/api/superadmin/login/mfa", { method: "POST", json: { code } });
      router.replace("/superadmin/dashboard");
    } catch (err) {
      const msg = errMsg(err);
      setError(msg);
      if (/timed out/i.test(msg)) setStep("password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pa">
      <main className="paAuth">
        <div className="paAuthCard">
          <div className="paRow" style={{ justifyContent: "space-between" }}>
            <StaffloomLogo />
            <span className="paTag">
              <IconShield style={{ width: 13, height: 13, marginRight: 4 }} />
              Console
            </span>
          </div>

          {step === "password" ? (
            <>
              <h1>Sign in to the platform console</h1>
              <p>For BondByte administrators only. Workspace users sign in at the main login page.</p>
              <form onSubmit={submitPassword} className="paStack" noValidate>
                <Field label="Email">
                  <input className="paInput" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
                </Field>
                <Field label="Password">
                  <div style={{ position: "relative" }}>
                    <input
                      className="paInput"
                      type={show ? "text" : "password"}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      style={{ paddingRight: 40 }}
                    />
                    <button type="button" className="paIconBtn" style={{ position: "absolute", right: 0, top: 0 }} onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}>
                      {show ? <IconEyeOff /> : <IconEye />}
                    </button>
                  </div>
                </Field>
                {error && <Alert kind="bad">{error}</Alert>}
                <button type="submit" className="paBtn paBtnPrimary" disabled={busy || !email || !password} data-save>
                  {busy && <span className="paSpin" />} Continue
                </button>
              </form>
            </>
          ) : (
            <>
              <h1>Two-step verification</h1>
              <p>{useRecovery ? "Enter one of your recovery codes. Each code works once." : "Enter the 6-digit code from your authenticator app."}</p>
              <form onSubmit={submitCode} className="paStack" noValidate>
                <Field label={useRecovery ? "Recovery code" : "Authentication code"}>
                  <input
                    className="paInput paMono"
                    style={{ fontSize: 18, letterSpacing: useRecovery ? "0.05em" : "0.3em", height: 44 }}
                    inputMode={useRecovery ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    maxLength={useRecovery ? 12 : 6}
                    value={code}
                    onChange={(e) => setCode(useRecovery ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, ""))}
                    autoFocus
                  />
                </Field>
                {error && <Alert kind="bad">{error}</Alert>}
                <button type="submit" className="paBtn paBtnPrimary" disabled={busy || code.length < (useRecovery ? 8 : 6)}>
                  {busy && <span className="paSpin" />} Verify and sign in
                </button>
                <div className="paSpread" style={{ fontSize: 13 }}>
                  <button type="button" className="paBtn paBtnGhost paBtnSm" onClick={() => { setUseRecovery((r) => !r); setCode(""); setError(null); }}>
                    {useRecovery ? "Use authenticator code" : "Use a recovery code"}
                  </button>
                  <button type="button" className="paBtn paBtnGhost paBtnSm" onClick={() => { setStep("password"); setCode(""); setError(null); }}>
                    Start over
                  </button>
                </div>
              </form>
            </>
          )}
          <p className="paAuthFoot">Every sign-in is recorded with its address and device.</p>
        </div>
      </main>
    </div>
  );
}
