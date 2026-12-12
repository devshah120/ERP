"use client";

import { useCallback, useEffect, useState } from "react";
import LicenceForm, { type IssuedKey } from "../../LicenceForm";
import { LICENCE_MODULE_LABELS, type LicenceModule } from "@/lib/licence/modules";
import type { Product } from "@/lib/products";

interface Rec {
  id: string;
  type: string;
  status: string;
  plan: string;
  products: Product[];
  modules: string[];
  limits: { employees: number | null; contractors: number | null; contractWorkers: number | null };
  validFrom: string;
  validTo: string;
  issuedAt: string;
  activatedAt: string | null;
  notes: string;
  key: string;
}
interface State {
  source: "KEY" | "LEGACY";
  plan: string;
  products: Product[];
  modules: string[];
  limits: Rec["limits"];
  usage: { employees: number; contractors: number; contractWorkers: number };
  validFrom: string | null;
  validTo: string | null;
  expired: boolean;
  records: Rec[];
}

const dmy = (d: string | null) => (d ? d.split("-").reverse().join("-") : "—");
const lim = (used: number, l: number | null) => `${used} of ${l ?? "no limit"}`;

/** Licence tab of a company: current licence, usage, keys issued, and the form that makes the next one. */
export default function LicencePanel({ companyId, onChanged }: { companyId: string; onChanged: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const [trial, setTrial] = useState<{ isTrial: boolean; extensionsLeft: number; maxExtensions: number } | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showExtend, setShowExtend] = useState(false);
  const [extendDays, setExtendDays] = useState("7");
  const [extendError, setExtendError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedKey | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [res, tr] = await Promise.all([fetch(`/api/superadmin/companies/${companyId}/licence`), fetch(`/api/superadmin/companies/${companyId}/trial`)]);
    const json = await res.json();
    if (res.ok) setState(json.data);
    if (tr.ok) setTrial((await tr.json()).data);
  }, [companyId]);

  async function extend() {
    setExtendError(null);
    const d = Number(extendDays);
    if (!Number.isInteger(d) || d < 2 || d > 30) {
      setExtendError("Extra days must be a whole number from 2 to 30.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/superadmin/companies/${companyId}/trial`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days: d }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message ?? "Could not extend the trial");
      setMsg(json.message);
      setShowExtend(false);
      await load();
      onChanged();
    } catch (err) {
      setExtendError(err instanceof Error ? err.message : "Could not extend the trial");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function act(licenceId: string, action: "activate" | "revoke") {
    if (action === "revoke" && !window.confirm("Withdraw this licence? If it is the active one, the company is locked out at once.")) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/superadmin/companies/${companyId}/licence/${licenceId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, reason: action === "revoke" ? "Withdrawn by the product owner" : "" }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message ?? "Failed");
      setMsg(json.message);
      await load();
      onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  function download(key: string, id: string) {
    const url = URL.createObjectURL(new Blob([key], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `licence-${id.slice(0, 8)}.lic`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!state) return null;
  const hrms = state.products.includes("HRMS");

  return (
    <section className="saPanel" style={{ marginTop: "1.5rem" }}>
      <div className="saPanelHead">
        <h2 className="saPanelTitle">Licence</h2>
      </div>
      <div className="saPanelBody">
        {msg && <div className="saBanner" style={{ marginBottom: "1rem" }}><span>{msg}</span></div>}
        {trial?.isTrial && (
          <div className="saBanner" style={{ marginBottom: "1rem" }}>
            <span>
              Free trial{state.expired ? " (ended)" : ""}. Extensions left: {trial.extensionsLeft} of {trial.maxExtensions}. Convert it to a paid licence when the client buys.
            </span>
          </div>
        )}
        {state.source === "LEGACY" ? (
          <p className="saHint">No licence key yet: this company runs on its subscription settings above, with every module. Generate a key to move it onto a licence.</p>
        ) : (
          <dl className="saInfoList">
            <div className="saInfoRow"><dt>Valid</dt><dd>{dmy(state.validFrom)} to {dmy(state.validTo)}{state.expired ? " (expired)" : ""}</dd></div>
            <div className="saInfoRow"><dt>Plan</dt><dd>{state.plan}</dd></div>
            {hrms && <div className="saInfoRow"><dt>Modules</dt><dd>{state.modules.map((m) => LICENCE_MODULE_LABELS[m as LicenceModule] ?? m).join(", ")}</dd></div>}
            {hrms && <div className="saInfoRow"><dt>Employees</dt><dd>{lim(state.usage.employees, state.limits.employees)}</dd></div>}
            {hrms && state.modules.includes("CONTRACT_LABOUR") && <div className="saInfoRow"><dt>Contractors</dt><dd>{lim(state.usage.contractors, state.limits.contractors)}</dd></div>}
            {hrms && state.modules.includes("CONTRACT_LABOUR") && <div className="saInfoRow"><dt>Contract workers</dt><dd>{lim(state.usage.contractWorkers, state.limits.contractWorkers)}</dd></div>}
          </dl>
        )}

        <div className="saFormActions" style={{ marginTop: "1rem" }}>
          <button type="button" className="saBtn saBtnPrimary saBtnSm" onClick={() => { setShowForm((v) => !v); setShowExtend(false); setIssued(null); }}>
            {showForm ? "Close" : trial?.isTrial ? "Convert to paid" : state.source === "LEGACY" ? "Generate licence key" : "Renew / upgrade"}
          </button>
          {trial?.isTrial && (
            <button type="button" className="saBtn saBtnSecondary saBtnSm" disabled={trial.extensionsLeft <= 0} title={trial.extensionsLeft <= 0 ? "Already extended the maximum number of times" : undefined} onClick={() => { setShowExtend((v) => !v); setShowForm(false); setExtendError(null); }}>
              Extend trial ({trial.extensionsLeft} left)
            </button>
          )}
        </div>

        {showExtend && trial?.isTrial && (
          <div style={{ marginTop: "1rem" }}>
            {extendError && <div className="saBanner saBannerError" style={{ marginBottom: "0.75rem" }}><span>{extendError}</span></div>}
            <div className="saField" style={{ maxWidth: "16rem" }}>
              <label htmlFor="x-days">Extra days</label>
              <input id="x-days" type="number" min={2} max={30} className="saInput" value={extendDays} onChange={(e) => setExtendDays(e.target.value)} />
              <span className="saHint">Added after the current end date (or from today if it has ended). Keeps the same modules and limits.</span>
            </div>
            <div className="saFormActions">
              <button type="button" className="saBtn saBtnPrimary saBtnSm" disabled={busy} onClick={extend}>{busy ? <span className="spinner" /> : "Extend trial"}</button>
            </div>
          </div>
        )}

        {showForm && !issued && (
          <div style={{ marginTop: "1rem" }}>
            <LicenceForm
              businessId={companyId}
              initial={{ type: state.source === "LEGACY" || trial?.isTrial ? "NEW" : "RENEWAL", plan: trial?.isTrial ? "STARTER" : state.plan, products: state.products, modules: state.source === "KEY" ? state.modules : undefined, employees: state.limits.employees, contractors: state.limits.contractors, contractWorkers: state.limits.contractWorkers }}
              onIssued={(k) => { setIssued(k); load(); onChanged(); }}
            />
          </div>
        )}
        {issued && (
          <div style={{ marginTop: "1rem" }}>
            <div className="saBanner" style={{ marginBottom: "0.5rem" }}><span>{issued.message}</span></div>
            <textarea className="saInput" readOnly rows={6} value={issued.key} style={{ width: "100%", fontFamily: "monospace", fontSize: "0.75rem" }} />
            <div className="saFormActions">
              <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => navigator.clipboard.writeText(issued.key)}>Copy key</button>
            </div>
          </div>
        )}

        {state.records.length > 0 && (
          <div className="saTableWrap" style={{ marginTop: "1.25rem" }}>
            <table className="saTable">
              <thead>
                <tr><th>Type</th><th>Valid</th><th>Status</th><th>Issued</th><th /></tr>
              </thead>
              <tbody>
                {state.records.map((r) => (
                  <tr key={r.id}>
                    <td className="saCellPrimary">{r.type.toLowerCase()} · {r.plan}</td>
                    <td className="saCellMuted">{dmy(r.validFrom)} to {dmy(r.validTo)}</td>
                    <td>{r.status === "ISSUED" ? "Issued, not applied" : r.status.charAt(0) + r.status.slice(1).toLowerCase()}</td>
                    <td className="saCellMuted">{new Date(r.issuedAt).toLocaleDateString("en-GB")}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => navigator.clipboard.writeText(r.key)}>Copy key</button>{" "}
                      <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => download(r.key, r.id)}>.lic</button>{" "}
                      {r.status === "ISSUED" && <button type="button" className="saBtn saBtnPrimary saBtnSm" disabled={busy} onClick={() => act(r.id, "activate")}>Apply</button>}{" "}
                      {(r.status === "ISSUED" || r.status === "ACTIVE") && <button type="button" className="saBtn saBtnDanger saBtnSm" disabled={busy} onClick={() => act(r.id, "revoke")}>Withdraw</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
