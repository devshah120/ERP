"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageHead } from "../../_components/ui";
import { IconAlertCircle, IconCheckCircle } from "@/components/icons";
import { PRODUCTS, PRODUCT_LABELS, PLANS, type Product } from "@/lib/products";
import { phoneProblem, PHONE_MAX_LENGTH } from "@/lib/validation/phone";

const PRODUCT_BLURB: Record<Product, string> = {
  ERP: "Sales, purchase, stock, POS, GST and accounting.",
  HRMS: "Employees, attendance, leave, payroll with PF/ESI/PT, payslips and self-service.",
};

/** A strong random password that meets the app's policy, so the owner always gets a valid one. */
function generatePassword(): string {
  const pick = (set: string) => set[Math.floor(Math.random() * set.length)];
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const symbols = "@#$%&*!";
  const all = lower + upper + digits;
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols), ...Array.from({ length: 8 }, () => pick(all))];
  return chars.sort(() => Math.random() - 0.5).join("");
}

function inAYear(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

interface Created {
  businessId: string;
  domain: string;
  loginEmail: string;
}

export default function NewAccountPage() {
  const router = useRouter();
  const [form, setForm] = useState({
    legalName: "",
    tradeName: "",
    ownerName: "",
    email: "",
    phone: "",
    password: generatePassword(),
    country: "India",
    state: "",
    city: "",
    gstin: "",
    financialYearStartMonth: "4",
    products: ["HRMS"] as Product[],
    plan: "STARTER",
    maxEmployees: "25",
    subscriptionEndsAt: inAYear(),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: "" }));
  }

  function toggleProduct(p: Product) {
    set("products", form.products.includes(p) ? form.products.filter((x) => x !== p) : [...form.products, p]);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const phone = form.phone.trim() ? phoneProblem(form.phone) : null;
    if (phone) {
      setError(null);
      setErrors({ phone });
      return;
    }
    setSaving(true);
    setError(null);
    setErrors({});
    try {
      const res = await fetch("/api/superadmin/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          financialYearStartMonth: Number(form.financialYearStartMonth),
          maxEmployees: form.maxEmployees ? Number(form.maxEmployees) : null,
        }),
      });
      if (res.status === 401) {
        router.replace("/superadmin/login");
        return;
      }
      const json = await res.json();
      if (!res.ok) {
        if (Array.isArray(json.errors)) {
          const next: Record<string, string> = {};
          for (const i of json.errors as { path?: (string | number)[]; message: string }[]) if (i.path?.length) next[String(i.path[0])] = i.message;
          setErrors(next);
        }
        throw new Error(json.message ?? "Could not create the account");
      }
      setCreated(json.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the account");
    } finally {
      setSaving(false);
    }
  }

  const credentials = created
    ? `Workspace: ${form.tradeName || form.legalName}\nProducts: ${form.products.join(" + ")}\nSign in at: ${typeof window !== "undefined" ? window.location.origin : ""}/login\nEmail: ${created.loginEmail}\nTemporary password: ${form.password}`
    : "";

  async function copyCredentials() {
    try {
      await navigator.clipboard.writeText(credentials);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const err = (k: string) => (errors[k] ? <span className="paError">{errors[k]}</span> : null);
  const hasHr = form.products.includes("HRMS");

  return (
    <>
      <PageHead
        crumbs={[{ href: "/superadmin/companies", label: "Organizations" }, { label: "New organization" }]}
        title="New organization"
        description="Create a ready-to-use workspace and hand the owner their sign-in. It is active immediately."
      />
      <div style={{ maxWidth: 880 }}>
        {created ? (
          <section className="paCard">
            <div className="paCardHead">
              <h2>
                <IconCheckCircle style={{ verticalAlign: "middle", marginRight: "0.4rem", color: "var(--pa-ok)" }} />
                Account created
              </h2>
            </div>
            <div className="paCardBody">
              <p style={{ marginTop: 0 }}>Share these details with the customer securely. They can set their own password any time with &ldquo;Forgot password&rdquo; on the sign-in page.</p>
              <div className="paCodes">
                <div>Workspace: <strong>{form.tradeName || form.legalName}</strong></div>
                <div>Products: {form.products.join(" + ")}</div>
                <div>Sign-in page: <code>/login</code></div>
                <div>Email: <code>{created.loginEmail}</code></div>
                <div>Temporary password: <code>{form.password}</code></div>
              </div>
              <div className="paRow paFormActions" style={{ justifyContent: "flex-start" }}>
                <button type="button" className="paBtn paBtnSm" onClick={copyCredentials}>
                  {copied ? "Copied" : "Copy details"}
                </button>
                <Link href={`/superadmin/companies/${created.businessId}`} className="paBtn paBtnPrimary paBtnSm">
                  Open company →
                </Link>
                <button type="button" className="paBtn paBtnGhost paBtnSm" onClick={() => window.location.reload()}>
                  Create another
                </button>
              </div>
            </div>
          </section>
        ) : (
          <form onSubmit={submit} noValidate>
            {error && (
              <div className="paAlert paAlertBad" style={{ marginBottom: "1rem" }} role="alert">
                <IconAlertCircle />
                <span>{error}</span>
              </div>
            )}

            <section className="paCard" style={{ marginBottom: 16 }}>
              <div className="paCardHead">
                <h2>What are they buying?</h2>
              </div>
              <div className="paCardBody">
                <div className="paGrid paGrid2">
                  {PRODUCTS.map((p) => (
                    <label key={p} className="paCheck paPermGroup" data-checked={form.products.includes(p)}>
                      <input type="checkbox" checked={form.products.includes(p)} onChange={() => toggleProduct(p)} />
                      <div>
                        <strong>{PRODUCT_LABELS[p]}</strong>
                        <span>{PRODUCT_BLURB[p]}</span>
                      </div>
                    </label>
                  ))}
                </div>
                {err("products")}
                <div className="paFormGrid" style={{ marginTop: "1.25rem" }}>
                  <div className="paField">
                    <label htmlFor="n-plan">Plan</label>
                    <select id="n-plan" className="paInput" value={form.plan} onChange={(e) => set("plan", e.target.value)}>
                      {PLANS.map((p) => (
                        <option key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</option>
                      ))}
                    </select>
                  </div>
                  <div className="paField">
                    <label htmlFor="n-until">Valid until</label>
                    <input id="n-until" type="date" className="paInput" value={form.subscriptionEndsAt} onChange={(e) => set("subscriptionEndsAt", e.target.value)} />
                    <span className="paHelp">Sign-in stops after this date. Leave blank for no expiry.</span>
                  </div>
                  {hasHr && (
                    <div className="paField">
                      <label htmlFor="n-max">Employee limit</label>
                      <input id="n-max" type="number" min={1} className="paInput" value={form.maxEmployees} onChange={(e) => set("maxEmployees", e.target.value)} />
                      <span className="paHelp">Most active employees they can add. Blank = unlimited.</span>
                      {err("maxEmployees")}
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="paCard" style={{ marginBottom: 16 }}>
              <div className="paCardHead">
                <h2>Company</h2>
              </div>
              <div className="paCardBody">
                <div className="paFormGrid">
                  <div className="paField">
                    <label htmlFor="n-legal">Legal name *</label>
                    <input id="n-legal" className="paInput" value={form.legalName} onChange={(e) => set("legalName", e.target.value)} placeholder="Rangoli Textiles Pvt Ltd" />
                    {err("legalName")}
                  </div>
                  <div className="paField">
                    <label htmlFor="n-trade">Trade name</label>
                    <input id="n-trade" className="paInput" value={form.tradeName} onChange={(e) => set("tradeName", e.target.value)} placeholder="Rangoli" />
                  </div>
                  <div className="paField">
                    <label htmlFor="n-state">State</label>
                    <input id="n-state" className="paInput" value={form.state} onChange={(e) => set("state", e.target.value)} placeholder="Gujarat" />
                  </div>
                  <div className="paField">
                    <label htmlFor="n-city">City</label>
                    <input id="n-city" className="paInput" value={form.city} onChange={(e) => set("city", e.target.value)} />
                  </div>
                  <div className="paField">
                    <label htmlFor="n-gstin">GSTIN</label>
                    <input id="n-gstin" className="paInput" value={form.gstin} onChange={(e) => set("gstin", e.target.value.toUpperCase())} placeholder="Optional" />
                    {err("gstin")}
                  </div>
                  <div className="paField">
                    <label htmlFor="n-fy">Financial year starts</label>
                    <select id="n-fy" className="paInput" value={form.financialYearStartMonth} onChange={(e) => set("financialYearStartMonth", e.target.value)}>
                      <option value="4">April</option>
                      <option value="1">January</option>
                    </select>
                  </div>
                </div>
              </div>
            </section>

            <section className="paCard">
              <div className="paCardHead">
                <h2>Owner login</h2>
              </div>
              <div className="paCardBody">
                <div className="paFormGrid">
                  <div className="paField">
                    <label htmlFor="n-owner">Owner name *</label>
                    <input id="n-owner" className="paInput" value={form.ownerName} onChange={(e) => set("ownerName", e.target.value)} />
                    {err("ownerName")}
                  </div>
                  <div className="paField">
                    <label htmlFor="n-email">Sign-in email *</label>
                    <input id="n-email" type="email" className="paInput" value={form.email} onChange={(e) => set("email", e.target.value)} autoComplete="off" />
                    {err("email")}
                  </div>
                  <div className="paField">
                    <label htmlFor="n-phone">Phone</label>
                    <input
                      id="n-phone"
                      className="paInput"
                      type="tel"
                      inputMode="tel"
                      maxLength={PHONE_MAX_LENGTH}
                      placeholder="98765 43210"
                      value={form.phone}
                      onChange={(e) => set("phone", e.target.value)}
                    />
                    {err("phone")}
                  </div>
                  <div className="paField">
                    <label htmlFor="n-pass">Temporary password *</label>
                    <div style={{ display: "flex", gap: "0.5rem" }}>
                      <input id="n-pass" className="paInput" value={form.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" />
                      <button type="button" className="paBtn paBtnSm" onClick={() => set("password", generatePassword())}>
                        New
                      </button>
                    </div>
                    <span className="paHelp">Hand it over securely; they can change it with &ldquo;Forgot password&rdquo;.</span>
                    {err("password")}
                  </div>
                </div>
              </div>
            </section>

            <div className="paRow paFormActions">
              <Link href="/superadmin/companies" className="paBtn paBtnGhost">Cancel</Link>
              <button type="submit" data-save className="paBtn paBtnPrimary" disabled={saving || form.products.length === 0}>
                {saving && <span className="paSpin" />}
                {saving ? "Creating…" : "Create account"}
              </button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}
