"use client";

import { useMemo, useState } from "react";
import SearchBox from "@/components/ui/SearchBox";
import type { Options } from "./shared";

const SHOWN = 300;

/** Pick employees: search, narrow by department / branch, tick one by one or everyone shown. */
export default function EmployeePicker({
  options,
  value,
  onChange,
  disabledIds,
  disabledNote = "Already assigned",
}: {
  options: Options;
  value: Set<string>;
  onChange: (next: Set<string>) => void;
  disabledIds?: Set<string>;
  disabledNote?: string;
}) {
  const [query, setQuery] = useState("");
  const [dept, setDept] = useState("");
  const [branch, setBranch] = useState("");
  const departments = useMemo(() => [...new Set(options.employees.map((e) => e.department).filter(Boolean))].sort(), [options]);
  const branchName = useMemo(() => new Map(options.branches.map((b) => [b.id, b.name])), [options]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.employees.filter((e) => (!dept || e.department === dept) && (!branch || e.branchId === branch) && (!q || e.name.toLowerCase().includes(q) || e.code.toLowerCase().includes(q)));
  }, [options, query, dept, branch]);
  const selectable = matches.filter((e) => !disabledIds?.has(e.id));
  const allShown = selectable.length > 0 && selectable.every((e) => value.has(e.id));

  const toggle = (id: string) => {
    const next = new Set(value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  const toggleAll = () => {
    const next = new Set(value);
    for (const e of selectable) {
      if (allShown) next.delete(e.id);
      else next.add(e.id);
    }
    onChange(next);
  };

  return (
    <div className="gfPicker">
      <div className="gfPickerBar">
        <SearchBox value={query} onChange={setQuery} placeholder="Search name or code…" width="100%" />
        {departments.length > 0 && (
          <select className="select" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department">
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
        {options.branches.length > 0 && (
          <select className="select" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
            <option value="">All branches</option>
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="gfPickerHead">
        <label className="gfCheck">
          <input type="checkbox" checked={allShown} onChange={toggleAll} disabled={!selectable.length} />
          <span>
            Select all {selectable.length > SHOWN ? `${selectable.length} matching` : "shown"}
          </span>
        </label>
        <span className="hrMuted">{value.size} selected</span>
      </div>
      <ul className="gfPickerList">
        {matches.length === 0 && <li className="hrMuted gfPickerEmpty">No employees match.</li>}
        {matches.slice(0, SHOWN).map((e) => {
          const disabled = disabledIds?.has(e.id) ?? false;
          return (
            <li key={e.id}>
              <label className="gfCheck" data-disabled={disabled || undefined}>
                <input type="checkbox" checked={disabled || value.has(e.id)} disabled={disabled} onChange={() => toggle(e.id)} />
                <span className="gfPickerName">
                  <strong>{e.name}</strong>
                  <span className="hrMuted">
                    {e.code}
                    {e.department && ` · ${e.department}`}
                    {e.branchId && branchName.get(e.branchId) ? ` · ${branchName.get(e.branchId)}` : ""}
                  </span>
                </span>
                {disabled ? <span className="badge badgeNeutral">{disabledNote}</span> : !e.hasLogin && <span className="badge badgeWarning" title="Without app access their location can't be tracked. Give portal access from the employee profile.">No app login</span>}
              </label>
            </li>
          );
        })}
        {matches.length > SHOWN && <li className="hrMuted gfPickerEmpty">Showing {SHOWN} of {matches.length}: search or filter to see the rest (Select all still takes every match).</li>}
      </ul>
    </div>
  );
}
