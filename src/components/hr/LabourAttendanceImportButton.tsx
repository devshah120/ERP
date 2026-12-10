"use client";

import { useState } from "react";
import { useAuth } from "@/app/(app)/AuthProvider";
import ImportDialog from "@/components/table/ImportDialog";
import { MonthPicker, fmtDate } from "@/components/hr/HrKit";
import { IconUpload } from "@/components/icons";

const HINT: Record<"daily" | "monthly", string> = {
  daily: "Only this date. One row per worker: Contractor, Status, In, Out and Note (Worked and Overtime are calculated).",
  monthly: "One row per worker per day of the month, up to today: Contractor, Status, In, Out and Note. Only marked days are paid.",
};

/**
 * "Import" for a labour attendance screen, the same dialog as the Employee attendance import: download an
 * Excel or CSV template, fill it, upload, check, import.
 *  - Labour attendance (daily): the file is for the date the screen shows.
 *  - Monthly labour attendance: the file is for the month chosen in the dialog, every worker at once.
 * The screen's contractor filter narrows the template to its workers. Shown only to people who may mark
 * attendance on that screen.
 */
export default function LabourAttendanceImportButton(
  props: ({ kind: "daily"; date: string } | { kind: "monthly"; year: number; month: number }) & { contractorId?: string; onImported: () => void }
) {
  const { hasPermission } = useAuth();
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState(props.kind === "monthly" ? { year: props.year, month: props.month } : { year: 0, month: 0 });
  if (!hasPermission(props.kind === "daily" ? "hr-contract-attendance.edit" : "hr-contract-attendance-monthly.edit")) return null;

  const extra: Record<string, string> =
    props.kind === "daily" ? { kind: "daily", date: props.date } : { kind: "monthly", year: String(period.year), month: String(period.month) };
  if (props.contractorId) extra.contractorId = props.contractorId;
  return (
    <>
      <button
        type="button"
        className="button buttonSecondary"
        title={HINT[props.kind]}
        onClick={() => {
          if (props.kind === "monthly") setPeriod({ year: props.year, month: props.month });
          setOpen(true);
        }}
      >
        <IconUpload /> Import
      </button>
      {open && (
        <ImportDialog
          resource={`hr-labour-attendance-${props.kind}`}
          title={props.kind === "daily" ? `labour attendance for ${fmtDate(props.date)}` : "monthly labour attendance"}
          apiBase="/api/hr/contract-labour/attendance/import"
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
                </>
              )}
              <span style={{ fontSize: "0.75rem", color: "var(--text-muted, #667085)" }}>{HINT[props.kind]}</span>
            </>
          }
          onClose={() => setOpen(false)}
          onImported={props.onImported}
        />
      )}
    </>
  );
}
