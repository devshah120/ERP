"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope, useUnsavedChangesWarning } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import SearchSelect from "@/components/resource/SearchSelect";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { Kpi, MonthPicker, WEEKDAY_SHORT, minutesLabel, MONTH_NAMES } from "@/components/hr/HrKit";
import { LABOUR_STATUSES, liveTimes } from "@/components/hr/labourDay";
import { IconCheck, IconChevronLeft, IconChevronRight, IconSave } from "@/components/icons";
import Select from "@/components/ui/Select";
import LabourAttendanceImportButton from "@/components/hr/LabourAttendanceImportButton";

interface Day {
  date: string;
  weekday: number;
  dayKind: "WORKING" | "WEEKLY_OFF" | "HOLIDAY";
  holiday: string | null;
  onRolls: boolean;
  future: boolean;
  /** The approved labour payroll that freezes this day. */
  lockedBy: string | null;
  suggested: string;
  contractorId: string;
  record: { status: string; checkIn: string; checkOut: string; workedMinutes: number; overtimeMinutes: number; notes: string } | null;
}

interface WorkerContractor {
  id: string;
  name: string;
  code: string;
  current: boolean;
  minOvertimeMinutes: number;
  shift: { name: string; startTime: string; endTime: string; lengthMinutes: number };
}

interface Sheet {
  year: number;
  month: number;
  contractors: { id: string; code: string; name: string }[];
  workers: { id: string; name: string; code: string }[];
  worker: { id: string; name: string; code: string; phone: string; active: boolean; contractors: WorkerContractor[] } | null;
  days: Day[];
  summary: { present: number; halfDays: number; absent: number; weeklyOffs: number; holidays: number; unmarked: number; paidOffDays?: number; payableDays: number; overtimeMinutes: number } | null;
}

interface Draft {
  contractorId: string;
  status: string;
  checkIn: string;
  checkOut: string;
  notes: string;
}

const WORKING = new Set(["PRESENT", "HALF_DAY"]);
const NO_BULK = { status: "PRESENT", contractorId: "", checkIn: "", checkOut: "" };

