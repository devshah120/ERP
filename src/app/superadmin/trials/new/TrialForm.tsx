"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PRODUCTS, PRODUCT_LABELS, type Product } from "@/lib/products";
import { LICENCE_MODULES, LICENCE_MODULE_LABELS, LICENCE_MODULE_DEPENDENCIES, LICENCE_PRESETS, withDependencies, type LicenceModule } from "@/lib/licence/modules";

interface Defaults {
  days: number;
  employees: number;
  contractors: number;
  contractWorkers: number;
  maxExtensions: number;
  maxDays: number;
}
interface Created {
  businessId: string;
  loginEmail: string;
  validTo: string;
  key: string;
  message: string;
}

/** A whole number from 0 to 1,000,000; a trial has no "no limit". */
const wholeNumber = (v: string): number | null => {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : null;
};
const dmy = (d: string) => d.split("-").reverse().join("-");

/**
 * Creates a free-trial workspace in one step: the prospect's company and owner
 * login plus a time-boxed key with seat limits, to hand over for a demo.
 */
export default function TrialForm() {
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [legalName, setLegalName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [products, setProducts] = useState<Product[]>(["HRMS"]);
  const [moduleWise, setModuleWise] = useState(false);
  const [modules, setModules] = useState<LicenceModule[]>(withDependencies(["CORE_HR"]));
  const [days, setDays] = useState("");
  const [validTo, setValidTo] = useState("");
  const [employees, setEmployees] = useState("");
  const [contractors, setContractors] = useState("");
  const [workers, setWorkers] = useState("");
  const [notes, setNotes] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/superadmin/trials");
      const json = await res.json();
      if (!res.ok) return;
      const d: Defaults = json.data;
      setDefaults(d);
      setDays(String(d.days));
      setEmployees(String(d.employees));
      setContractors(String(d.contractors));
      setWorkers(String(d.contractWorkers));
    })();
  }, []);

  const hrms = products.includes("HRMS");
  const effective: LicenceModule[] = moduleWise ? modules : [...LICENCE_MODULES];
  const labour = hrms && effective.includes("CONTRACT_LABOUR");
  const requiredBy = (m: LicenceModule) => modules.find((x) => x !== m && LICENCE_MODULE_DEPENDENCIES[x].includes(m));
  const toggleModule = (m: LicenceModule) =>
    setModules((cur) => (cur.includes(m) ? withDependencies(cur.filter((x) => x !== m && !LICENCE_MODULE_DEPENDENCIES[x].includes(m))) : withDependencies([...cur, m])));
  const toggleProduct = (p: Product) => setProducts((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));

  async function submit() {
    setError(null);
    const emp = wholeNumber(employees);
    const con = wholeNumber(contractors);
    const wrk = wholeNumber(workers);
    const d = Number(days);
    if (hrms && (emp === null || (labour && (con === null || wrk === null)))) {
      setError("Enter the seat limits as whole numbers from 0 to 1,000,000. A trial always has limits.");
      return;
    }
    if (!validTo && (!Number.isInteger(d) || d < 2 || d > (defaults?.maxDays ?? 60))) {
      setError(`Trial days must be a whole number from 2 to ${defaults?.maxDays ?? 60}, or pick an end date.`);
      return;
    }
    if (hrms && moduleWise && modules.length === 0) {
      setError("Choose at least one HR module, or untick Module-wise licence to give every module.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/superadmin/trials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalName,
          ownerName,
          email,
          phone,
          password,
          products,
          moduleWise: hrms && moduleWise,
          modules: effective,
          limits: { employees: hrms ? emp : defaults?.employees ?? 20, contractors: labour ? con : defaults?.contractors ?? 2, contractWorkers: labour ? wrk : defaults?.contractWorkers ?? 10 },
          ...(validTo ? { validTo } : { days: d }),
          notes,
          sendEmail,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const detail = Array.isArray(json.errors) && json.errors[0]?.message ? `: ${json.errors[0].message}` : "";
        throw new Error((json.message ?? "Could not create the trial") + detail);
      }
      setCreated({ ...json.data, message: json.message ?? "" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the trial");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div>
        <div className="saBanner" style={{ marginBottom: "1rem" }}><span>{created.message}</span></div>
        <dl className="saInfoList">
          <div className="saInfoRow"><dt>Login email</dt><dd>{created.loginEmail}</dd></div>
          <div className="saInfoRow"><dt>Password</dt><dd>The temporary password you typed. They are asked to change it at first sign-in.</dd></div>
          <div className="saInfoRow"><dt>Trial ends</dt><dd>{dmy(created.validTo)} (the last day is included)</dd></div>
        </dl>
        <textarea className="saInput" readOnly rows={5} value={created.key} style={{ width: "100%", fontFamily: "monospace", fontSize: "0.75rem", marginTop: "1rem" }} />
        <div className="saFormActions">
          <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => navigator.clipboard.writeText(created.key)}>Copy key</button>
          <Link href={`/superadmin/companies/${created.businessId}`} className="saBtn saBtnPrimary saBtnSm">Open company</Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      {error && <div className="saBanner saBannerError" style={{ marginBottom: "1rem" }}><span>{error}</span></div>}

      <div className="saFormGrid">
        <div className="saField">
          <label htmlFor="t-name">Company name</label>
          <input id="t-name" className="saInput" value={legalName} onChange={(e) => setLegalName(e.target.value)} />
        </div>
        <div className="saField">
          <label htmlFor="t-owner">Owner name</label>
          <input id="t-owner" className="saInput" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
        </div>
        <div className="saField">
          <label htmlFor="t-email">Owner email (their login)</label>
          <input id="t-email" type="email" className="saInput" value={email} onChange={(e) => setEmail(e.target.value)} />
          <span className="saHint">One trial per email.</span>
        </div>
        <div className="saField">
          <label htmlFor="t-phone">Phone (optional)</label>
          <input id="t-phone" className="saInput" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <div className="saField">
          <label htmlFor="t-pass">Temporary password</label>
          <input id="t-pass" type="text" autoComplete="off" className="saInput" value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="saHint">At least 8 characters with upper and lower case, a digit and a symbol. They change it at first sign-in.</span>
        </div>
      </div>

      <div className="saFormGrid" style={{ marginTop: "1rem" }}>
        <div className="saField">
          <label htmlFor="t-days">Trial days</label>
          <input id="t-days" type="number" min={2} className="saInput" value={days} onChange={(e) => setDays(e.target.value)} disabled={Boolean(validTo)} />
          <span className="saHint">Counted from today, today included. Can be extended {defaults?.maxExtensions ?? 2} times.</span>
        </div>
        <div className="saField">
          <label htmlFor="t-to">Or a custom end date</label>
          <input id="t-to" type="date" className="saInput" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
          <span className="saHint">Overrides the days. The last day is included.</span>
        </div>
      </div>

      <div className="saProductChoices" style={{ margin: "1rem 0" }}>
        {PRODUCTS.map((p) => (
          <label key={p} className="saProductChoice" data-checked={products.includes(p)}>
            <input type="checkbox" checked={products.includes(p)} onChange={() => toggleProduct(p)} />
            <div><strong>{PRODUCT_LABELS[p]}</strong></div>
          </label>
        ))}
      </div>

      {hrms && (
        <div style={{ marginBottom: "1rem" }}>
          <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", fontWeight: 600 }}>
            <input type="checkbox" checked={moduleWise} onChange={(e) => setModuleWise(e.target.checked)} />
            Module-wise licence
          </label>
          <span className="saHint">Unticked: the trial includes every HR module. Ticked: choose the modules below.</span>
          {moduleWise && (
            <div style={{ marginTop: "0.75rem" }}>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.5rem" }}>
                {LICENCE_PRESETS.map((pr) => (
                  <button key={pr.key} type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => setModules(withDependencies(pr.modules))}>{pr.label}</button>
                ))}
              </div>
              <div className="saProductChoices">
                {LICENCE_MODULES.map((m) => {
                  const need = requiredBy(m);
                  return (
                    <label key={m} className="saProductChoice" data-checked={modules.includes(m)}>
                      <input type="checkbox" checked={modules.includes(m)} disabled={Boolean(need)} onChange={() => toggleModule(m)} />
                      <div>
                        <strong>{LICENCE_MODULE_LABELS[m]}</strong>
                        {need && <span>Required by {LICENCE_MODULE_LABELS[need]}</span>}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {hrms && (
        <div className="saFormGrid">
          <div className="saField">
            <label htmlFor="t-emp">Employee limit</label>
            <input id="t-emp" type="number" min={0} className="saInput" value={employees} onChange={(e) => setEmployees(e.target.value)} />
          </div>
          {labour && (
            <>
              <div className="saField">
                <label htmlFor="t-con">Contractor limit</label>
                <input id="t-con" type="number" min={0} className="saInput" value={contractors} onChange={(e) => setContractors(e.target.value)} />
              </div>
              <div className="saField">
                <label htmlFor="t-wrk">Contract worker limit</label>
                <input id="t-wrk" type="number" min={0} className="saInput" value={workers} onChange={(e) => setWorkers(e.target.value)} />
              </div>
            </>
          )}
        </div>
      )}

      <div className="saField" style={{ marginTop: "1rem" }}>
        <label htmlFor="t-notes">Notes (kept in your records only)</label>
        <input id="t-notes" className="saInput" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "1rem" }}>
        <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
        Email the licence file to the owner
      </label>

      <div className="saFormActions">
        <button type="button" data-save className="saBtn saBtnPrimary saBtnSm" disabled={busy || products.length === 0 || !legalName || !email || !ownerName || !password} onClick={submit}>
          {busy ? <span className="spinner" /> : "Create trial"}
        </button>
      </div>
    </div>
  );
}
