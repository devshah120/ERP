"use client";

import { useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api/client";
import { trackActivity } from "@/lib/api/activity";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { Card } from "@/components/hr/HrKit";
import { IconDownload } from "@/components/icons";
import type { LeaveBalanceUploadResult } from "@/lib/hr/leaveBalanceUpload";

/** One numbered step: a card on its own screen, a plain section inside a dialog. */
function Step({ plain, title, children }: { plain: boolean; title: string; children: ReactNode }) {
  return plain ? (
    <section style={{ marginBottom: "1.25rem" }}>
      <h3 style={{ fontSize: "0.9375rem", margin: "0 0 0.5rem" }}>{title}</h3>
      {children}
    </section>
  ) : (
    <Card title={title}>{children}</Card>
  );
}

/**
 * The leave balance sheet: download it with the year's figures, upload it back
 * to check, then save (or send for approval). Used by the Import dialog on
 * Leave Balances and by the Upload Leave Balances screen.
 */
export default function LeaveBalanceImport({
  year,
  onYearChange,
  canEdit,
  onSaved,
  plain = false,
}: {
  year: number;
  onYearChange: (year: number) => void;
  /** Holds Upload Leave Balances · edit: may save, not only check. */
  canEdit: boolean;
  /** After the figures were saved or sent for approval. */
  onSaved?: () => void;
  /** Steps as plain sections (inside a dialog) instead of cards. */
  plain?: boolean;
}) {
  const toast = useToast();
  const thisYear = new Date().getFullYear();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<LeaveBalanceUploadResult | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(commit: boolean, target: File | null = file) {
    if (!target) return;
    setBusy(commit ? "save" : "check");
    setError(null);
    try {
      const form = new FormData();
      form.set("file", target);
      form.set("year", String(year));
      form.set("commit", String(commit));
      // FormData upload: plain fetch so the browser sets the multipart boundary.
      const { res, body } = await trackActivity(async () => {
        const res = await fetch("/api/hr/leaves/balances/import", { method: "POST", body: form, credentials: "include" });
        return { res, body: await res.json() };
      });
      if (!body.success) throw new ApiError(body.message ?? "Upload failed", body.code ?? "UPLOAD_FAILED", body.errors, res.status);
      const r: LeaveBalanceUploadResult = body.data;
      setResult(r);
      if (r.pendingApproval) toast.info("Sent for approval", r.approvalMessage);
      else if (r.committed) toast.success(`Leave balances updated for ${year}`, `${r.changes.length} change(s) for ${r.employees} employee(s)`);
      if (r.pendingApproval || r.committed) onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(null);
    }
  }

  function pick(f: File | null) {
    setResult(null);
    setError(null);
    setFile(f);
    if (!f) return;
    if (!/\.(xlsx|csv)$/i.test(f.name)) {
      setFile(null);
      setError(`"${f.name}" can't be read. Choose the Excel sheet (.xlsx) or a CSV (.csv).`);
      return;
    }
    // Check straight away; nothing is saved until "Upload".
    send(false, f);
  }

  const done = Boolean(result && (result.committed || result.pendingApproval));
  const ready = Boolean(result && result.errors.length === 0 && result.changes.length > 0);

  return (
    <>
      <Step plain={plain} title="1. Download the sheet">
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
              onYearChange(Number(e.target.value));
              setResult(null);
            }}
            aria-label="Year"
            disabled={busy !== null}
          >
            {[...new Set([thisYear - 1, thisYear, thisYear + 1, year])].sort().map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
          <a href={`/api/hr/leaves/balances/template?year=${year}`} className="button buttonSecondary" download>
            <IconDownload /> Sheet for {year}
          </a>
        </div>
      </Step>

      <Step plain={plain} title="2. Upload and check">
        <div className="toolbar" style={{ marginBottom: "0.75rem" }}>
          <input type="file" accept=".xlsx,.csv" onChange={(e) => pick(e.target.files?.[0] ?? null)} aria-label="Leave balance sheet" disabled={busy !== null} />
          <button type="button" className="button buttonSecondary" onClick={() => send(false)} disabled={!file || busy !== null}>
            {busy === "check" && <span className="spinner" />} Check again
          </button>
          {canEdit && (
            <button type="button" className="button buttonPrimary" data-save={plain ? undefined : true} onClick={() => send(true)} disabled={!file || busy !== null || !ready || done}>
              {busy === "save" && <span className="spinner" />} Upload into {year}
            </button>
          )}
        </div>
        {!canEdit && <p className="hrMuted">You can check a sheet; saving it needs the Upload Leave Balances · edit permission.</p>}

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
                  ? `Saved ${result.changes.length} change(s) for ${result.employees} employee(s).`
                  : result.pendingApproval
                    ? (result.approvalMessage ?? "Sent for approval.")
                    : `Ready to upload ${result.changes.length} change(s) for ${result.employees} employee(s).`}
            </span>
          </div>
        )}
        {result && result.errors.length === 0 && result.changes.length > 0 && (
          <div className="tableWrap" style={{ maxHeight: "22rem", overflow: "auto" }}>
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
            <div className="tableWrap" style={{ maxHeight: "18rem", overflow: "auto" }}>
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
      </Step>
    </>
  );
}