function thisMonth() {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function stepMonth(p: { year: number; month: number }, n: number) {
  const m = p.month - 1 + n;
  return { year: p.year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 + 1 };
}

/** Monthly labour attendance: mark one contract worker's whole month in one go. */
export default function LabourMonthAttendancePage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const [workerId, setWorkerId] = useState("");
  const [contractorId, setContractorId] = useState("");
  const [period, setPeriod] = useState(thisMonth());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(NO_BULK);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  /** A switch to another worker, contractor or month waiting for "discard changes?". */
  const [pendingSwitch, setPendingSwitch] = useState<(() => void) | null>(null);

  // Opened from the register with ?worker=<id>&year=&month=.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const id = q.get("worker");
    const y = Number(q.get("year"));
    const m = Number(q.get("month"));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off read of the URL on arrival
    if (id) setWorkerId(id);
    if (y && m >= 1 && m <= 12) setPeriod({ year: y, month: m });
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ year: String(period.year), month: String(period.month) });
      if (workerId) p.set("workerId", workerId);
      if (contractorId) p.set("contractorId", contractorId);
      const data = await apiFetch<Sheet>(`/api/hr/contract-labour/attendance/monthly?${p.toString()}`);
      setSheet(data);
      const next: Record<string, Draft> = {};
      for (const d of data.days) {
        next[d.date] = d.record
          ? { contractorId: d.contractorId, status: d.record.status, checkIn: d.record.checkIn, checkOut: d.record.checkOut, notes: d.record.notes }
          : { contractorId: d.contractorId, status: d.suggested, checkIn: "", checkOut: "", notes: "" };
      }
      setDrafts(next);
      setDirty(new Set());
      setSelected(new Set());
      setBulk(NO_BULK);
    } catch (err) {
      setError(err);
    }
  }, [workerId, contractorId, period]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const worker = sheet?.worker ?? null;
  const canEdit = hasPermission("hr-contract-attendance-monthly.edit") && Boolean(worker?.active);
  useUnsavedChangesWarning(dirty.size > 0 && !saving);

  /** Leaving unsaved changes behind (another worker or month) is confirmed first. */
  function guard(next: () => void) {
    if (dirty.size === 0) next();
    else setPendingSwitch(() => next);
  }

  function setDraft(date: string, patch: Partial<Draft>) {
    setDrafts((d) => ({ ...d, [date]: { ...d[date], ...patch } }));
    setDirty((s) => new Set(s).add(date));
  }

  /** Days up to today with nothing recorded. Days still to come are left for later: a marked day is paid. */
  const unmarked = (sheet?.days ?? []).filter((d) => d.onRolls && !d.record && !d.future && !d.lockedBy);

  function fillUnmarked() {
    const next = { ...drafts };
    const changed = new Set(dirty);
    for (const d of unmarked) {
      // A day already edited here keeps what was typed.
      if (!dirty.has(d.date)) next[d.date] = { ...next[d.date], status: d.suggested };
      changed.add(d.date);
    }
    setDrafts(next);
    setDirty(changed);
  }

  /** Status for every selected day; contractor and times only where one was chosen. */
  function applyToSelected() {
    const next = { ...drafts };
    const changed = new Set(dirty);
    const working = WORKING.has(bulk.status);
    for (const date of selected) {
      const d = next[date];
      next[date] = {
        ...d,
        status: bulk.status,
        contractorId: bulk.contractorId || d.contractorId,
        checkIn: working ? bulk.checkIn || d.checkIn : "",
        checkOut: working ? bulk.checkOut || d.checkOut : "",
      };
      changed.add(date);
    }
    setDrafts(next);
    setDirty(changed);
    setSelected(new Set());
  }

  async function save() {
    if (!sheet || !worker || dirty.size === 0 || saving) return;
    setSaving(true);
    try {
      const rows = sheet.days.filter((d) => dirty.has(d.date) && d.onRolls).map((d) => ({ date: d.date, ...drafts[d.date] }));
      const res = await apiFetch<{ saved: number }>("/api/hr/contract-labour/attendance/monthly", {
        method: "PUT",
        body: JSON.stringify({ workerId: worker.id, year: sheet.year, month: sheet.month, rows }),
      });
      if (notifyHeld(toast, res)) return void (await load());
      toast.success(`Saved ${res.saved} day${res.saved === 1 ? "" : "s"} for ${worker.name}`);
      await load();
    } catch (err) {
      toast.error("Could not save attendance", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }

  useShortcutScope({ onRefresh: load });

  const options = useMemo(() => (sheet?.workers ?? []).map((w) => ({ value: w.id, label: w.name, detail: w.code })), [sheet]);
  const contractorById = useMemo(() => new Map((worker?.contractors ?? []).map((c) => [c.id, c])), [worker]);
  const currentContractors = (worker?.contractors ?? []).filter((c) => c.current);
  const showContractor = (worker?.contractors.length ?? 0) > 1;
  const selectable = (sheet?.days ?? []).filter((d) => d.onRolls && !d.lockedBy).map((d) => d.date);
  const allSelected = selectable.length > 0 && selectable.every((d) => selected.has(d));
  const columns = 8 + (canEdit ? 1 : 0) + (showContractor ? 1 : 0);
  const s = sheet?.summary;

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  return (
    <>
      <PageHeader
        title="Monthly labour attendance"
        description={
          worker
            ? `${worker.name} · ${worker.code} · ${worker.contractors.map((c) => `${c.name} (${c.shift.startTime}–${c.shift.endTime})`).join(", ")}`
            : "Mark one contract worker's whole month at once. Only marked days are paid."
        }
        actions={
          <>
            {hasPermission("hr-contract-attendance.view") && (
              <Link href="/hr/contract-labour/attendance" className="button buttonSecondary">
                Daily attendance
              </Link>
            )}
            {hasPermission("hr-contract-attendance-register.view") && (
              <Link href="/hr/contract-labour/attendance/register" className="button buttonSecondary">
                Register
              </Link>
            )}
            <LabourAttendanceImportButton kind="monthly" year={period.year} month={period.month} contractorId={contractorId} onImported={load} />
            {canEdit && (
              <button type="button" data-save className="button buttonPrimary" onClick={save} disabled={saving || dirty.size === 0} title="Save (Ctrl + S)">
                {saving ? <span className="spinner" /> : <IconSave />} Save {dirty.size > 0 ? `(${dirty.size})` : ""}
              </button>
            )}
          </>
        }
      />

      <div className="toolbar">
        <Select
          className="select"
          style={{ width: "auto", maxWidth: "16rem" }}
          value={contractorId}
          onChange={(e) => {
            const id = e.target.value;
            guard(() => {
              setContractorId(id);
              // The chosen worker may not be one of this contractor's.
              if (id && !contractorById.has(id)) setWorkerId("");
            });
          }}
          aria-label="Contractor"
        >
          <option value="">All contractors</option>
          {(sheet?.contractors ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.code} · {c.name}
            </option>
          ))}
          {/* Chosen in another month, but with no workers in this one. */}
          {contractorId && sheet && !sheet.contractors.some((c) => c.id === contractorId) && <option value={contractorId}>Chosen contractor</option>}
        </Select>
        <div style={{ width: "18rem" }}>
          <SearchSelect id="labour-worker" value={workerId} options={options} placeholder="Choose a worker" onChange={(id) => guard(() => setWorkerId(id))} />
        </div>
        <button type="button" className="button buttonSecondary buttonIcon" onClick={() => guard(() => setPeriod(stepMonth(period, -1)))} aria-label="Previous month">
          <IconChevronLeft />
        </button>
        <MonthPicker year={period.year} month={period.month} onChange={(v) => guard(() => setPeriod(v))} />
        <button type="button" className="button buttonSecondary buttonIcon" onClick={() => guard(() => setPeriod(stepMonth(period, 1)))} aria-label="Next month">
          <IconChevronRight />
        </button>
        <div className="toolbarRight">
          {canEdit && unmarked.length > 0 && (
            <button type="button" className="button buttonSecondary" onClick={fillUnmarked} title="Up to today: present on working days, weekly off or holiday on the rest">
              <IconCheck /> Fill {unmarked.length} unmarked day{unmarked.length === 1 ? "" : "s"}
            </button>
          )}
        </div>
      </div>

      {worker && !worker.active && (
        <div className="banner bannerWarning" style={{ marginBottom: "0.75rem" }}>
          <span>{worker.name} is no longer active, so this month can only be viewed. Make the worker active again to change it.</span>
        </div>
      )}

      {s && (
        <div className="hrKpis">
          <Kpi label="Present" value={s.present} />
          <Kpi label="Half days" value={s.halfDays} />
          <Kpi label="Absent" value={s.absent} />
          <Kpi label="Weekly offs" value={s.weeklyOffs} />
          <Kpi label="Holidays" value={s.holidays} />
          <Kpi label="Not marked" value={s.unmarked} sub="Not paid" />
          <Kpi label="Payable days" value={s.payableDays} sub={s.paidOffDays ? `Includes ${s.paidOffDays} paid weekly off / holiday day(s)` : undefined} />
          <Kpi label="Overtime" value={minutesLabel(s.overtimeMinutes)} />
        </div>
      )}

      {canEdit && selected.size > 0 && (
        <div className="toolbar attBulkBar">
          <span>
            <strong>{selected.size}</strong> day{selected.size === 1 ? "" : "s"} selected
          </span>
          <Select className="select" style={{ width: "auto" }} value={bulk.status} onChange={(e) => setBulk({ ...bulk, status: e.target.value })} aria-label="Status for the selected days">
            {LABOUR_STATUSES.map((st) => (
              <option key={st.value} value={st.value}>
                {st.label}
              </option>
            ))}
          </Select>
          {currentContractors.length > 1 && (
            <Select className="select" style={{ width: "auto", maxWidth: "14rem" }} value={bulk.contractorId} onChange={(e) => setBulk({ ...bulk, contractorId: e.target.value })} aria-label="Contractor for the selected days">
              <option value="">Keep contractor</option>
              {currentContractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
          {WORKING.has(bulk.status) && (
            <>
              <input type="time" className="input attTime" value={bulk.checkIn} onChange={(e) => setBulk({ ...bulk, checkIn: e.target.value })} aria-label="Check in for the selected days" title="In time (blank keeps each day's own)" />
              <input type="time" className="input attTime" value={bulk.checkOut} onChange={(e) => setBulk({ ...bulk, checkOut: e.target.value })} aria-label="Check out for the selected days" title="Out time (blank keeps each day's own)" />
            </>
          )}
          <button type="button" className="button buttonPrimary buttonSm" onClick={applyToSelected}>
            Apply to selected
          </button>
          <button type="button" className="button buttonGhost buttonSm" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      )}

      <div className="tableWrap">
        <table className="table">
          <thead>
            <tr>
              {canEdit && (
                <th style={{ width: "2.5rem" }}>
                  <input type="checkbox" aria-label="Select every day that can be marked" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable))} />
                </th>
              )}
              <th>Date</th>
              <th>Day</th>
              {showContractor && <th>Contractor</th>}
              <th>Status</th>
              <th>In</th>
              <th>Out</th>
              <th className="numCell">Worked</th>
              <th className="numCell" title="Time worked beyond the shift's length">
                Overtime
              </th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {!sheet && !error && <SkeletonRows columns={columns} rows={8} />}
            {error !== null && (
              <tr>
                <td colSpan={columns}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load attendance."} onRetry={load} />
                </td>
              </tr>
            )}
            {sheet && !worker && !error && (
              <tr>
                <td colSpan={columns}>
                  <EmptyState
                    title={sheet.workers.length === 0 ? "No contract workers on the rolls this month" : workerId ? "That worker was not on the rolls this month" : "Choose a worker"}
                    description={sheet.workers.length === 0 ? "Add workers under Contract Labour → Workers, or bulk upload them from Excel." : "Pick someone above to see and mark every day of the month."}
                  />
                </td>
              </tr>
            )}
            {worker &&
              !error &&
              sheet!.days.map((d) => {
                const dr = drafts[d.date];
                if (!dr) return null;
                const locked = !canEdit || !d.onRolls || d.lockedBy !== null;
                const absentFromRolls = !d.onRolls && !d.record;
                const working = WORKING.has(dr.status);
                const contractor = contractorById.get(dr.contractorId);
                const changed = dirty.has(d.date);
                // Unsaved edits show the figure the server will store; saved days show the stored one.
                const shown =
                  changed && working && contractor
                    ? liveTimes(dr.checkIn, dr.checkOut, contractor.shift.lengthMinutes, contractor.minOvertimeMinutes)
                    : { worked: changed ? 0 : d.record?.workedMinutes ?? 0, overtime: changed ? 0 : d.record?.overtimeMinutes ?? 0 };
                return (
                  <tr key={d.date} data-off={d.dayKind !== "WORKING" || undefined} style={changed ? { background: "var(--accent-soft)" } : undefined}>
                    {canEdit && (
                      <td>
                        {d.onRolls && !d.lockedBy && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${d.date}`}
                            checked={selected.has(d.date)}
                            onChange={() =>
                              setSelected((cur) => {
                                const next = new Set(cur);
                                if (next.has(d.date)) next.delete(d.date);
                                else next.add(d.date);
                                return next;
                              })
                            }
                          />
                        )}
                      </td>
                    )}
                    <td style={{ whiteSpace: "nowrap" }}>
                      <strong>{Number(d.date.slice(8, 10))}</strong> {MONTH_NAMES[Number(d.date.slice(5, 7)) - 1].slice(0, 3)}
                      <span className="hrMuted"> · {WEEKDAY_SHORT[d.weekday]}</span>
                    </td>
                    <td className="hrMuted">{d.holiday ?? (d.dayKind === "WEEKLY_OFF" ? "Weekly off" : "")}</td>
                    {showContractor && (
                      <td>
                        {!absentFromRolls && (
                          <Select className="select" style={{ minWidth: "9rem" }} value={dr.contractorId} disabled={locked} onChange={(e) => setDraft(d.date, { contractorId: e.target.value })} aria-label={`Contractor on ${d.date}`}>
                            {worker.contractors
                              .filter((c) => c.current || c.id === d.contractorId)
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                          </Select>
                        )}
                      </td>
                    )}
                    <td>
                      {absentFromRolls ? (
                        <span className="hrMuted">Not on the rolls</span>
                      ) : (
                        <>
                          <Select className="select attStatusSelect" value={dr.status} disabled={locked} onChange={(e) => setDraft(d.date, { status: e.target.value })} aria-label={`Status on ${d.date}`}>
                            {LABOUR_STATUSES.map((st) => (
                              <option key={st.value} value={st.value}>
                                {st.label}
                              </option>
                            ))}
                          </Select>
                          {d.lockedBy ? <div className="hrMuted" title="The wages of this month are approved">locked by {d.lockedBy}</div> : !d.record && <div className="hrMuted">not saved yet</div>}
                        </>
                      )}
                    </td>
                    <td>
                      <input type="time" className="input attTime" value={dr.checkIn} disabled={locked || !working} onChange={(e) => setDraft(d.date, { checkIn: e.target.value })} aria-label={`Check in on ${d.date}`} />
                    </td>
                    <td>
                      <input type="time" className="input attTime" value={dr.checkOut} disabled={locked || !working} onChange={(e) => setDraft(d.date, { checkOut: e.target.value })} aria-label={`Check out on ${d.date}`} />
                    </td>
                    <td className="numCell">{minutesLabel(shown.worked)}</td>
                    <td className="numCell" title={contractor ? `Beyond the ${minutesLabel(contractor.shift.lengthMinutes)} shift${contractor.minOvertimeMinutes ? `; under ${contractor.minOvertimeMinutes} min is not counted` : ""}` : undefined}>
                      {shown.overtime > 0 ? <strong>{minutesLabel(shown.overtime)}</strong> : <span className="cellMuted">—</span>}
                    </td>
                    <td>
                      <input className="input" style={{ minWidth: "8rem" }} value={dr.notes} maxLength={300} disabled={locked} onChange={(e) => setDraft(d.date, { notes: e.target.value })} aria-label={`Note on ${d.date}`} />
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      {pendingSwitch && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          message={`${dirty.size} changed day${dirty.size === 1 ? "" : "s"} for this month have not been saved.`}
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            setDirty(new Set());
            next();
          }}
          onCancel={() => setPendingSwitch(null)}
        />
      )}
    </>
  );
}
