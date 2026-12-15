"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { FilterRow, NoMatches, TableTools, useTableView } from "@/components/table/TableView";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import { EmptyState, ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { AttCode, AttLegend, MonthPicker, MONTH_NAMES, WEEKDAY_SHORT, downloadHref, useMasterOptions } from "@/components/hr/HrKit";
import { IconDownload, IconRefresh } from "@/components/icons";
import Select from "@/components/ui/Select";

interface Register {
  year: number;
  month: number;
  days: { date: string; day: number; weekday: number; holiday: string | null }[];
  rows: {
    employeeId: string;
    employeeCode: string;
    name: string;
    department: string;
    codes: string[];
    summary: { present: number; absent: number; halfDays: number; paidLeave: number; unpaidLeave: number; holidays: number; weeklyOffs: number; unmarked: number; lateDays: number; lopDays: number; penaltyDays?: number; unpaidWeeklyOffs?: number; sandwichDays?: number };
    payableDays: number;
    /** OT-applicable employees only. */
    overtime: { as: "OVERTIME" | "LEAVE"; minutes: number; otDays: number; matrix: boolean } | null;
  }[];
}

/** "OT 12:30 h → 1.5 day(s) by the OT day matrix" for an OT column's tooltip. */
function otTitle(ot: Register["rows"][number]["overtime"]): string | undefined {
  if (!ot) return undefined;
  const h = `${Math.floor(ot.minutes / 60)}:${String(ot.minutes % 60).padStart(2, "0")}`;
  return `Overtime ${h} h → ${ot.otDays} day(s) ${ot.matrix ? "by the OT day matrix" : "(no OT day matrix: hours ÷ shift hours, to the half day)"}`;
}

