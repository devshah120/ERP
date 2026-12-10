"use client";

import { useCallback, useEffect, useState } from "react";
import Decimal from "decimal.js";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { formatMoney } from "@/lib/format/number";
import { fmtDate } from "./HrKit";
import { IconArrowLeft, IconDownload, IconPrint } from "@/components/icons";

interface Line {
  code: string;
  label: string;
  amount: string;
}

interface Payslip {
  id: string;
  payrollRunId: string;
  period: string;
  status: string;
  employee: {
    code: string;
    name: string;
    department: string;
    designation: string;
    dateOfJoining?: string;
    panNumber?: string;
    uanNumber?: string;
    esiNumber?: string;
    bankName?: string;
    bankAccountNumber?: string;
    ifscCode?: string;
    paymentMode?: string;
  };
  daysInMonth: number;
  payableDays: number;
  lopDays: number;
  presentDays: number;
  paidLeaveDays: number;
  holidays: number;
  weeklyOffs: number;
  earnings: Line[];
  deductions: Line[];
  employerContributions: Line[];
  grossEarnings: string;
  reimbursements: string;
  totalDeductions: string;
  netPay: string;
  netPayInWords: string;
  /** Days in the month a new salary took effect (earnings are day-weighted). */
  salaryRevisedOn?: string[];
  leaveDetails?: { code: string; name: string; opening: number | null; credited: number | null; availed: number; balance: number | null }[];
  business: { name: string; tradeName: string; address: string; logoUrl: string | null };
}

