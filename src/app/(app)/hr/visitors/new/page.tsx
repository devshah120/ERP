"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api/client";
import { GST_STATES } from "@/lib/gst/states";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import Select from "@/components/ui/Select";
import SearchSelect from "@/components/resource/SearchSelect";
import { useToast } from "@/components/ui/Toast";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { apiErrorText } from "@/components/hr/HrKit";
import { ID_PROOF_LABELS, ImageCapture, PURPOSE_LABELS, SignatureReminder, localInputValue, type VisitorPassRow } from "@/components/hr/visitors/VisitorKit";
import { IconSave } from "@/components/icons";

interface Host {
  id: string;
  code: string;
  name: string;
  department: string;
  designation: string;
  hasLogin: boolean;
}

interface Lookup {
  found: boolean;
  visits?: number;
  lastVisitAt?: string;
  visitor?: { firstName: string; lastName: string; email: string; companyName: string; address: string; city: string; state: string; pincode: string; country: string; idProofType: string; idProofNumber: string };
}

const EMPTY = {
  mobile: "",
  firstName: "",
  lastName: "",
  companyName: "",
  email: "",
  address: "",
  city: "",
  state: "",
  pincode: "",
  country: "India",
  idProofType: "AADHAAR",
  idProofNumber: "",
  hostEmployeeId: "",
  purpose: "MEETING",
  purposeNote: "",
  personCount: "1",
  companions: "",
  checkInAt: "",
  expectedOutAt: "",
  vehicleNumber: "",
  belongings: "",
  badgeNumber: "",
  remarks: "",
};

