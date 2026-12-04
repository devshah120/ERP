"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { Card, MONTH_NAMES, WEEKDAY_SHORT, fmtDate } from "@/components/hr/HrKit";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import Select from "@/components/ui/Select";
import { IconChevronLeft, IconChevronRight } from "@/components/icons";
import { leaveWords, type LeaveCalendarMonth, type LeaveDay } from "@/lib/hr/leaveCalendarView";

/** A leave type's code as a badge: solid when approved, dashed while it waits for approval. */
export function LeaveBadge({ leave }: { leave: LeaveDay }) {
  return (
    <span className="leaveCode" data-pending={leave.pending || undefined} title={`${leaveWords(leave)} (${leave.leaveNumber})`}>
      {leave.code}
      {leave.half ? "½" : ""}
    </span>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The HR dashboard's leave calendar: a month with how many people are away on
 * each day, for one department or all, and the names for the day picked (or
 * for the whole month when no day is). `reloadKey` fetches it again.
 */
export default function LeaveCalendarCard({ today, reloadKey }: { today: string; reloadKey: number }) {
  const { hasPermission } = useAuth();
  const [period, setPeriod] = useState({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
  const [department, setDepartment] = useState("");
  const [picked, setPicked] = useState<string | null>(today);
  const [data, setData] = useState<LeaveCalendarMonth | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    apiFetch<LeaveCalendarMonth>(`/api/hr/dashboard/leave-calendar?year=${period.year}&month=${period.month}`)
      .then((r) => {
        if (cancelled) return;
        setData(r);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [period, reloadKey, retry]);

  function go(step: number) {
    const d = new Date(Date.UTC(period.year, period.month - 1 + step, 1));
    setPeriod({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
    setPicked(today.startsWith(d.toISOString().slice(0, 7)) ? today : null);
  }

  // Until the month just asked for arrives, nothing of the previous one is shown.
  const loaded = data && data.year === period.year && data.month === period.month ? data : null;
  // A department chosen in one month may have nobody on the rolls in another; it stays selectable.
  const departments = [...new Set([...(data?.departments ?? []), ...(department ? [department] : [])])];
  const people = (loaded?.people ?? []).filter((p) => !department || p.department === department);
  const listed = people.filter((p) => !picked || p.leave[picked]);
  const groups = [...new Set(listed.map((p) => p.department))].sort((a, b) => a.localeCompare(b));
  const reportHref = `/hr/reports/leave-calendar?${new URLSearchParams({ year: String(period.year), month: String(period.month), ...(department ? { department } : {}) }).toString()}`;

  return (
    <Card title="Leave calendar" action={hasPermission("hr-report-leave-calendar.view") ? <Link href={reportHref}>Full report</Link> : undefined}>
      <div className="leaveCalBar">
        <button type="button" className="button buttonGhost buttonIcon" onClick={() => go(-1)} aria-label="Previous month">
          <IconChevronLeft />
        </button>
        <strong aria-live="polite">
          {MONTH_NAMES[period.month - 1]} {period.year}
        </strong>
        <button type="button" className="button buttonGhost buttonIcon" onClick={() => go(1)} aria-label="Next month">
          <IconChevronRight />
        </button>
        <div className="leaveCalDepartment">
          <Select className="select" value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department">
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {error !== null ? (
        <ErrorState message={error instanceof ApiError ? error.message : "Could not load the leave calendar."} onRetry={() => setRetry((n) => n + 1)} />
      ) : !loaded ? (
        <SkeletonBlock height="16rem" />
      ) : (
        <>
          <div className="calGrid leaveCalGrid">
            {WEEKDAY_SHORT.map((d) => (
              <div key={d} className="calHead">
                {d}
              </div>
            ))}
            {Array.from({ length: new Date(`${loaded.days[0].date}T00:00:00Z`).getUTCDay() }, (_, i) => (
              <div key={`pad-${i}`} />
            ))}
            {loaded.days.map((d) => {
              const away = people.flatMap((p) => p.leave[d.date] ?? []);
              const pending = away.filter((l) => l.pending).length;
              const approved = away.length - pending;
              const words = [approved > 0 && `${approved} on leave`, pending > 0 && `${pending} waiting for approval`, d.holiday, !d.holiday && d.weeklyOff && "Weekly off"].filter(Boolean).join(", ");
              return (
                <button
                  key={d.date}
                  type="button"
                  className="leaveCalDay"
                  data-today={d.date === today}
                  data-off={Boolean(d.holiday) || d.weeklyOff}
                  aria-pressed={picked === d.date}
                  aria-label={`${fmtDate(d.date)}: ${words || "nobody on leave"}`}
                  title={words || undefined}
                  onClick={() => setPicked(picked === d.date ? null : d.date)}
                >
                  <span className="calDayNum">{Number(d.date.slice(8))}</span>
                  <span className="leaveCalCounts">
                    {approved > 0 && <span className="leaveCode">{approved}</span>}
                    {pending > 0 && (
                      <span className="leaveCode" data-pending>
                        {pending}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hrLegend">
            <span>
              <i className="leaveCode">1</i> On leave
            </span>
            <span>
              <i className="leaveCode" data-pending>
                1
              </i>{" "}
              Waiting for approval
            </span>
          </div>

          <div className="leaveCalList">
            <div className="leaveCalListHead">
              <strong>{picked ? fmtDate(picked) : "Whole month"}</strong>
              <span className="hrMuted">{listed.length === 0 ? "Nobody on leave" : plural(listed.length, "person", "people")}</span>
            </div>
            {groups.map((g) => (
              <div key={g}>
                {!department && <div className="leaveCalDept">{g}</div>}
                <ul className="hrList">
                  {listed
                    .filter((p) => p.department === g)
                    .map((p) => (
                      <li key={p.employeeId}>
                        <Link href={`/hr/employees/${p.employeeId}`} className="textLink">
                          {p.name}
                        </Link>
                        {picked ? (
                          <span className="leaveCalWhat">
                            <span className="hrMuted">{leaveWords(p.leave[picked])}</span>
                            <LeaveBadge leave={p.leave[picked]} />
                          </span>
                        ) : (
                          <span className="hrMuted">{plural(Object.values(p.leave).reduce((t, l) => t + (l.half ? 0.5 : 1), 0), "day")}</span>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
