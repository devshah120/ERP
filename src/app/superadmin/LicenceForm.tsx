"use client";

import { useState } from "react";
import { PLAN_OPTIONS } from "./SAHeader";
import { PRODUCTS, PRODUCT_LABELS, type Product } from "@/lib/products";
import { LICENCE_MODULES, LICENCE_MODULE_LABELS, LICENCE_MODULE_DEPENDENCIES, LICENCE_PRESETS, withDependencies, type LicenceModule } from "@/lib/licence/modules";
import Select from "@/components/ui/Select";

export interface IssuedKey {
  key: string;
  activated: boolean;
  message: string;
}

interface Props {
  /** A hosted company on this server; leave out to make a key for an on-premise customer. */
  businessId?: string;
  /** Starting values (a renewal or upgrade begins from what the company has). */
  initial?: { type?: "NEW" | "RENEWAL" | "UPGRADE"; plan?: string; products?: Product[]; modules?: string[]; employees?: number | null; contractors?: number | null; contractWorkers?: number | null };
  onIssued: (issued: IssuedKey) => void;
}

/** Blank = no limit; anything else must be a whole number of 0 or more (never quietly rounded or clamped). */
const parseLimit = (v: string): number | null | "bad" => {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : "bad";
};

/**
 * One form for every licence key: new, renewal or upgrade, for a hosted company
 * or an on-premise customer. "Module-wise" unticked gives every module; ticked
 * shows the module list (a module's dependencies tick themselves).
 */