/** A printable payslip. `apiUrl` decides whose: HR's view or the employee's own. */
export default function PayslipView({ apiUrl, backHref, backLabel }: { apiUrl: string; backHref: string; backLabel: string }) {
  const [p, setP] = useState<Payslip | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setP(await apiFetch<Payslip>(apiUrl));
    } catch (err) {
      setError(err);
    }
  }, [apiUrl]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load the payslip."} onRetry={load} />;
  if (!p) return <SkeletonBlock lines={10} />;

  const earningsTotal = new Decimal(p.grossEarnings).plus(p.reimbursements);
  const masked = p.employee.bankAccountNumber ? `••••${p.employee.bankAccountNumber.slice(-4)}` : "—";

  return (
    <>
      <div className="noPrint" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", gap: "0.75rem", flexWrap: "wrap" }}>
        <Link href={backHref} className="textLink" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
          <IconArrowLeft /> {backLabel}
        </Link>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button type="button" className="button buttonSecondary" onClick={() => window.print()}>
            <IconPrint /> Print
          </button>
          <a href={`${apiUrl}/pdf`} className="button buttonPrimary" download>
            <IconDownload /> Download PDF
          </a>
        </div>
      </div>

      {p.status === "DRAFT" && (
        <div className="banner bannerWarning noPrint" style={{ marginBottom: "1rem" }}>
          <span>Draft: this payroll is not approved yet, so the figures can still change.</span>
        </div>
      )}

      <article className="payslip">
        <header className="payslipHead">
          <div className="payslipBrand">
            {p.business.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- served by our own authenticated API, not a static asset
              <img src={p.business.logoUrl} alt="" className="payslipLogo" />
            )}
            <div>
              <h2>{p.business.name || p.business.tradeName}</h2>
              {p.business.address && <div className="hrMuted">{p.business.address}</div>}
            </div>
          </div>
          <div className="payslipTitle">
            <div>Salary slip</div>
            <span>Pay period: {p.period}</span>
          </div>
        </header>

        <div className="payslipSectionLabel">Employee details</div>
        <div className="payslipMeta">
          <div>
            <span>Employee name</span>
            <strong>{p.employee.name}</strong>
          </div>
          <div>
            <span>Employee code</span>
            <span>{p.employee.code}</span>
          </div>
          <div>
            <span>Designation</span>
            <span>{p.employee.designation || "—"}</span>
          </div>
          <div>
            <span>Department</span>
            <span>{p.employee.department || "—"}</span>
          </div>
          <div>
            <span>Date of joining</span>
            <span>{fmtDate(p.employee.dateOfJoining)}</span>
          </div>
          <div>
            <span>PAN</span>
            <span>{p.employee.panNumber || "—"}</span>
          </div>
          <div>
            <span>UAN</span>
            <span>{p.employee.uanNumber || "—"}</span>
          </div>
          <div>
            <span>ESI number</span>
            <span>{p.employee.esiNumber || "—"}</span>
          </div>
          <div>
            <span>Bank</span>
            <span>{p.employee.paymentMode === "BANK" ? `${p.employee.bankName || ""} ${masked}`.trim() : p.employee.paymentMode}</span>
          </div>
          <div>
            <span>Pay period</span>
            <span>{p.period}</span>
          </div>
        </div>

        <div className="payslipCards">
          <div className="payslipCard">
            <span>Paid days</span>
            <strong>
              {p.payableDays} / {p.daysInMonth}
            </strong>
            <small>{p.lopDays ? `Loss of pay: ${p.lopDays} day(s)` : "No loss of pay"}</small>
          </div>
          <div className="payslipCard">
            <span>Total earnings</span>
            <strong>{formatMoney(earningsTotal.toFixed(2))}</strong>
          </div>
          <div className="payslipCard">
            <span>Total deductions</span>
            <strong>{formatMoney(p.totalDeductions)}</strong>
          </div>
          <div className="payslipCard payslipCardNet">
            <span>Net pay</span>
            <strong>{formatMoney(p.netPay)}</strong>
          </div>
        </div>

        <div className="payslipCols">
          <table className="payslipTable">
            <thead>
              <tr>
                <th>Earnings</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {p.earnings.map((l) => (
                <tr key={l.code}>
                  <td>{l.label}</td>
                  <td>{formatMoney(l.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total earnings</td>
                <td>{formatMoney(earningsTotal.toFixed(2))}</td>
              </tr>
            </tfoot>
          </table>
          <table className="payslipTable">
            <thead>
              <tr>
                <th>Deductions</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {p.deductions.length === 0 && (
                <tr>
                  <td colSpan={2} className="hrMuted">
                    None
                  </td>
                </tr>
              )}
              {p.deductions.map((l) => (
                <tr key={l.code}>
                  <td>{l.label}</td>
                  <td>{formatMoney(l.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total deductions</td>
                <td>{formatMoney(p.totalDeductions)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="payslipNet">
          <span>Net pay in words</span>
          <strong>{p.netPayInWords}</strong>
        </div>

        {p.leaveDetails && p.leaveDetails.length > 0 && (
          <>
            <div className="payslipSectionLabel" style={{ marginTop: "1.25rem" }}>
              Leave details
            </div>
            <table className="payslipTable payslipTableLight">
              <thead>
                <tr>
                  <th>Leave type</th>
                  <th style={{ textAlign: "right" }}>Opening</th>
                  <th style={{ textAlign: "right" }}>Credited</th>
                  <th style={{ textAlign: "right" }}>Availed</th>
                  <th style={{ textAlign: "right" }}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {p.leaveDetails.map((l) => (
                  <tr key={l.code}>
                    <td title={l.name}>
                      {l.code} <span className="hrMuted">{l.name}</span>
                    </td>
                    {[l.opening, l.credited, l.availed, l.balance].map((v, i) => (
                      <td key={i} style={{ textAlign: "right" }}>
                        {v === null ? "" : v.toFixed(2)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {p.employerContributions.length > 0 && (
          <p className="hrMuted" style={{ marginTop: "0.875rem" }}>
            Employer contributions (not deducted from pay): {p.employerContributions.map((l) => `${l.label} ${formatMoney(l.amount)}`).join(" · ")}
          </p>
        )}
        <p className="hrMuted" style={{ marginTop: "1rem", marginBottom: 0 }}>
          {p.salaryRevisedOn && p.salaryRevisedOn.length > 0 && <>Salary revised on {p.salaryRevisedOn.map((x) => fmtDate(x)).join(", ")}; earnings are paid at each rate for the days it applied. </>}
          Attendance: {p.presentDays} present · {p.paidLeaveDays} paid leave · {p.holidays} holidays · {p.weeklyOffs} weekly offs.
        </p>
        <footer className="payslipFoot">This is a computer-generated payslip and does not need a signature.</footer>
      </article>
    </>
  );
}
