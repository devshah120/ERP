"use client";

import { useState } from "react";
import { useAuth } from "@/app/(app)/AuthProvider";
import ImportDialog from "@/components/table/ImportDialog";
import { MonthPicker, fmtDate } from "@/components/hr/HrKit";
import { IconUpload } from "@/components/icons";

const HINT: Record<"daily" | "monthly", string> = {
  daily: "Only this date. One row per employee: Status, In, Out and Note (Worked and Late are calculated).",
  monthly: "A finished month as a grid: one row per employee and a column per day (Day1 … Day31), a status in each day (P, A, HD, OD, W, HO). The month still running is entered on Daily attendance.",
};

/** The two monthly templates; an upload in either layout is read the same way. */
const LAYOUTS = [
  { id: "grid", label: "Status grid", hint: "A status per day (Day1 … Day31)." },
  { id: "punches", label: "In & Out grid", hint: "One row per employee with an In and an Out column per day (Day1 In, Day1 Out …), filled with the saved punches. Status is worked out from the times." },
] as const;
type Layout = (typeof LAYOUTS)[number]["id"];

/** The latest month that has finished, for the dialog to open on when the screen shows the running one. */
function lastFinishedMonth(year: number, month: number) {
  const now = new Date();
  const running = year > now.getFullYear() || (year === now.getFullYear() && month >= now.getMonth() + 1);
  if (!running) return { year, month };
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

/**
 * "Import" for an attendance screen, the same dialog as the Employee import: download an Excel or CSV
 * template, fill it, upload, check, import.
 *  - Daily attendance: the file is for the date the screen shows.
 *  - Monthly attendance: the file is for the month chosen in the dialog.
 * Shown only to people who may mark attendance on that screen.
 */
export default function AttendanceImportButton(
  props: { kind: "daily"; date: string; onImported: () => void } | { kind: "monthly"; year: number; month: number; onImported: () => void }
) {
  const { hasPermission } = useAuth();
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState(props.kind === "monthly" ? lastFinishedMonth(props.year, props.month) : { year: 0, month: 0 });
  const [layout, setLayout] = useState<Layout>("grid");
  if (!hasPermission(props.kind === "daily" ? "hr-attendance.edit" : "hr-attendance-monthly.edit")) return null;

  const extra: Record<string, string> = props.kind === "daily" ? { kind: "daily", date: props.date } : { kind: "monthly", year: String(period.year), month: String(period.month), layout };
  return (
    <>
      <button
        type="button"
        className="button buttonSecondary"
        title={HINT[props.kind]}
        onClick={() => {
          if (props.kind === "monthly") setPeriod(lastFinishedMonth(props.year, props.month));
          setOpen(true);
        }}
      >
        <IconUpload /> Import
      </button>
      {open && (
        <ImportDialog
          resource={`hr-attendance-${props.kind}`}
          title={props.kind === "daily" ? `attendance for ${fmtDate(props.date)}` : "monthly attendance"}
          apiBase="/api/hr/attendance/import"
          extra={extra}
          summaryLabel="Will save"
          headerSlot={
            <>
              {props.kind === "daily" ? (
                <span style={{ fontSize: "0.8125rem", fontWeight: 600 }}>Date: {fmtDate(props.date)}</span>
              ) : (
                <>
                  <span style={{ fontSize: "0.8125rem", fontWeight: 600 }}>Month</span>
                  <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
                  <span style={{ fontSize: "0.8125rem", fontWeight: 600, marginLeft: "0.5rem" }}>Template</span>
                  <span className="segmented" role="radiogroup" aria-label="Template layout">
                    {LAYOUTS.map((l) => (
                      <button key={l.id} type="button" role="radio" aria-checked={layout === l.id} data-selected={layout === l.id} title={l.hint} onClick={() => setLayout(l.id)}>
                        {l.label}
                      </button>
                    ))}
                  </span>
                </>
              )}
              <span style={{ fontSize: "0.75rem", color: "var(--text-muted, #667085)" }}>
                {props.kind === "monthly" && layout === "punches" ? `${LAYOUTS[1].hint} Only a finished month can be imported.` : HINT[props.kind]}
              </span>
            </>
          }
          onClose={() => setOpen(false)}
          onImported={props.onImported}
        />
      )}
    </>
  );
}
