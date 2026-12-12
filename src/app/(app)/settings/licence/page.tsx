"use client";

import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "../../AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { useToast } from "@/components/ui/Toast";
import { LICENCE_MODULES, LICENCE_MODULE_LABELS } from "@/lib/licence/modules";

interface LicenceView {
  source: "KEY" | "LEGACY";
  isTrial?: boolean;
  plan: string;
  products: string[];
  modules: string[];
  limits: { employees: number | null; contractors: number | null; contractWorkers: number | null };
  usage: { employees: number; contractors: number; contractWorkers: number };
  validFrom: string | null;
  validTo: string | null;
  daysLeft: number | null;
  expired: boolean;
  history: { id: string; type: string; status: string; validFrom: string; validTo: string; activatedAt: string | null; activatedBy: string | null }[];
}

const dmy = (d: string | null) => (d ? d.split("-").reverse().join("-") : "—");

function Usage({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div style={{ marginBottom: "0.9rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <span>{label}</span>
        <strong>
          {used} {limit === null ? "(no limit)" : `of ${limit}`}
        </strong>
      </div>
      {limit !== null && (
        <div className="hrBarTrack">
          <div className="hrBarFill" style={{ width: `${pct}%`, background: pct >= 100 ? "var(--danger, #dc2626)" : undefined }} />
        </div>
      )}
    </div>
  );
}

/** The workspace's licence: modules, validity, seat usage, and where the Owner enters a renewal key. */
export default function LicencePage() {
  const { hasPermission, refresh } = useAuth();
  const toast = useToast();
  const canActivate = hasPermission("settings-licence.activate");
  const [data, setData] = useState<LicenceView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await apiFetch<LicenceView>("/api/licence"));
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) setKey((await file.text()).trim());
    e.target.value = "";
  }

  async function activate() {
    setBusy(true);
    try {
      await apiFetch("/api/licence", { method: "POST", body: JSON.stringify({ key }) });
      toast.success("Licence activated");
      setKey("");
      await refresh();
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not activate the key");
    } finally {
      setBusy(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader title="Licence" description="What your company is licensed for, how long, and how much is in use." />
      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the licence."} onRetry={load} />}
      {!data && !error && <SkeletonBlock lines={6} />}
      {data && (
        <div className="hrGrid">
          <div className="card" style={{ padding: "1rem" }}>
            <h3>Validity</h3>
            {data.source === "LEGACY" ? (
              <p className="hrMuted">Your workspace was set up before licence keys. Nothing has changed for you{data.validTo ? `; your subscription runs to ${dmy(data.validTo)}` : ""}.</p>
            ) : (
              <>
                <p>
                  <strong>{dmy(data.validFrom)}</strong> to <strong>{dmy(data.validTo)}</strong> · {data.isTrial ? "Free trial" : data.plan}
                </p>
                {data.isTrial && <p className="hrMuted">This is a free trial. Contact your provider to buy a licence; your data is kept.</p>}
                <p className={data.expired || (data.daysLeft ?? 99) <= 15 ? "textDanger" : "hrMuted"}>
                  {data.expired ? "Expired" : data.daysLeft === null ? "" : data.daysLeft === 0 ? "Ends today" : `${data.daysLeft} day${data.daysLeft === 1 ? "" : "s"} left`}
                  {(data.daysLeft ?? 99) <= 15 && !data.expired ? ": renew soon so nobody is locked out." : ""}
                </p>
              </>
            )}
            <h3 style={{ marginTop: "1.25rem" }}>Seats in use</h3>
            <Usage label="Employees" used={data.usage.employees} limit={data.limits.employees} />
            <Usage label="Contractors" used={data.usage.contractors} limit={data.limits.contractors} />
            <Usage label="Contract workers" used={data.usage.contractWorkers} limit={data.limits.contractWorkers} />
          </div>

          <div className="card" style={{ padding: "1rem" }}>
            <h3>Modules</h3>
            {data.products.includes("HRMS") ? (
              <ul className="hrList">
                {LICENCE_MODULES.map((m) => (
                  <li key={m}>
                    <span>{LICENCE_MODULE_LABELS[m]}</span>
                    <span className={data.modules.includes(m) ? "" : "hrMuted"}>{data.modules.includes(m) ? "Included" : "Not in your licence"}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hrMuted">HR modules are not part of your plan.</p>
            )}
          </div>

          {canActivate && (
            <div className="card" style={{ padding: "1rem" }}>
              <h3>Enter a licence key</h3>
              <p className="hrMuted">Use the key your provider sent for a renewal or upgrade. It must be issued for your company&apos;s registered email.</p>
              <textarea className="input" rows={5} value={key} onChange={(e) => setKey(e.target.value)} placeholder="NXL1.…" spellCheck={false} style={{ fontFamily: "monospace", fontSize: "0.8rem", width: "100%" }} />
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center", marginTop: "0.75rem" }}>
                <input type="file" accept=".lic,.txt" onChange={onFile} style={{ maxWidth: "100%" }} />
                <button type="button" className="button buttonPrimary" onClick={activate} disabled={busy || key.trim().length < 20}>
                  {busy ? <span className="spinner" /> : "Activate"}
                </button>
              </div>
            </div>
          )}

          {data.history.length > 0 && (
            <div className="card" style={{ padding: "1rem" }}>
              <h3>History</h3>
              <ul className="hrList">
                {data.history.map((h) => (
                  <li key={h.id}>
                    <span>
                      {h.type.toLowerCase()} · {dmy(h.validFrom)} to {dmy(h.validTo)}
                    </span>
                    <span className="hrMuted">{h.status.toLowerCase()}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </>
  );
}
