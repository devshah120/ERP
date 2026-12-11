"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope, useUnsavedChangesWarning } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import Pagination from "@/components/ui/Pagination";
import FilterDropdown from "@/components/ui/FilterDropdown";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { MONTH_NAMES, WEEKDAY_SHORT, useMasterOptions } from "@/components/hr/HrKit";
import { IconRefresh } from "@/components/icons";

/** A roster day: a chosen shift, a weekly off, or the usual shift with only a location. */
interface Entry {
  shiftId: string | null;
  weeklyOff: boolean;
  workLocation: string;
}

interface Cell {
  date: string;
  employed: boolean;
  holiday: string | null;
  usual: { shiftId: string | null; shiftName: string; timing: string; weeklyOff: boolean; rotation: boolean };
  roster: Entry | null;
}

interface Data {
  from: string;
  to: string;
  days: { date: string; weekday: number; locked: boolean }[];
  shifts: { id: string; name: string; timing: string; active: boolean; isDefault: boolean }[];
  locations: string[];
  total: number;
  rows: { id: string; code: string; name: string; department: string; location: string; cells: Cell[] }[];
}

type Span = "7" | "14" | "month";

const EMPTY: Entry = { shiftId: null, weeklyOff: false, workLocation: "" };
const WO = "WO";
const DAY_MS = 86_400_000;

