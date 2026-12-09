"use client";

import { useState } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import AccessDenied from "@/components/ui/AccessDenied";
import { Card } from "@/components/hr/HrKit";
import { IconDownload } from "@/components/icons";
import type { LeaveBalanceUploadResult } from "@/lib/hr/leaveBalanceUpload";

/** Change many employees' leave grants and carry-forward at once from an Excel sheet: check it first, then upload. */
export default function UploadLeaveBalancesPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<LeaveBalanceUploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!hasPermission("hr-leave-balance-upload.view")) return <AccessDenied detail="Uploading leave balances needs the Upload Leave Balances · view permission." />;
  const canEdit = hasPermission("hr-leave-balance-upload.edit");

  async function send(commit: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("year", String(year));
      form.set("commit", String(commit));
      // FormData upload: plain fetch so the browser sets the multipart boundary.
      const res = await fetch("/api/hr/leaves/balances/import", { method: "POST", body: form, credentials: "include" });
      const body = await res.json();
      if (!body.success) throw new ApiError(body.message ?? "Upload failed", body.code ?? "UPLOAD_FAILED", body.errors, res.status);
      const r: LeaveBalanceUploadResult = body.data;
      setResult(r);
      if (r.pendingApproval) toast.info("Sent for approval", r.approvalMessage);
      else if (r.committed) toast.success(`Leave balances updated for ${year}`, `${r.changes.length} change(s) for ${r.employees} employee(s)`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const done = Boolean(result && (result.committed || result.pendingApproval));
  const ready = Boolean(result && result.errors.length === 0 && result.changes.length > 0);

  return (
    <>
      <PageHeader
        title="Upload leave balances"
        description="Set many employees' leave for a year from Excel: the days granted and the days carried forward, per leave type. The file is checked first; nothing is saved until you upload."
        actions={
          <Link href="/hr/leaves/balances" className="button buttonSecondary">
            Leave balances
          </Link>
        }
      />

      <Card title="1. Download the sheet">
        <p className="hrMuted" style={{ marginTop: 0 }}>
          The sheet lists everyone on the rolls with two columns per leave type, <strong>Granted</strong> and <strong>Carried</strong>, filled in with the year&apos;s current figures. Available = granted + carried − leave already approved. Only figures you change are
          saved, and a blank cell leaves that figure as it is. To load opening balances from another system, put each balance under Carried (or Granted).
        </p>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <Select
            className="select"
            style={{ width: "auto" }}
            value={year}
            onChange={(e) => {
              setYear(Number(e.target.value));
              setResult(null);
            }}
            aria-label="Year"
          >
            {[thisYear - 1, thisYear, thisYear + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
          <a href={`/api/hr/leaves/balances/template?year=${year}`} className="button buttonSecondary" download>
            <IconDownload /> Sheet for {year}
          </a>
        </div>
      </Card>

      <Card title="2. Upload and check">
        <div className="toolbar" style={{ marginBottom: "0.75rem" }}>
          <input
            type="file"
            accept=".xlsx,.csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setError(null);
            }}
            aria-label="Leave balance sheet"
          />
          <button type="button" className="button buttonSecondary" onClick={() => send(false)} disabled={!file || busy}>
            {busy && <span className="spinner" />} Check file
          </button>
          {canEdit && (
            <button type="button" className="button buttonPrimary" data-save onClick={() => send(true)} disabled={!file || busy || !ready || done}>
              Upload into {year}
            </button>
          )}
        </div>

        {error && (
          <div className="banner bannerError">
            <span>{error}</span>
          </div>
        )}
        {result && result.errors.length === 0 && (
          <div className={`banner ${result.committed ? "bannerSuccess" : "bannerInfo"}`} style={{ marginBottom: "0.5rem" }}>
            <span>
              {result.changes.length === 0
                ? `Nothing to change: every figure in the file already matches ${year}.`
                : result.committed
                  ? `Saved ${result.changes.length} change(s) for ${result.employees} employee(s). `
                  : result.pendingApproval
                    ? `${result.approvalMessage ?? "Sent for approval."} `
                    : `Ready to upload ${result.changes.length} change(s) for ${result.employees} employee(s).`}
              {result.committed && (
                <Link href="/hr/leaves/balances" className="textLink">
                  See the balances
                </Link>
              )}
            </span>
          </div>
        )}
        {result && result.errors.length === 0 && result.changes.length > 0 && (
          <div className="tableWrap" style={{ maxHeight: "26rem", overflow: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th className="numCell">Granted</th>
                  <th className="numCell">Carried</th>
                  <th className="numCell">Used</th>
                  <th className="numCell">Available</th>
                </tr>
              </thead>
              <tbody>
                {result.changes.map((c) => (
                  <tr key={`${c.employeeCode}-${c.code}`}>
                    <td>
                      {c.name}
                      <div className="hrMuted">{c.employeeCode}</div>
                    </td>
                    <td>{c.code}</td>
                    <td className="numCell">{c.grantedBefore === c.grantedAfter ? c.grantedAfter : <><span className="hrMuted">{c.grantedBefore} → </span><strong>{c.grantedAfter}</strong></>}</td>
                    <td className="numCell">{c.carriedBefore === c.carriedAfter ? c.carriedAfter : <><span className="hrMuted">{c.carriedBefore} → </span><strong>{c.carriedAfter}</strong></>}</td>
                    <td className="numCell">{c.used}</td>
                    <td className="numCell" style={c.availableAfter < 0 ? { color: "var(--danger)" } : undefined}>
                      {c.availableAfter}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {result && result.errors.length > 0 && (
          <>
            <div className="banner bannerError" style={{ marginBottom: "0.5rem" }}>
              <span>{result.errors.length} problem(s) to fix before uploading. Nothing has been saved.</span>
            </div>
            <div className="tableWrap" style={{ maxHeight: "20rem", overflow: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th className="numCell">Row</th>
                    <th>Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {result.errors.map((e, i) => (
                    <tr key={i}>
                      <td className="numCell">{e.row}</td>
                      <td>{e.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