export default function LicenceForm({ businessId, initial, onIssued }: Props) {
  const hosted = Boolean(businessId);
  const [type, setType] = useState<"NEW" | "RENEWAL" | "UPGRADE">(initial?.type ?? "NEW");
  const [plan, setPlan] = useState(initial?.plan ?? "STARTER");
  const [products, setProducts] = useState<Product[]>(initial?.products ?? ["HRMS"]);
  const [moduleWise, setModuleWise] = useState(Boolean(initial?.modules && initial.modules.length > 0 && initial.modules.length < LICENCE_MODULES.length));
  const [modules, setModules] = useState<LicenceModule[]>(withDependencies(initial?.modules ?? ["CORE_HR"]));
  const [employees, setEmployees] = useState(initial?.employees != null ? String(initial.employees) : "");
  const [contractors, setContractors] = useState(initial?.contractors != null ? String(initial.contractors) : "");
  const [workers, setWorkers] = useState(initial?.contractWorkers != null ? String(initial.contractWorkers) : "");
  const [validFrom, setValidFrom] = useState("");
  const [validTo, setValidTo] = useState("");
  const [notes, setNotes] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [companyEmail, setCompanyEmail] = useState("");
  const [apply, setApply] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hrms = products.includes("HRMS");
  const effective: LicenceModule[] = moduleWise ? modules : [...LICENCE_MODULES];
  const labour = hrms && effective.includes("CONTRACT_LABOUR");
  const requiredBy = (m: LicenceModule) => modules.find((x) => x !== m && LICENCE_MODULE_DEPENDENCIES[x].includes(m));

  function toggleModule(m: LicenceModule) {
    setModules((cur) => (cur.includes(m) ? withDependencies(cur.filter((x) => x !== m && !LICENCE_MODULE_DEPENDENCIES[x].includes(m))) : withDependencies([...cur, m])));
  }
  function toggleProduct(p: Product) {
    setProducts((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  }

  async function submit() {
    setError(null);
    const shown = [hrms ? employees : "", labour ? contractors : "", labour ? workers : ""];
    if (shown.some((v) => parseLimit(v) === "bad")) {
      setError("Limits must be whole numbers from 0 to 1,000,000, or left blank for no limit.");
      return;
    }
    if (hrms && moduleWise && modules.length === 0) {
      setError("Choose at least one HR module, or untick Module-wise licence to give every module.");
      return;
    }
    setBusy(true);
    try {
      const body = {
        type,
        plan,
        products,
        moduleWise: hrms && moduleWise,
        modules: effective,
        limits: { employees: hrms ? (parseLimit(employees) as number | null) : null, contractors: labour ? (parseLimit(contractors) as number | null) : null, contractWorkers: labour ? (parseLimit(workers) as number | null) : null },
        validFrom: validFrom || undefined,
        validTo,
        notes,
        ...(hosted ? { apply } : { companyName, companyEmail }),
      };
      const res = await fetch(hosted ? `/api/superadmin/companies/${businessId}/licence` : "/api/superadmin/licences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) {
        const detail = Array.isArray(json.errors) && json.errors[0]?.message ? `: ${json.errors[0].message}` : "";
        throw new Error((json.message ?? "Could not generate the key") + detail);
      }
      onIssued({ key: json.data.key, activated: Boolean(json.data.activated), message: json.message ?? "" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate the key");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {error && <div className="saBanner saBannerError" style={{ marginBottom: "1rem" }}><span>{error}</span></div>}

      {!hosted && (
        <div className="saFormGrid" style={{ marginBottom: "1rem" }}>
          <div className="saField">
            <label htmlFor="l-name">Company name</label>
            <input id="l-name" className="saInput" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
          </div>
          <div className="saField">
            <label htmlFor="l-email">Registered email</label>
            <input id="l-email" type="email" className="saInput" value={companyEmail} onChange={(e) => setCompanyEmail(e.target.value)} />
            <span className="saHint">The key works only for the company registered with this email.</span>
          </div>
        </div>
      )}

      <div className="saFormGrid">
        <div className="saField">
          <label htmlFor="l-type">Key type</label>
          <Select id="l-type" className="saInput" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="NEW">New</option>
            <option value="RENEWAL">Renewal (continues after the current end date)</option>
            <option value="UPGRADE">Upgrade (more modules or seats)</option>
          </Select>
        </div>
        <div className="saField">
          <label htmlFor="l-plan">Plan</label>
          <Select id="l-plan" className="saInput" value={plan} onChange={(e) => setPlan(e.target.value)}>
            {PLAN_OPTIONS.map((o) => (<option key={o.value} value={o.value}>{o.label}</option>))}
          </Select>
        </div>
        <div className="saField">
          <label htmlFor="l-from">Valid from</label>
          <input id="l-from" type="date" className="saInput" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          <span className="saHint">Blank = today (a renewal continues after the current end date).</span>
        </div>
        <div className="saField">
          <label htmlFor="l-to">Valid until</label>
          <input id="l-to" type="date" className="saInput" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
          <span className="saHint">One year for a yearly licence. The last day is included.</span>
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
          <span className="saHint">Unticked: the company gets every HR module. Ticked: choose the modules below.</span>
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
            <label htmlFor="l-emp">Employee limit</label>
            <input id="l-emp" type="number" min={0} className="saInput" value={employees} onChange={(e) => setEmployees(e.target.value)} />
            <span className="saHint">Blank = no limit.</span>
          </div>
          {labour && (
            <>
              <div className="saField">
                <label htmlFor="l-con">Contractor limit</label>
                <input id="l-con" type="number" min={0} className="saInput" value={contractors} onChange={(e) => setContractors(e.target.value)} />
              </div>
              <div className="saField">
                <label htmlFor="l-wrk">Contract worker limit</label>
                <input id="l-wrk" type="number" min={0} className="saInput" value={workers} onChange={(e) => setWorkers(e.target.value)} />
              </div>
            </>
          )}
        </div>
      )}

      <div className="saField" style={{ marginTop: "1rem" }}>
        <label htmlFor="l-notes">Notes (kept in your records only)</label>
        <input id="l-notes" className="saInput" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      {hosted && (
        <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "1rem" }}>
          <input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />
          Apply to this company now (otherwise only generate the key)
        </label>
      )}

      <div className="saFormActions">
        <button type="button" className="saBtn saBtnPrimary saBtnSm" disabled={busy || !validTo || products.length === 0} onClick={submit}>
          {busy ? <span className="spinner" /> : "Generate licence key"}
        </button>
      </div>
    </div>
  );
}
