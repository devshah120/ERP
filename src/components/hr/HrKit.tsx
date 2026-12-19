"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import Select from "@/components/ui/Select";

/** Small building blocks shared by the HRMS screens. */

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function fmtDate(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v.length === 10 ? `${v}T00:00:00Z` : v) : v;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

export function todayKey(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function minutesLabel(m: number): string {
  if (!m) return "—";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h}h ${mm.toString().padStart(2, "0")}m` : `${mm}m`;
}

export function Kpi({ label, value, sub, href }: { label: string; value: ReactNode; sub?: ReactNode; href?: string }) {
  const body = (
    <>
      <span className="hrKpiLabel">{label}</span>
      <span className="hrKpiValue">{value}</span>
      {sub && <span className="hrKpiSub">{sub}</span>}
    </>
  );
  return href ? (
    <Link href={href} className="hrKpi">
      {body}
    </Link>
  ) : (
    <div className="hrKpi">{body}</div>
  );
}

export function Card({ title, action, children, bodyStyle }: { title: ReactNode; action?: ReactNode; children: ReactNode; bodyStyle?: React.CSSProperties }) {
  return (
    <section className="card">
      <div className="cardHeader">
        <h2 className="cardTitle" style={{ margin: 0 }}>
          {title}
        </h2>
        {action}
      </div>
      <div className="cardBody" style={bodyStyle}>
        {children}
      </div>
    </section>
  );
}

export function AttCode({ code }: { code: string }) {
  if (!code) return <span className="hrMuted">·</span>;
  return (
    <span className="attCode" data-code={code.startsWith("HD") ? "HD" : code} title={HALF_DAY_TITLES[code]}>
      {code}
    </span>
  );
}

export const ATT_LEGEND: [string, string][] = [
  ["P", "Present"],
  ["A", "Absent"],
  ["HD1", "Half day: present 1st half"],
  ["HD2", "Half day: present 2nd half"],
  ["HD", "Half day (half not recorded)"],
  ["L", "Paid leave"],
  ["LOP", "Unpaid leave"],
  ["H", "Holiday"],
  ["WO", "Weekly off"],
  ["SW", "Weekly off / holiday between absences (unpaid)"],
  ["OD", "On duty"],
  ["-", "Not marked (paid)"],
];

const HALF_DAY_TITLES: Record<string, string> = {
  HD1: "Half day: present in the 1st half, absent / on leave in the 2nd",
  HD2: "Half day: absent / on leave in the 1st half, present in the 2nd",
};

/** "1st half" / "2nd half" ("" when not known). */
export function halfText(half: string | null | undefined): string {
  return half === "FIRST" ? "1st half" : half === "SECOND" ? "2nd half" : "";
}

/** The other half of the day ("" stays ""). */
export function otherHalfOf(half: string | null | undefined): "FIRST" | "SECOND" | "" {
  return half === "FIRST" ? "SECOND" : half === "SECOND" ? "FIRST" : "";
}

/** Half-day choices for a status picker: the half the employee was present. */
export const HALF_DAY_MARKS = [
  { value: "HALF_DAY:FIRST", label: "Half day · 1st half present" },
  { value: "HALF_DAY:SECOND", label: "Half day · 2nd half present" },
];

/** A status picker's value: a half day with its half is "HALF_DAY:FIRST" / "HALF_DAY:SECOND". */
export function markValue(status: string, presentHalf?: string | null): string {
  return status === "HALF_DAY" && (presentHalf === "FIRST" || presentHalf === "SECOND") ? `HALF_DAY:${presentHalf}` : status;
}

/** A status picker's value back to the status and the half worked. */
export function readMark(value: string): { status: string; presentHalf: "" | "FIRST" | "SECOND" } {
  const [status, half] = value.split(":");
  return { status, presentHalf: half === "FIRST" || half === "SECOND" ? half : "" };
}

export function AttLegend({ items = ATT_LEGEND }: { items?: [string, string][] }) {
  return (
    <div className="hrLegend">
      {items.map(([c, l]) => (
        <span key={c}>
          <AttCode code={c} /> {l}
        </span>
      ))}
    </div>
  );
}

/** Month + year pickers bound to one { year, month } value. */
export function MonthPicker({ year, month, onChange }: { year: number; month: number; onChange: (v: { year: number; month: number }) => void }) {
  const now = new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, i) => now - 4 + i);
  return (
    <>
      <Select className="select" style={{ width: "auto" }} value={month} onChange={(e) => onChange({ year, month: Number(e.target.value) })} aria-label="Month">
        {MONTH_NAMES.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </Select>
      <Select className="select" style={{ width: "auto" }} value={year} onChange={(e) => onChange({ year: Number(e.target.value), month })} aria-label="Year">
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </Select>
    </>
  );
}

export interface Option {
  id: string;
  label: string;
  /** Set on employee options: which of the Loan / Advance screens list the employee. */
  loanApplicable?: boolean;
  advanceApplicable?: boolean;
}

export const ADVANCE_TYPE_OPTIONS = [
  { value: "ADVANCE", label: "Salary advance" },
  { value: "LOAN", label: "Loan" },
  { value: "PF_LOAN", label: "PF loan (trust)" },
] as const;

/** The types an employee may be given: the ones ticked on their record. */
export function advanceTypesFor(o: { loanApplicable?: boolean; advanceApplicable?: boolean } | undefined | null) {
  return ADVANCE_TYPE_OPTIONS.filter((t) => (t.value === "LOAN" || t.value === "PF_LOAN" ? o?.loanApplicable : o?.advanceApplicable));
}

/** Employees who can be given a loan or an advance (either box ticked), for the Loan / Advance screens. */
export function useAdvanceEmployeeOptions(): Option[] | null {
  const all = useEmployeeOptions();
  return useMemo(() => (all ? all.filter((o) => o.loanApplicable || o.advanceApplicable) : null), [all]);
}

/** Active employees as select options, "EMP-000001 · Asha Rao". */
export function useEmployeeOptions(): Option[] | null {
  const [opts, setOpts] = useState<Option[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: { id: string; employeeCode: string; name: string; employmentStatus?: string; loanApplicable?: boolean; advanceApplicable?: boolean }[] }>("/api/masters/hr-employees?pageSize=200&status=ACTIVE&sortBy=employeeCode&sortDir=asc")
      .then((r) => {
        const current = r.items.filter((e) => !["RESIGNED", "TERMINATED", "RETIRED"].includes(e.employmentStatus ?? ""));
        if (!cancelled) setOpts(current.map((e) => ({ id: e.id, label: `${e.employeeCode} · ${e.name}`, loanApplicable: Boolean(e.loanApplicable), advanceApplicable: Boolean(e.advanceApplicable) })));
      })
      .catch(() => {
        if (!cancelled) setOpts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return opts;
}

export function useMasterOptions(resource: string, label: (r: Record<string, unknown>) => string): Option[] | null {
  const [opts, setOpts] = useState<Option[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: Record<string, unknown>[] }>(`/api/masters/${resource}?pageSize=200&status=ACTIVE`)
      .then((r) => {
        if (!cancelled) setOpts(r.items.map((x) => ({ id: String(x.id), label: label(x) })));
      })
      .catch(() => {
        if (!cancelled) setOpts([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- label is a formatting callback; reload only when the resource changes
  }, [resource]);
  return opts;
}

/** Downloads a server-generated export (xlsx/csv) through a plain link, keeping cookies. */
export function downloadHref(path: string, params: Record<string, string | number | undefined>, format: "xlsx" | "csv" | "pdf") {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  q.set("format", format);
  return `${path}?${q.toString()}`;
}

export const CLAIM_CATEGORY_LABELS: Record<string, string> = {
  TRAVEL: "Travel",
  FOOD: "Food",
  ACCOMMODATION: "Accommodation",
  FUEL: "Fuel",
  PHONE_INTERNET: "Phone & internet",
  MEDICAL: "Medical",
  OFFICE_SUPPLIES: "Office supplies",
  OTHER: "Other",
};

/** What went wrong, for a form: a validation failure lists each field's message instead of just "Validation failed". */
export function apiErrorText(err: unknown, fallback = "Something went wrong"): string {
  if (!(err instanceof ApiError)) return fallback;
  const details = Array.isArray(err.errors)
    ? [...new Set((err.errors as { message?: string }[]).map((e) => e?.message).filter((m): m is string => Boolean(m)))]
    : [];
  return details.length > 0 ? details.join(" · ") : err.message;
}
