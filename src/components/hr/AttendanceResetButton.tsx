"use client";

import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import Modal from "@/components/ui/Modal";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { MonthPicker, MONTH_NAMES, useMasterOptions } from "@/components/hr/HrKit";
import { IconRefresh } from "@/components/icons";

interface ResetCount {
  deleted: number;
  employees: number;
  keptLeave: number;
}

type Scope = "EMPLOYEE" | "ALL";

/**
 * "Reset month" on Monthly attendance: clears what was marked for a month — one employee's, a department's
 * or everyone's — so it can be marked or imported again. Approved leave stays; a payroll-locked month is refused.
 * The dialog counts what would be cleared before anything is removed. Shown to holders of hr-attendance-monthly.reset.
 */
export default function AttendanceResetButton({
  year,
  month,
  employee,
  onDone,
}: {
  year: number;
  month: number;
  /** The employee the screen shows, offered as the default scope. */
  employee: { id: string; name: string; code: string } | null;
  onDone: () => void;
}) {
  const { hasPermission } = useAuth();
  const [open, setOpen] = useState(false);
  if (!hasPermission("hr-attendance-monthly.reset")) return null;
  return (
    <>
      <button type="button" className="button buttonSecondary" onClick={() => setOpen(true)} title="Clear a month's marked attendance to mark or import it again">
        <IconRefresh /> Reset month
      </button>
      {open && <ResetDialog year={year} month={month} employee={employee} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

function ResetDialog({
  year,
  month,
  employee,
  onClose,
  onDone,
}: {
  year: number;
  month: number;
  employee: { id: string; name: string; code: string } | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const departments = useMasterOptions("hr-departments", (r) => String(r.name));
  const [period, setPeriod] = useState({ year, month });
  const [scope, setScope] = useState<Scope>(employee ? "EMPLOYEE" : "ALL");
  const [departmentId, setDepartmentId] = useState("");
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The count for the current choice; `for` says which choice it belongs to, so a stale one isn't shown.
  const [count, setCount] = useState<{ for: string; value: ResetCount | null; error: string | null } | null>(null);

  const target = {
    year: period.year,
    month: period.month,
    scope,
    employeeId: scope === "EMPLOYEE" ? (employee?.id ?? "") : "",
    departmentId: scope === "ALL" ? departmentId : "",
  };
  const key = JSON.stringify(target);

  useEffect(() => {
    let cancelled = false;
    apiFetch<ResetCount>("/api/hr/attendance/reset", { method: "POST", body: JSON.stringify({ ...JSON.parse(key), dryRun: true }) })
      .then((value) => !cancelled && setCount({ for: key, value, error: null }))
      .catch((err) => !cancelled && setCount({ for: key, value: null, error: err instanceof ApiError ? err.message : "Could not count the days" }));
    return () => {
      cancelled = true;
    };
  }, [key]);

  const current = count?.for === key ? count : null;
  const monthLabel = `${MONTH_NAMES[period.month - 1]} ${period.year}`;
  const who = scope === "EMPLOYEE" && employee ? `${employee.name} (${employee.code})` : departmentId ? (departments?.find((d) => d.id === departmentId)?.label ?? "the department") : "all employees";
  const canReset = Boolean(current?.value && current.value.deleted > 0) && reason.trim().length >= 3 && understood && !busy;

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<ResetCount>("/api/hr/attendance/reset", { method: "POST", body: JSON.stringify({ ...target, reason: reason.trim() }) });
      if (!notifyHeld(toast, res)) toast.success(`Attendance reset for ${monthLabel}`, `${res.deleted} day(s) cleared for ${res.employees} employee(s)`);
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reset the month");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Reset month's attendance"
      subtitle="Clears what was marked so the month can be marked or imported again."
      onClose={onClose}
      busy={busy}
      saveKey={false}
      footer={
        <>
          <button type="button" className="button buttonSecondary" onClick={onClose} disabled={busy}>
            Keep attendance
          </button>
          <button type="button" className="button buttonDanger" onClick={reset} disabled={!canReset}>
            {busy && <span className="spinner" />} Reset {monthLabel}
          </button>
        </>
      }
    >
      <div style={{ display: "grid", gap: "0.875rem" }}>
        <div className="field">
          <label>Month</label>
          <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        </div>

        <div className="field">
          <label>Whose attendance</label>
          <div style={{ display: "grid", gap: "0.375rem" }}>
            <label className="checkboxRow" style={{ opacity: employee ? 1 : 0.55 }}>
              <input type="radio" name="reset-scope" checked={scope === "EMPLOYEE"} disabled={!employee} onChange={() => setScope("EMPLOYEE")} />
              {employee ? `This employee only — ${employee.name} (${employee.code})` : "This employee only (choose one on the screen first)"}
            </label>
            <label className="checkboxRow">
              <input type="radio" name="reset-scope" checked={scope === "ALL"} onChange={() => setScope("ALL")} />
              All employees
            </label>
            {scope === "ALL" && (
              <Select className="select" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label="Department" style={{ marginLeft: "1.5rem", width: "auto" }}>
                <option value="">All departments</option>
                {departments?.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>

        {current === null ? (
          <div className="banner bannerInfo">
            <span className="spinner" /> Counting the marked days…
          </div>
        ) : current.error ? (
          <div className="banner bannerError">{current.error}</div>
        ) : current.value && current.value.deleted === 0 ? (
          <div className="banner bannerInfo">
            Nothing is marked for {who} in {monthLabel}
            {current.value.keptLeave > 0 ? ` (only ${current.value.keptLeave} day(s) on approved leave, which stay)` : ""}.
          </div>
        ) : current.value ? (
          <div className="banner bannerWarning">
            <div>
              <strong>
                {current.value.deleted} marked day(s) of {current.value.employees} employee(s)
              </strong>{" "}
              in {monthLabel} will be cleared — statuses, In / Out times and notes, from every source (sheets, imports, punches, approved corrections).
              {current.value.keptLeave > 0 ? ` ${current.value.keptLeave} day(s) on approved leave stay; cancel the leave to change them.` : ""} Until marked again, unmarked working days count as present. A draft payroll for
              the month must be regenerated.
            </div>
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="reset-reason">
            Reason<span className="req" aria-hidden>*</span>
          </label>
          <textarea id="reset-reason" className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wrong file imported for the month" maxLength={300} />
        </div>

        <label className="checkboxRow">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />I understand this clears the marked attendance and can&apos;t be undone from this screen.
        </label>

        {error && <div className="banner bannerError">{error}</div>}
      </div>
    </Modal>
  );
}
