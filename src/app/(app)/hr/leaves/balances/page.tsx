"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import type { LeaveBalance } from "@/components/hr/LeaveForm";
import Select from "@/components/ui/Select";
import LeaveBalanceImport from "@/components/hr/LeaveBalanceImport";
import { IconUpload } from "@/components/icons";

interface Table {
  year: number;
  leaveTypes: { id: string; code: string; name: string; annualQuota: number }[];
  rows: { employeeId: string; employeeCode: string; name: string; balances: LeaveBalance[] }[];
}

interface CarryPreview {
  fromYear: number;
  toYear: number;
  committed: boolean;
  leaveTypes: { id: string; code: string; name: string; maxCarryForward: number }[];
  rows: { employeeId: string; employeeCode: string; name: string; code: string; unused: number; carried: number; lapsed: number; before: number }[];
  totals: { carried: number; lapsed: number };
}

interface Editing {
  employeeId: string;
  name: string;
  balance: LeaveBalance;
  allocated: string;
  carriedForward: string;
  notes: string;
}

export default function LeaveBalancesPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const [year, setYear] = useState(new Date().getFullYear());
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [data, setData] = useState<Table | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [carry, setCarry] = useState<CarryPreview | null>(null);
  const [carryBusy, setCarryBusy] = useState(false);
  const [carryError, setCarryError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importYear, setImportYear] = useState(year);

  useEffect(() => {
    const t = setTimeout(() => setApplied(query), 300);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ year: String(year) });
      if (applied) p.set("query", applied);
      setData(await apiFetch<Table>(`/api/hr/leaves/balances?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [year, applied]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const canAllocate = hasPermission("hr-leave-balances.allocate");

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      const res = await apiFetch<unknown>("/api/hr/leaves/balances", {
        method: "PUT",
        body: JSON.stringify({
          employeeId: editing.employeeId,
          leaveTypeId: editing.balance.leaveTypeId,
          year,
          allocated: Number(editing.allocated) || 0,
          carriedForward: Number(editing.carriedForward) || 0,
          notes: editing.notes,
        }),
      });
      if (!notifyHeld(toast, res)) toast.success(`${editing.balance.name} updated for ${editing.name}`);
      setEditing(null);
      load();
    } catch (err) {
      toast.error("Could not save", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }

  async function runCarry(commit: boolean) {
    setCarryBusy(true);
    setCarryError(null);
    try {
      const r = await apiFetch<CarryPreview>("/api/hr/leaves/carry-forward", { method: "POST", body: JSON.stringify({ fromYear: year - 1, commit }) });
      if (commit && notifyHeld(toast, r)) {
        setCarry(null);
        load();
      } else if (commit) {
        toast.success(`Carried ${r.totals.carried} day(s) into ${r.toYear}`, r.totals.lapsed ? `${r.totals.lapsed} day(s) lapsed over the limits` : undefined);
        setCarry(null);
        load();
      } else {
        setCarry(r);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Something went wrong";
      if (carry) setCarryError(msg);
      else toast.error("Could not check carry-forward", msg);
    } finally {
      setCarryBusy(false);
    }
  }

  const tv = useTableView<Table["rows"][number]>(
    "hr-leave-balances",
    [
      { key: "employee", label: "Employee", value: (r) => `${r.name} ${r.employeeCode}` },
      ...(data?.leaveTypes ?? []).map((t) => ({ key: t.code, label: t.name, type: "number" as const, value: (r: Table["rows"][number]) => r.balances.find((b) => b.leaveTypeId === t.id)?.available ?? "" })),
    ],
    data?.rows
  );

  useShortcutScope({ onRefresh: load });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  const cols = (data?.leaveTypes.length ?? 0) + 1;

  return (
    <>
      <PageHeader
        title="Leave balances"
        description={`Days available in ${year}: granted (the days set for the leave type in the leave group assigned to the employee's grade, pro-rated for people who joined this year, unless changed here; no group, no leave) plus carry-forward, minus approved leave.${canAllocate ? " Click a number to change what an employee is granted." : ""}`}
        actions={
          <>
            {canAllocate && (
              <button type="button" className="button buttonSecondary" onClick={() => runCarry(false)} disabled={carryBusy} title={`Move unused ${year - 1} leave into ${year}`}>
                {carryBusy && !carry && <span className="spinner" />} Carry forward from {year - 1}
              </button>
            )}
            {hasPermission("hr-leave-balances.import") && (
              <button type="button" className="button buttonSecondary" onClick={() => {
                  setImportYear(year);
                  setImporting(true);
                }}
                title="Set granted and carried-forward days for many employees from an Excel sheet">
                <IconUpload /> Import
              </button>
            )}
            <Link href="/hr-leave-types" className="button buttonSecondary">
              Leave types
            </Link>
          </>
        }
      />
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder="Search employee…" width="16rem" />
        <Select className="select" style={{ width: "auto" }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
          {[year - 2, year - 1, year, year + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
        <div className="toolbarRight">
          <TableTools view={tv} />
        </div>
      </div>

      <div className="tableWrap">
        <table className="table" {...tv.tableProps}>
          <thead>
            <tr>
              <th>Employee</th>
              {data?.leaveTypes.map((t) => (
                <th key={t.id} className="numCell" title={t.name}>
                  {t.code}
                </th>
              ))}
            </tr>
            <FilterRow view={tv} />
          </thead>
          <tbody>
            {!data && !error && <SkeletonRows columns={5} rows={6} />}
            {error !== null && (
              <tr>
                <td colSpan={cols}>
                  <ErrorState message={error instanceof ApiError ? error.message : "Could not load balances."} onRetry={load} />
                </td>
              </tr>
            )}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={cols}>
                  <EmptyState title="No employees" />
                </td>
              </tr>
            )}
            <NoMatches view={tv} />
            {tv.rows.map((r) => (
              <tr key={r.employeeId}>
                <td>
                  <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                    {r.name}
                  </Link>
                  <div className="hrMuted">{r.employeeCode}</div>
                </td>
                {data?.leaveTypes.map((t) => {
                  const b = r.balances.find((x) => x.leaveTypeId === t.id);
                  if (!b) return <td key={t.id} />;
                  const label = (
                    <>
                      <strong style={b.available < 0 ? { color: "var(--danger)" } : undefined}>{b.available}</strong>
                      <span className="hrMuted"> / {b.allocated + b.carriedForward + (b.otCredit ?? 0)}</span>
                      {b.prorated && <div className="hrMuted">pro-rated</div>}
                      {b.carriedForward > 0 && <div className="hrMuted">+{b.carriedForward} carried</div>}
                      {(b.otCredit ?? 0) > 0 && <div className="hrMuted" title="OT days credited as leave (Employee Overtime Calculation)">+{b.otCredit} from OT</div>}
                      {b.pending > 0 && <div className="hrMuted">{b.pending} pending</div>}
                    </>
                  );
                  return (
                    <td key={t.id} className="numCell">
                      {canAllocate ? (
                        <button
                          type="button"
                          style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", color: "inherit", textAlign: "right" }}
                          title={`${b.used} used. Click to change the grant.`}
                          onClick={() => setEditing({ employeeId: r.employeeId, name: r.name, balance: b, allocated: String(b.allocated), carriedForward: String(b.carriedForward), notes: "" })}
                        >
                          {label}
                        </button>
                      ) : (
                        label
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {carry && (
        <Modal
          title={`Carry forward ${carry.fromYear} → ${carry.toYear}`}
          saveKey={false}
          subtitle={
            carry.leaveTypes.length === 0
              ? "No active leave type is set to carry forward. Turn it on in Leave types."
              : `Unused ${carry.fromYear} days of ${carry.leaveTypes.map((t) => `${t.code}${t.maxCarryForward ? ` (up to ${t.maxCarryForward})` : ""}`).join(", ")} move into ${carry.toYear}; anything over the limit lapses. Running it again recalculates.`
          }
          onClose={() => setCarry(null)}
          busy={carryBusy}
          width="44rem"
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setCarry(null)} disabled={carryBusy}>
                Cancel
              </button>
              <button type="button" className="button buttonPrimary" onClick={() => runCarry(true)} disabled={carryBusy || carry.rows.length === 0}>
                {carryBusy && <span className="spinner" />} Carry {carry.totals.carried} day(s) forward
              </button>
            </>
          }
        >
          {carryError && (
            <div className="banner bannerError" style={{ marginBottom: "0.75rem" }}>
              <span>{carryError}</span>
            </div>
          )}
          {carry.rows.length === 0 ? (
            <EmptyState compact title="Nothing to carry forward" description={`No employee has unused ${carry.fromYear} leave of a carry-forward type.`} />
          ) : (
            <div className="tableWrap" style={{ maxHeight: "22rem", overflow: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Type</th>
                    <th className="numCell">Unused</th>
                    <th className="numCell">Carried</th>
                    <th className="numCell">Lapses</th>
                    <th className="numCell">Now in {carry.toYear}</th>
                  </tr>
                </thead>
                <tbody>
                  {carry.rows.map((r) => (
                    <tr key={`${r.employeeId}-${r.code}`}>
                      <td>
                        {r.name}
                        <div className="hrMuted">{r.employeeCode}</div>
                      </td>
                      <td>{r.code}</td>
                      <td className="numCell">{r.unused}</td>
                      <td className="numCell">
                        <strong>{r.carried}</strong>
                      </td>
                      <td className="numCell" style={r.lapsed ? { color: "var(--danger)" } : undefined}>
                        {r.lapsed || "—"}
                      </td>
                      <td className="numCell">{r.before || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}

      {editing && (
        <Modal
          title={`${editing.balance.name} · ${editing.name}`}
          subtitle={`${year}: ${editing.balance.used} day(s) used, ${editing.balance.pending} pending`}
          onClose={() => setEditing(null)}
          busy={saving}
          footer={
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setEditing(null)} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="button buttonPrimary" onClick={save} disabled={saving}>
                {saving && <span className="spinner" />} Save
              </button>
            </>
          }
        >
          <div className="formGrid">
            <div className="field">
              <label htmlFor="al-days">Days granted for {year}</label>
              <input id="al-days" className="input" type="number" min={0} step={0.5} value={editing.allocated} onChange={(e) => setEditing({ ...editing, allocated: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="al-cf">Carried forward from {year - 1}</label>
              <input id="al-cf" className="input" type="number" min={0} step={0.5} value={editing.carriedForward} onChange={(e) => setEditing({ ...editing, carriedForward: e.target.value })} />
            </div>
            <div className="field fieldSpanFull">
              <label htmlFor="al-notes">Note</label>
              <input id="al-notes" className="input" value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} placeholder="e.g. extra days agreed at joining" />
            </div>
          </div>
        </Modal>
      )}

      {importing && (
        <Modal
          title="Import leave balances"
          subtitle="Days granted and carried forward per employee and leave type, from Excel. Nothing is saved until you upload."
          onClose={() => setImporting(false)}
          width="52rem"
          saveKey={false}
          footer={
            <button type="button" className="button buttonSecondary" onClick={() => setImporting(false)}>
              Close
            </button>
          }
        >
          <LeaveBalanceImport
            plain
            year={importYear}
            onYearChange={setImportYear}
            canEdit={hasPermission("hr-leave-balances.import")}
            onSaved={() => {
              // Show the year just imported (changing the year reloads by itself).
              if (importYear !== year) setYear(importYear);
              else load();
            }}
          />
        </Modal>
      )}
    </>
  );
}