/** The security desk records a visitor at the gate; the pass goes to the person they came to meet. */
export default function NewVisitorPage() {
  const router = useRouter();
  const toast = useToast();
  const [form, setForm] = useState({ ...EMPTY, checkInAt: localInputValue() });
  const [photo, setPhoto] = useState<File | null>(null);
  const [idProof, setIdProof] = useState<File | null>(null);
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    apiFetch<{ items: Host[] }>("/api/hr/visitors/hosts")
      .then((r) => setHosts(r.items))
      .catch(setLoadError);
  }, []);

  // A returning visitor: offer the details of their last pass.
  useEffect(() => {
    const m = form.mobile.trim();
    if (m.length < 7) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLookup(null);
      return;
    }
    const t = setTimeout(() => {
      apiFetch<Lookup>(`/api/hr/visitors/lookup?mobile=${encodeURIComponent(m)}`, undefined, { background: true })
        .then(setLookup)
        .catch(() => setLookup(null));
    }, 400);
    return () => clearTimeout(t);
  }, [form.mobile]);

  const hostOptions = useMemo(
    () => (hosts ?? []).map((h) => ({ value: h.id, label: `${h.name}${h.code ? ` (${h.code})` : ""}`, detail: [h.department, h.designation].filter(Boolean).join(" · ") })),
    [hosts]
  );
  const host = hosts?.find((h) => h.id === form.hostEmployeeId);
  const persons = Number(form.personCount) || 0;

  function applyLastVisit() {
    const v = lookup?.visitor;
    if (!v) return;
    setForm((f) => ({ ...f, firstName: v.firstName, lastName: v.lastName, email: v.email, companyName: v.companyName, address: v.address, city: v.city, state: v.state, pincode: v.pincode, country: v.country || f.country, idProofType: v.idProofType, idProofNumber: v.idProofNumber }));
    setLookup({ found: false });
  }

  async function save() {
    if (busy) return false;
    setError(null);
    if (!form.firstName.trim()) return setError("Enter the visitor's first name"), false;
    if (!form.idProofNumber.trim()) return setError("Enter the ID proof number"), false;
    if (!form.hostEmployeeId) return setError("Choose whom the visitor wants to meet"), false;
    if (persons < 1) return setError("Enter the number of persons"), false;
    setBusy(true);
    try {
      const body = new FormData();
      body.set(
        "data",
        JSON.stringify({
          ...form,
          personCount: persons,
          checkInAt: form.checkInAt ? new Date(form.checkInAt).toISOString() : undefined,
          expectedOutAt: form.expectedOutAt ? new Date(form.expectedOutAt).toISOString() : "",
        })
      );
      if (photo) body.set("photo", photo);
      if (idProof) body.set("idProof", idProof);
      const pass = await apiFetch<VisitorPassRow>("/api/hr/visitors", { method: "POST", body });
      toast.success(`${pass.passNumber} sent to ${pass.hostName} for approval`, pass.hostHasLogin ? "They were notified." : "They have no Staffloom login: confirm with them on the phone and approve at the desk.");
      router.push(`/hr/visitors/${pass.id}`);
    } catch (err) {
      setError(apiErrorText(err, "Could not save the visitor"));
    } finally {
      setBusy(false);
    }
  }

  useShortcutScope({ onSave: save });

  if (isForbidden(loadError)) return <AccessDenied detail={(loadError as Error).message} />;

  return (
    <>
      <PageHeader
        title="New visitor"
        description="Record the visitor at the gate. The employee they came to meet approves the visit from My Visitors; let them in once it shows Approved."
        actions={
          <>
            <Link href="/hr/visitors" className="button buttonSecondary">
              Cancel
            </Link>
            <button type="button" className="button buttonPrimary" data-save onClick={save} disabled={busy}>
              {busy ? <span className="spinner" /> : <IconSave />} Send for approval
            </button>
          </>
        }
      />

      {error && (
        <div className="banner bannerError" style={{ marginBottom: "1rem" }}>
          <span>{error}</span>
        </div>
      )}

      <SignatureReminder action="enter" />

      <div className="vpFormLayout">
        <div className="vpFormMain">
          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Visitor
              </h2>
            </div>
            <div className="cardBody">
              <div className="formGrid">
                <div className="field">
                  <label htmlFor="vp-mobile">Mobile number</label>
                  <input id="vp-mobile" className="input" inputMode="tel" value={form.mobile} onChange={(e) => set("mobile", e.target.value)} placeholder="98765 43210" autoFocus />
                </div>
                <div className="field">
                  <label htmlFor="vp-company">Company name</label>
                  <input id="vp-company" className="input" value={form.companyName} onChange={(e) => set("companyName", e.target.value)} placeholder="Where they are from" />
                </div>
                {lookup?.found && lookup.visitor && (
                  <div className="field fieldSpanFull">
                    <div className="banner bannerInfo">
                      <span>
                        Returning visitor: <strong>{`${lookup.visitor.firstName} ${lookup.visitor.lastName}`.trim()}</strong>
                        {lookup.visitor.companyName ? ` of ${lookup.visitor.companyName}` : ""}, {lookup.visits} earlier visit(s).{" "}
                        <button type="button" className="textLink" style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }} onClick={applyLastVisit}>
                          Use their details
                        </button>
                      </span>
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="vp-first">First name *</label>
                  <input id="vp-first" className="input" value={form.firstName} onChange={(e) => set("firstName", e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="vp-last">Last name</label>
                  <input id="vp-last" className="input" value={form.lastName} onChange={(e) => set("lastName", e.target.value)} />
                </div>
                <div className="field fieldSpanFull">
                  <label htmlFor="vp-email">
                    Email<span className="hint"> · optional</span>
                  </label>
                  <input id="vp-email" className="input" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="vp-idtype">ID proof *</label>
                  <Select id="vp-idtype" className="select" value={form.idProofType} onChange={(e) => set("idProofType", e.target.value)}>
                    {Object.entries(ID_PROOF_LABELS).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="field">
                  <label htmlFor="vp-idno">ID proof number *</label>
                  <input id="vp-idno" className="input" value={form.idProofNumber} onChange={(e) => set("idProofNumber", e.target.value)} placeholder="As printed on the card" />
                </div>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Address <span className="hint">· optional</span>
              </h2>
            </div>
            <div className="cardBody">
              <div className="formGrid">
                <div className="field fieldSpanFull">
                  <label htmlFor="vp-address">Address</label>
                  <textarea id="vp-address" className="input" rows={2} value={form.address} onChange={(e) => set("address", e.target.value)} placeholder="House / flat no., street, area, landmark" />
                </div>
                <div className="field">
                  <label htmlFor="vp-city">City</label>
                  <input id="vp-city" className="input" value={form.city} onChange={(e) => set("city", e.target.value)} placeholder="Ahmedabad" />
                </div>
                <div className="field">
                  <label htmlFor="vp-state">State</label>
                  <input id="vp-state" className="input" list="vp-state-list" value={form.state} onChange={(e) => set("state", e.target.value)} placeholder="Choose or type" autoComplete="off" />
                  <datalist id="vp-state-list">
                    {GST_STATES.filter((s) => s.code !== "97").map((s) => (
                      <option key={s.code} value={s.name} />
                    ))}
                  </datalist>
                </div>
                <div className="field">
                  <label htmlFor="vp-pin">PIN code</label>
                  <input id="vp-pin" className="input" inputMode="numeric" maxLength={12} value={form.pincode} onChange={(e) => set("pincode", e.target.value)} placeholder="380001" />
                </div>
                <div className="field">
                  <label htmlFor="vp-country">Country</label>
                  <input id="vp-country" className="input" value={form.country} onChange={(e) => set("country", e.target.value)} />
                </div>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="cardHeader">
              <h2 className="cardTitle" style={{ margin: 0 }}>
                Visit
              </h2>
            </div>
            <div className="cardBody">
              <div className="formGrid">
                <div className="field fieldSpanFull" data-field="hostEmployeeId">
                  <label htmlFor="vp-host">Whom to meet *</label>
                  <SearchSelect id="vp-host" value={form.hostEmployeeId} options={hostOptions} onChange={(v) => set("hostEmployeeId", v)} placeholder={hosts ? "Search employee name, code or department" : "Loading…"} />
                  {host && !host.hasLogin && (
                    <span className="hint">{host.name} has no Staffloom login, so they can&apos;t approve in the portal. Call them and approve at the desk.</span>
                  )}
                </div>
                <div className="field">
                  <label htmlFor="vp-purpose">Purpose</label>
                  <Select id="vp-purpose" className="select" value={form.purpose} onChange={(e) => set("purpose", e.target.value)}>
                    {Object.entries(PURPOSE_LABELS).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="field">
                  <label htmlFor="vp-purpose-note">Purpose details</label>
                  <input id="vp-purpose-note" className="input" value={form.purposeNote} onChange={(e) => set("purposeNote", e.target.value)} placeholder="Quarterly review, AC repair…" />
                </div>
                <div className="field">
                  <label htmlFor="vp-persons">Number of persons *</label>
                  <input id="vp-persons" className="input" type="number" min={1} max={100} value={form.personCount} onChange={(e) => set("personCount", e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="vp-companions">
                    Names of others<span className="hint"> · {persons > 1 ? `${persons - 1} more` : "if a group"}</span>
                  </label>
                  <input id="vp-companions" className="input" value={form.companions} onChange={(e) => set("companions", e.target.value)} disabled={persons <= 1} />
                </div>
                <div className="field">
                  <label htmlFor="vp-in">Check-in time *</label>
                  <input id="vp-in" className="input" type="datetime-local" value={form.checkInAt} onChange={(e) => set("checkInAt", e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="vp-out">
                    Expected out<span className="hint"> · optional</span>
                  </label>
                  <input id="vp-out" className="input" type="datetime-local" value={form.expectedOutAt} onChange={(e) => set("expectedOutAt", e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="vp-vehicle">Vehicle number</label>
                  <input id="vp-vehicle" className="input" value={form.vehicleNumber} onChange={(e) => set("vehicleNumber", e.target.value.toUpperCase())} placeholder="GJ01AB1234" />
                </div>
                <div className="field">
                  <label htmlFor="vp-badge">Badge / card no.</label>
                  <input id="vp-badge" className="input" value={form.badgeNumber} onChange={(e) => set("badgeNumber", e.target.value)} placeholder="Visitor card handed over" />
                </div>
                <div className="field fieldSpanFull">
                  <label htmlFor="vp-belongings">Belongings carried in</label>
                  <input id="vp-belongings" className="input" value={form.belongings} onChange={(e) => set("belongings", e.target.value)} placeholder="Laptop (Dell, S/N …), bag, tools…" />
                </div>
                <div className="field fieldSpanFull">
                  <label htmlFor="vp-remarks">Remarks</label>
                  <textarea id="vp-remarks" className="input" rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} />
                </div>
              </div>
            </div>
          </section>
        </div>

        <aside className="vpFormSide">
          <section className="card">
            <div className="cardBody">
              <ImageCapture id="vp-photo" label="Visitor photo" value={photo} onChange={setPhoto} facingMode="user" hint="JPG / PNG, up to 2 MB" />
            </div>
          </section>
          <section className="card">
            <div className="cardBody">
              <ImageCapture id="vp-idproof" label="ID proof scan" value={idProof} onChange={setIdProof} facingMode="environment" allowPdf hint="JPG / PNG / PDF, up to 5 MB" />
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