function addDays(key: string, n: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

function firstOfMonth(key: string): string {
  return `${key.slice(0, 7)}-01`;
}

function daysInMonth(key: string): number {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Monday of the week that holds today. */
function thisMonday(): string {
  const now = new Date();
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const back = (today.getUTCDay() + 6) % 7;
  return new Date(today.getTime() - back * DAY_MS).toISOString().slice(0, 10);
}

/** "01/12" from "2026-12-01". */
const ddmm = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

const same = (a: Entry, b: Entry) => a.shiftId === b.shiftId && a.weeklyOff === b.weeklyOff && a.workLocation.trim() === b.workLocation.trim();
const choiceOf = (e: Entry) => (e.weeklyOff ? WO : (e.shiftId ?? ""));

/**
 * Day-wise Shift Roster: one row per employee, one column per day, and in
 * each cell the shift worked (or WO) and the location. "Usual" leaves the day
 * to the employee's rotation or own shift.
 */
export default function ShiftRosterView() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const canEdit = hasPermission("hr-shift-roster.edit");
  const departments = useMasterOptions("hr-departments", (r) => String(r.name));

  const [from, setFrom] = useState(thisMonday);
  const [span, setSpan] = useState<Span>("7");
  const [departmentId, setDepartmentId] = useState("");
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** Unsaved cells, keyed "employeeId:date". Kept across pages and spans until saved or discarded. */
  const [edits, setEdits] = useState<Map<string, Entry>>(new Map());
  /** What each edited cell held when loaded, so an edit back to it drops out. */
  const [originals, setOriginals] = useState<Map<string, Entry>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [fill, setFill] = useState({ choice: "", location: "", weekdays: "all" });

  const days = span === "month" ? daysInMonth(from) : Number(span);

  useEffect(() => {
    const h = setTimeout(() => {
      setApplied(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(h);
  }, [query]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ from, days: String(days), page: String(page), pageSize: String(pageSize) });
      if (applied) p.set("query", applied);
      if (departmentId) p.set("departmentId", departmentId);
      setData(await apiFetch<Data>(`/api/hr/shifts/roster?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [from, days, page, pageSize, applied, departmentId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const shiftById = useMemo(() => new Map((data?.shifts ?? []).map((s) => [s.id, s])), [data]);
  const lockedDays = useMemo(() => new Set((data?.days ?? []).filter((d) => d.locked).map((d) => d.date)), [data]);
  const dirty = edits.size > 0;
  useUnsavedChangesWarning(dirty && !saving);

  function stored(cell: Cell): Entry {
    return cell.roster ?? EMPTY;
  }

  function current(empId: string, cell: Cell): Entry {
    return edits.get(`${empId}:${cell.date}`) ?? stored(cell);
  }

  function editable(cell: Cell): boolean {
    return canEdit && cell.employed && !lockedDays.has(cell.date);
  }

  /** Sets cells, dropping any that end up as they were loaded. */
  function put(changes: { empId: string; cell: Cell; next: Entry }[]) {
    setEdits((prev) => {
      const out = new Map(prev);
      for (const { empId, cell, next } of changes) {
        const key = `${empId}:${cell.date}`;
        if (same(next, stored(cell))) out.delete(key);
        else out.set(key, { ...next, workLocation: next.workLocation.trim() });
      }
      return out;
    });
    setOriginals((prev) => {
      const out = new Map(prev);
      for (const { empId, cell } of changes) out.set(`${empId}:${cell.date}`, stored(cell));
      return out;
    });
  }

  function setChoice(empId: string, cell: Cell, choice: string) {
    const was = current(empId, cell);
    put([{ empId, cell, next: { shiftId: choice && choice !== WO ? choice : null, weeklyOff: choice === WO, workLocation: was.workLocation } }]);
  }

  function setLocation(empId: string, cell: Cell, location: string) {
    put([{ empId, cell, next: { ...current(empId, cell), workLocation: location } }]);
  }

  function applyFill() {
    if (!data || selected.size === 0) return;
    const changes: { empId: string; cell: Cell; next: Entry }[] = [];
    for (const row of data.rows) {
      if (!selected.has(row.id)) continue;
      for (const cell of row.cells) {
        if (!editable(cell)) continue;
        const wd = new Date(`${cell.date}T00:00:00Z`).getUTCDay();
        if (fill.weekdays === "weekdays" && (wd === 0 || wd === 6)) continue;
        if (fill.weekdays !== "all" && fill.weekdays !== "weekdays" && wd !== Number(fill.weekdays)) continue;
        const was = current(row.id, cell);
        const next: Entry =
          fill.choice === "keep"
            ? { ...was }
            : { shiftId: fill.choice && fill.choice !== WO ? fill.choice : null, weeklyOff: fill.choice === WO, workLocation: was.workLocation };
        if (fill.location) next.workLocation = fill.location === "-" ? "" : fill.location;
        changes.push({ empId: row.id, cell, next });
      }
    }
    put(changes);
    toast.success(`Filled ${changes.length} day(s)`, "Save to apply them.");
  }

  const save = useCallback(async () => {
    if (edits.size === 0 || saving) return false;
    setSaving(true);
    try {
      const changes = [...edits].map(([key, e]) => {
        const [employeeId, date] = key.split(":");
        return { employeeId, date, shiftId: e.shiftId, weeklyOff: e.weeklyOff, workLocation: e.workLocation };
      });
      const res = await apiFetch<{ saved: number; cleared: number }>("/api/hr/shifts/roster", { method: "PUT", body: JSON.stringify({ changes }) });
      setEdits(new Map());
      setOriginals(new Map());
      if (!notifyHeld(toast, res)) {
        toast.success("Shift roster saved", `${res.saved} day(s) set${res.cleared ? `, ${res.cleared} back to the usual shift` : ""}. Attendance follows it for those days.`);
      }
      await load();
    } catch (err) {
      toast.error("Could not save", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }, [edits, saving, toast, load]);

  function discard() {
    setEdits(new Map());
    setOriginals(new Map());
  }

  useShortcutScope({ onSave: canEdit ? save : undefined, onRefresh: load });

  function move(dir: 1 | -1) {
    if (span === "month") {
      const [y, m] = from.split("-").map(Number);
      const d = new Date(Date.UTC(y, m - 1 + dir, 1));
      setFrom(d.toISOString().slice(0, 10));
    } else setFrom(addDays(from, dir * Number(span)));
  }

  function changeSpan(next: Span) {
    setSpan(next);
    if (next === "month") setFrom(firstOfMonth(from));
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const pageIds = data?.rows.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const activeShifts = (data?.shifts ?? []).filter((s) => s.active);
  const title = data ? (span === "month" ? `${MONTH_NAMES[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}` : `${ddmm(data.from)}/${data.from.slice(0, 4)} – ${ddmm(data.to)}/${data.to.slice(0, 4)}`) : "";
  const anyLocked = (data?.days ?? []).some((d) => d.locked);

  return (
    <>
      <PageHeader
        title="Day-wise shift roster"
        description="Pick each employee's shift, weekly off (WO) and location day by day. A roster day overrides their shift rotation and their own shift for that day; “Usual” leaves the day to them."
        actions={
          <>
            <Link href="/hr-shift-rotations" className="button buttonSecondary">
              Shift rotation
            </Link>
            <Link href="/hr/shifts/assign/employees" className="button buttonSecondary">
              Assign shift
            </Link>
          </>
        }
      />

      {data && data.shifts.length === 0 && (
        <div className="banner bannerInfo" style={{ marginBottom: "1rem" }}>
          <span>
            No shifts yet. <Link href="/hr-shifts/new" className="textLink">Create one</Link>, then plan the roster here.
          </span>
        </div>
      )}
      {anyLocked && (
        <div className="banner bannerWarning" style={{ marginBottom: "1rem" }}>
          <span>Payroll is approved for some of these days, so they are locked.</span>
        </div>
      )}

      <section className="dirFilters">
        <div className="dirFilterRow">
          <div className="rosterNav">
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => move(-1)} aria-label="Earlier">
              ‹
            </button>
            <input type="date" className="input" value={from} onChange={(e) => e.target.value && setFrom(span === "month" ? firstOfMonth(e.target.value) : e.target.value)} aria-label="From" />
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => move(1)} aria-label="Later">
              ›
            </button>
            <Select className="select" style={{ width: "auto" }} value={span} onChange={(e) => changeSpan(e.target.value as Span)} aria-label="Days shown">
              <option value="7">1 week</option>
              <option value="14">2 weeks</option>
              <option value="month">Month</option>
            </Select>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => setFrom(span === "month" ? firstOfMonth(thisMonday()) : thisMonday())}>
              This week
            </button>
          </div>
          <FilterDropdown label="Department" value={departmentId} onChange={(v) => (setDepartmentId(v), setPage(1))} options={(departments ?? []).map((d) => ({ value: d.id, label: d.label }))} />
          <div className="dirSearch">
            <SearchBox value={query} onChange={setQuery} placeholder="Search name, code, location…" width="100%" />
          </div>
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
        {canEdit && (
          <div className="dirFilterFoot rosterFill">
            <span className="hrMuted">{selected.size > 0 ? `${selected.size} selected: fill` : "Select employees to fill many days at once"}</span>
            <Select className="select" style={{ width: "auto" }} value={fill.choice} onChange={(e) => setFill({ ...fill, choice: e.target.value })} aria-label="Fill with shift" disabled={selected.size === 0}>
              <option value="keep">Shift: keep as is</option>
              <option value="">Usual shift</option>
              <option value={WO}>WO (weekly off)</option>
              {activeShifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.timing})
                </option>
              ))}
            </Select>
            <input
              className="input"
              style={{ width: "10rem" }}
              list="roster-locations"
              placeholder="Location (- clears)"
              value={fill.location}
              onChange={(e) => setFill({ ...fill, location: e.target.value })}
              aria-label="Fill with location"
              disabled={selected.size === 0}
            />
            <Select className="select" style={{ width: "auto" }} value={fill.weekdays} onChange={(e) => setFill({ ...fill, weekdays: e.target.value })} aria-label="On which days" disabled={selected.size === 0}>
              <option value="all">Every day shown</option>
              <option value="weekdays">Mon–Fri</option>
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <option key={d} value={String(d)}>
                  Every {WEEKDAY_SHORT[d]}
                </option>
              ))}
            </Select>
            <button type="button" className="button buttonSecondary" onClick={applyFill} disabled={selected.size === 0 || (fill.choice === "keep" && !fill.location)}>
              Fill
            </button>
            <div className="rosterSave">
              {dirty && <span className="hrMuted">{edits.size} unsaved day(s)</span>}
              {dirty && (
                <button type="button" className="button buttonGhost buttonSm" onClick={discard} disabled={saving}>
                  Discard
                </button>
              )}
              <button type="button" data-save className="button buttonPrimary" onClick={save} disabled={saving || !dirty}>
                {saving && <span className="spinner" />} Save
              </button>
            </div>
          </div>
        )}
      </section>

      <datalist id="roster-locations">
        {(data?.locations ?? []).map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>

      {!data && !error && <SkeletonBlock height="20rem" />}
      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the roster."} onRetry={load} />}
      {data && data.rows.length === 0 && <EmptyState variant={applied || departmentId ? "search" : undefined} title={applied || departmentId ? "Nobody matches these filters" : "No employees on the rolls in these days"} />}

      {data && data.rows.length > 0 && (
        <>
          <div className="hrMuted" style={{ margin: "0 0 0.5rem" }}>
            {title} · {data.total} employee(s)
          </div>
          <div className="regWrap">
            <table className="regTable rosterTable">
              <thead>
                <tr>
                  {canEdit && (
                    <th className="rosterCheck">
                      <input
                        type="checkbox"
                        aria-label="Select everyone on this page"
                        checked={allOnPage}
                        onChange={() =>
                          setSelected((s) => {
                            const next = new Set(s);
                            for (const id of pageIds) {
                              if (allOnPage) next.delete(id);
                              else next.add(id);
                            }
                            return next;
                          })
                        }
                      />
                    </th>
                  )}
                  <th className="regName">Employee</th>
                  {data.days.map((d) => (
                    <th key={d.date} className={d.weekday === 0 ? "regWeekend" : undefined} title={d.locked ? "Payroll approved: locked" : undefined}>
                      {WEEKDAY_SHORT[d.weekday]} {ddmm(d.date)}
                      {d.locked && " 🔒"}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.id} data-selected={selected.has(row.id) || undefined}>
                    {canEdit && (
                      <td className="rosterCheck">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.name}`}
                          checked={selected.has(row.id)}
                          onChange={() =>
                            setSelected((s) => {
                              const next = new Set(s);
                              if (next.has(row.id)) next.delete(row.id);
                              else next.add(row.id);
                              return next;
                            })
                          }
                        />
                      </td>
                    )}
                    <td className="regName">
                      <Link href={`/hr/employees/${row.id}`} className="cellLink">
                        {row.name}
                      </Link>
                      <div className="hrMuted">
                        {row.code}
                        {row.department ? ` · ${row.department}` : ""}
                      </div>
                    </td>
                    {row.cells.map((cell) => {
                      const key = `${row.id}:${cell.date}`;
                      const e = current(row.id, cell);
                      const changed = edits.has(key);
                      const set = Boolean(e.shiftId || e.weeklyOff);
                      const usualLabel = cell.usual.weeklyOff ? "WO" : cell.usual.shiftName;
                      const shift = e.shiftId ? shiftById.get(e.shiftId) : undefined;
                      const can = editable(cell);
                      const tip = [
                        cell.holiday ? `Holiday: ${cell.holiday}` : "",
                        `Usual: ${cell.usual.weeklyOff ? "weekly off" : `${cell.usual.shiftName} ${cell.usual.timing}`}${cell.usual.rotation ? " (rotation)" : ""}`,
                        shift ? `Roster: ${shift.name} ${shift.timing}` : e.weeklyOff ? "Roster: weekly off" : "",
                        originals.has(key) && changed ? "Unsaved" : "",
                      ]
                        .filter(Boolean)
                        .join("\n");
                      if (!cell.employed) {
                        return (
                          <td key={cell.date} className="rosterCell" data-off title="Not on the rolls">
                            <span className="cellMuted">—</span>
                          </td>
                        );
                      }
                      return (
                        <td key={cell.date} className="rosterCell" data-set={set || undefined} data-changed={changed || undefined} data-wo={(set ? e.weeklyOff : cell.usual.weeklyOff) || undefined} data-holiday={cell.holiday ? true : undefined} title={tip}>
                          <select className="rosterSelect" value={choiceOf(e)} onChange={(ev) => setChoice(row.id, cell, ev.target.value)} disabled={!can} aria-label={`${row.name} ${cell.date} shift`}>
                            <option value="">{cell.holiday ? `Holiday` : usualLabel} · usual</option>
                            <option value={WO}>WO</option>
                            {(data?.shifts ?? [])
                              .filter((s) => s.active || s.id === e.shiftId)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                          </select>
                          <input
                            className="rosterInput"
                            list="roster-locations"
                            value={e.workLocation}
                            placeholder={row.location || "Location"}
                            onChange={(ev) => setLocation(row.id, cell, ev.target.value)}
                            disabled={!can}
                            aria-label={`${row.name} ${cell.date} location`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
        </>
      )}
    </>
  );
}