export default function AttendanceRegisterPage() {
  const now = new Date();
  const [period, setPeriod] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [departmentId, setDepartmentId] = useState("");
  const departments = useMasterOptions("hr-departments", (r) => String(r.name));
  const [data, setData] = useState<Register | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setError(null);
    setData(null);
    try {
      const p = new URLSearchParams({ year: String(period.year), month: String(period.month) });
      if (departmentId) p.set("departmentId", departmentId);
      setData(await apiFetch<Register>(`/api/hr/attendance/register?${p.toString()}`));
    } catch (err) {
      setError(err);
    }
  }, [period, departmentId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  useShortcutScope({ onRefresh: load });

  const tv = useTableView<Register["rows"][number]>(
    "hr-attendance-register",
    [
      { key: "employee", label: "Employee", value: (r) => `${r.name} ${r.employeeCode} ${r.department ?? ""}` },
      ...(data?.days ?? []).map(() => ({ key: "days", label: "Days", noFilter: true })),
      { key: "present", label: "Present", type: "number", value: (r) => r.summary.present },
      { key: "absent", label: "Absent", type: "number", value: (r) => r.summary.absent },
      { key: "paidLeave", label: "Paid leave", type: "number", value: (r) => r.summary.paidLeave },
      { key: "lateDays", label: "Late", type: "number", value: (r) => r.summary.lateDays },
      { key: "lopDays", label: "Loss of pay", type: "number", value: (r) => r.summary.lopDays },
      { key: "payableDays", label: "Paid days", type: "number", value: (r) => r.payableDays },
      { key: "otPayDays", label: "OT days (pay)", type: "number", value: (r) => (r.overtime?.as === "OVERTIME" ? r.overtime.otDays : "") },
      { key: "otLeaveDays", label: "OT days (leave)", type: "number", value: (r) => (r.overtime?.as === "LEAVE" ? r.overtime.otDays : "") },
    ],
    data?.rows
  );

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;

  const params = { year: period.year, month: period.month, departmentId: departmentId || undefined };

  return (
    <>
      <PageHeader
        title="Attendance register"
        help="attendance-register"
        description={`Muster roll for ${MONTH_NAMES[period.month - 1]} ${period.year}. Loss-of-pay days here are what payroll deducts.`}
        actions={
          <>
            <Link href="/hr/attendance" className="button buttonSecondary">
              Mark attendance
            </Link>
            <a href={downloadHref("/api/hr/attendance/register", { ...params, columns: tv.columnsParam }, "xlsx")} className="button buttonSecondary">
              <IconDownload /> Excel
            </a>
          </>
        }
      />

      <div className="toolbar">
        <MonthPicker year={period.year} month={period.month} onChange={setPeriod} />
        <Select className="select" style={{ width: "auto" }} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {departments?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </Select>
        <div className="toolbarRight">
          <TableTools view={tv} />
          <button type="button" className="button buttonSecondary buttonIcon" onClick={load} aria-label="Refresh">
            <IconRefresh />
          </button>
        </div>
      </div>

      <AttLegend />

      {error !== null && <ErrorState message={error instanceof ApiError ? error.message : "Could not load the register."} onRetry={load} />}
      {!data && !error && <SkeletonBlock height="20rem" />}
      {data && data.rows.length === 0 && <EmptyState title="Nobody was on the rolls this month" />}
      {data && data.rows.length > 0 && (
        <div className="regWrap">
          <table className="regTable" {...tv.tableProps}>
            <thead>
              <tr>
                <th className="regName">Employee</th>
                {data.days.map((d) => (
                  <th key={d.date} className={d.weekday === 0 || d.holiday ? "regWeekend" : undefined} title={d.holiday ?? WEEKDAY_SHORT[d.weekday]}>
                    {d.day}
                    <div style={{ fontWeight: 400, fontSize: "0.625rem" }}>{WEEKDAY_SHORT[d.weekday].charAt(0)}</div>
                  </th>
                ))}
                <th className="regTotal" title="Days marked present (unmarked days are not counted here; they are still paid, see Paid)">P</th>
                <th className="regTotal" title="Absent">A</th>
                <th className="regTotal" title="Paid leave">L</th>
                <th className="regTotal" title="Late arrivals">Late</th>
                <th className="regTotal" title="Loss-of-pay days">LOP</th>
                <th className="regTotal" title="Days paid">Paid</th>
                <th className="regTotal" title="OT days paid with salary (employees whose OT is applicable as Overtime), from their OT day matrix">
                  OT
                  <div style={{ fontWeight: 400, fontSize: "0.625rem" }}>pay</div>
                </th>
                <th className="regTotal" title="OT days credited as leave (employees whose OT is applicable as Leave), from their OT day matrix">
                  OT
                  <div style={{ fontWeight: 400, fontSize: "0.625rem" }}>leave</div>
                </th>
              </tr>
              <FilterRow view={tv} />
            </thead>
            <tbody>
              <NoMatches view={tv} />
              {tv.rows.map((r) => (
                <tr key={r.employeeId}>
                  <td className="regName">
                    <Link href={`/hr/employees/${r.employeeId}`} className="cellLink">
                      {r.name}
                    </Link>
                    <div className="hrMuted">{r.employeeCode}</div>
                  </td>
                  {r.codes.map((c, i) => (
                    <td key={i}>
                      <AttCode code={c} />
                    </td>
                  ))}
                  <td className="regTotal">{r.summary.present}</td>
                  <td className="regTotal">{r.summary.absent}</td>
                  <td className="regTotal">{r.summary.paidLeave}</td>
                  <td className="regTotal">{r.summary.lateDays}</td>
                  <td
                    className="regTotal"
                    style={r.summary.lopDays ? { color: "var(--danger)" } : undefined}
                    title={
                      [
                        r.summary.penaltyDays ? `Includes ${r.summary.penaltyDays} day(s) for late coming / early leaving (Attendance Settings)` : "",
                        r.summary.unpaidWeeklyOffs ? `Includes ${r.summary.unpaidWeeklyOffs} weekly off(s) not paid: absent the whole month (Attendance Settings)` : "",
                        r.summary.sandwichDays ? `Includes ${r.summary.sandwichDays} weekly off / holiday day(s) between two absences (SW, sandwich rule in Attendance Settings)` : "",
                      ]
                        .filter(Boolean)
                        .join(". ") || undefined
                    }
                  >
                    {r.summary.lopDays}
                    {r.summary.penaltyDays ? <sup> +{r.summary.penaltyDays}</sup> : null}
                  </td>
                  <td className="regTotal">{r.payableDays}</td>
                  <td className="regTotal" title={otTitle(r.overtime)}>
                    {r.overtime?.as === "OVERTIME" && r.overtime.minutes > 0 ? r.overtime.otDays : ""}
                  </td>
                  <td className="regTotal" title={otTitle(r.overtime)}>
                    {r.overtime?.as === "LEAVE" && r.overtime.minutes > 0 ? r.overtime.otDays : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
