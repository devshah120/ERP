"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { IconAlertCircle, IconCheckCircle, IconClock } from "@/components/icons";

/** Paste the key or choose its .lic file; the company is found from the key itself. */
export default function RenewForm() {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ company: string; validTo: string | null } | null>(null);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) setKey((await file.text()).trim());
    e.target.value = "";
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await apiFetch<{ company: string; validTo: string | null }>("/api/licence/renew", { method: "POST", body: JSON.stringify({ key }) }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <>
        <span className="authIconBadge">
          <IconCheckCircle />
        </span>
        <h1 className="title">Licence renewed</h1>
        <p className="subtitle">
          {done.company} is licensed{done.validTo ? ` until ${done.validTo.split("-").reverse().join("-")}` : ""}. Everyone can sign in again; no data was lost.
        </p>
        <Link href="/login" className="button buttonPrimary buttonLg buttonBlock">
          Sign in
        </Link>
      </>
    );
  }

  return (
    <>
      <span className="authIconBadge warn">
        <IconClock />
      </span>
      <h1 className="title">Your licence has expired</h1>
      <p className="subtitle">
        You have been signed out and nobody in your company can sign in until the licence is renewed. Your data is safe and untouched. Enter the new licence key from your provider to continue.
      </p>
      {error && (
        <div className="banner bannerError" style={{ marginBottom: "1rem" }} role="alert">
          <IconAlertCircle />
          <span>{error}</span>
        </div>
      )}
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="licence-key">Licence key</label>
          <textarea id="licence-key" className="input" rows={6} value={key} onChange={(e) => setKey(e.target.value)} placeholder="NXL1.…" spellCheck={false} style={{ fontFamily: "monospace", fontSize: "0.8rem" }} />
        </div>
        <div className="field">
          <label htmlFor="licence-file">Or choose the licence file (.lic)</label>
          <input id="licence-file" className="input" type="file" accept=".lic,.txt" onChange={onFile} />
        </div>
        <button type="submit" className="button buttonPrimary buttonLg buttonBlock" disabled={busy || key.trim().length < 20}>
          {busy ? <span className="spinner" /> : "Renew licence"}
        </button>
      </form>
      <p className="footerRow">
        Already renewed? <Link href="/login" className="textLink">Sign in</Link>
      </p>
    </>
  );
}
