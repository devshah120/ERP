import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { Branch } from "@/models/Branch";
import { Business } from "@/models/Business";
import { Geofence, GeofenceEvent, GeofencePresence, GEOFENCE_EVENT_TYPES } from "@/models/geofence";
import type { ExportColumn, ExportPayload } from "@/lib/export/exporter";
import type { PdfReport } from "@/lib/hr/customReports/pdf";
import type { FieldType } from "@/lib/hr/customReports/types";
import { employeeInfo, eventFilter } from "./monitor";
import { businessTimeZone, dayKeyIn, employeeScope, geofenceScope, timeIn, type AnyDoc } from "./common";

/*
 * Geofence reports, all from the stored events. Time inside comes only from
 * an ENTRY followed by an EXIT of the same person and geofence; an entry
 * with no exit (still inside, or the exit never reached the server) and an
 * exit with no entry are counted as "unpaired" and add no time: nothing is
 * guessed.
 */

export const REPORT_KINDS = ["employee", "employee-day", "geofence", "branch", "daily", "weekly", "monthly"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_LABELS: Record<ReportKind, string> = {
  employee: "Employee-wise activity",
  "employee-day": "First entry & last exit by day",
  geofence: "Geofence-wise activity",
  branch: "Branch-wise activity",
  daily: "Daily activity",
  weekly: "Weekly activity",
  monthly: "Monthly activity",
};

export const reportSchema = z.object({
  kind: z.enum(REPORT_KINDS).default("employee"),
  from: z.string().optional(),
  to: z.string().optional(),
  employeeId: z.string().optional(),
  geofenceId: z.string().optional(),
  branchId: z.string().optional(),
  eventType: z.enum(GEOFENCE_EVENT_TYPES).optional(),
  format: z.enum(["json", "xlsx", "csv", "pdf"]).default("json"),
});
export type ReportParams = z.infer<typeof reportSchema>;

const MAX_EVENTS = 200_000;

interface Visit {
  employeeId: string;
  geofenceId: string;
  branchId: string | null;
  entry: Date;
  exit: Date;
  minutes: number;
}

interface Ev {
  employeeId: string;
  geofenceId: string;
  branchId: string | null;
  type: "ENTRY" | "EXIT";
  at: Date;
}

/** Pairs entries with the next exit per person and geofence. Pure. */
export function pairVisits(events: Ev[]): { visits: Visit[]; unpaired: Ev[] } {
  const sorted = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  const open = new Map<string, Ev>();
  const visits: Visit[] = [];
  const unpaired: Ev[] = [];
  for (const e of sorted) {
    const key = `${e.employeeId}:${e.geofenceId}`;
    const o = open.get(key);
    if (e.type === "ENTRY") {
      if (o) unpaired.push(o); // two entries in a row: the exit between them is missing
      open.set(key, e);
    } else if (o) {
      visits.push({ employeeId: e.employeeId, geofenceId: e.geofenceId, branchId: o.branchId, entry: o.at, exit: e.at, minutes: Math.max(0, Math.round((e.at.getTime() - o.at.getTime()) / 60_000)) });
      open.delete(key);
    } else {
      unpaired.push(e);
    }
  }
  unpaired.push(...open.values());
  return { visits, unpaired };
}

export function minutesText(m: number): string {
  if (!m) return "0m";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h}h ${String(mm).padStart(2, "0")}m` : `${mm}m`;
}

/** Monday of the ISO week that holds a YYYY-MM-DD day. */
function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

interface Bucket {
  key: string;
  entries: number;
  exits: number;
  employees: Set<string>;
  geofences: Set<string>;
  visits: number;
  minutes: number;
  unpaired: number;
  firstEntry: Date | null;
  lastExit: Date | null;
}

const bucket = (key: string): Bucket => ({ key, entries: 0, exits: 0, employees: new Set(), geofences: new Set(), visits: 0, minutes: 0, unpaired: 0, firstEntry: null, lastExit: null });

export async function geofenceReport(ctx: AuthContext, params: ReportParams) {
  const businessId = ctx.businessId;
  const tz = await businessTimeZone(businessId);
  const { filter, range } = await eventFilter(ctx, params, tz, 30);
  // Pairing needs both kinds even when the table is filtered to one.
  const pairFilter = { ...filter };
  delete pairFilter.eventType;
  const total = await GeofenceEvent.countDocuments(pairFilter);
  if (total > MAX_EVENTS) throw AppError.badRequest(`This period has ${total.toLocaleString("en-IN")} events, more than one report can read. Choose a shorter period or a single geofence.`, "REPORT_TOO_LARGE");
  const rows = await GeofenceEvent.find(pairFilter, { employeeId: 1, geofenceId: 1, branchId: 1, eventType: 1, occurredAt: 1 }).lean<AnyDoc[]>();
  const evs: Ev[] = rows.map((r) => ({ employeeId: String(r.employeeId), geofenceId: String(r.geofenceId), branchId: r.branchId ? String(r.branchId) : null, type: r.eventType, at: new Date(r.occurredAt) }));
  const counted = params.eventType ? evs.filter((e) => e.type === params.eventType) : evs;
  const { visits, unpaired } = pairVisits(evs);

  const [emps, fences, branches] = await Promise.all([
    employeeInfo(businessId, evs.map((e) => e.employeeId)),
    Geofence.find({ businessId, _id: { $in: [...new Set(evs.map((e) => e.geofenceId))].map((x) => new Types.ObjectId(x)) } }, { name: 1, code: 1, type: 1, purpose: 1, branchId: 1, deletedAt: 1 }).lean<AnyDoc[]>(),
    Branch.find({ businessId }, { name: 1 }).lean<AnyDoc[]>(),
  ]);
  const fm = new Map(fences.map((g) => [String(g._id), g]));
  const bm = new Map(branches.map((b) => [String(b._id), b.name as string]));

  const keyOf = (e: { employeeId: string; geofenceId: string; branchId: string | null; at: Date }): string => {
    const day = dayKeyIn(e.at, tz);
    switch (params.kind) {
      case "employee":
        return e.employeeId;
      case "employee-day":
        return `${day}|${e.employeeId}`;
      case "geofence":
        return e.geofenceId;
      case "branch":
        return e.branchId ?? "";
      case "daily":
        return day;
      case "weekly":
        return weekOf(day);
      case "monthly":
        return day.slice(0, 7);
    }
  };

  const buckets = new Map<string, Bucket>();
  const get = (k: string) => buckets.get(k) ?? (buckets.set(k, bucket(k)), buckets.get(k)!);
  for (const e of counted) {
    const b = get(keyOf(e));
    if (e.type === "ENTRY") {
      b.entries += 1;
      if (!b.firstEntry || e.at < b.firstEntry) b.firstEntry = e.at;
    } else {
      b.exits += 1;
      if (!b.lastExit || e.at > b.lastExit) b.lastExit = e.at;
    }
    b.employees.add(e.employeeId);
    b.geofences.add(e.geofenceId);
  }
  for (const v of visits) {
    // A visit belongs to the period it started in.
    const b = get(keyOf({ ...v, at: v.entry }));
    b.visits += 1;
    b.minutes += v.minutes;
  }
  for (const u of unpaired) get(keyOf(u)).unpaired += 1;

  const scope = await employeeScope(ctx);
  const presence = await GeofencePresence.aggregate([
    { $match: { businessId, geofenceId: { $in: await Geofence.distinct("_id", { ...geofenceScope(ctx), status: "ACTIVE" }) }, ...(scope ? { employeeId: { $in: scope } } : {}) } },
    { $group: { _id: "$state", employees: { $addToSet: "$employeeId" } } },
  ]);
  const insideSet = new Set<string>((presence.find((p) => p._id === "INSIDE")?.employees ?? []).map(String));
  const outsideSet = new Set<string>((presence.find((p) => p._id === "OUTSIDE")?.employees ?? []).map(String));
  for (const id of insideSet) outsideSet.delete(id);
  const insideByFence = new Map<string, number>(
    (await GeofencePresence.aggregate([{ $match: { businessId, state: "INSIDE", ...(scope ? { employeeId: { $in: scope } } : {}) } }, { $group: { _id: "$geofenceId", n: { $sum: 1 } } }])).map((x) => [String(x._id), x.n])
  );

  const fmtTime = (d: Date | null) => (d ? timeIn(d, tz) : "");
  const fmtDay = (d: Date | null) => (d ? dayKeyIn(d, tz) : "");
  const common = (b: Bucket) => ({
    entries: b.entries,
    exits: b.exits,
    visits: b.visits,
    minutes: b.minutes,
    timeInside: minutesText(b.minutes),
    avgMinutes: b.visits ? Math.round(b.minutes / b.visits) : 0,
    avgVisit: b.visits ? minutesText(Math.round(b.minutes / b.visits)) : "",
    unpaired: b.unpaired,
  });

  let columns: { key: string; label: string; type: FieldType }[];
  let out: Record<string, unknown>[];
  const sorted = [...buckets.values()];
  const tail: { key: string; label: string; type: FieldType }[] = [
    { key: "entries", label: "Entries", type: "number" },
    { key: "exits", label: "Exits", type: "number" },
    { key: "visits", label: "Complete visits", type: "number" },
    { key: "timeInside", label: "Time inside", type: "text" },
    { key: "avgVisit", label: "Average visit", type: "text" },
    { key: "unpaired", label: "Unpaired events", type: "number" },
  ];

  switch (params.kind) {
    case "employee":
    case "employee-day": {
      const perDay = params.kind === "employee-day";
      out = sorted
        .map((b) => {
          const [day, empId] = perDay ? b.key.split("|") : ["", b.key];
          const e = emps.get(empId);
          return {
            day,
            employeeId: empId,
            employeeCode: e?.code ?? "",
            employeeName: e?.name ?? "(removed)",
            department: e?.department ?? "",
            geofences: [...b.geofences].map((g) => fm.get(g)?.name ?? "").filter(Boolean).join(", "),
            firstEntryDay: fmtDay(b.firstEntry),
            firstEntry: fmtTime(b.firstEntry),
            lastExitDay: fmtDay(b.lastExit),
            lastExit: fmtTime(b.lastExit),
            currentlyInside: insideSet.has(empId) ? "Inside" : outsideSet.has(empId) ? "Outside" : "Unknown",
            ...common(b),
          };
        })
        .sort((a, b) => String(b.day).localeCompare(String(a.day)) || String(a.employeeName).localeCompare(String(b.employeeName)));
      columns = [
        ...(perDay ? [{ key: "day", label: "Date", type: "date" as FieldType }] : []),
        { key: "employeeCode", label: "Code", type: "text" },
        { key: "employeeName", label: "Employee", type: "text" },
        { key: "department", label: "Department", type: "text" },
        { key: "geofences", label: "Geofences", type: "text" },
        ...(perDay
          ? [
              { key: "firstEntry", label: "First entry", type: "text" as FieldType },
              { key: "lastExit", label: "Last exit", type: "text" as FieldType },
            ]
          : [
              { key: "firstEntryDay", label: "First entry on", type: "date" as FieldType },
              { key: "firstEntry", label: "at", type: "text" as FieldType },
              { key: "lastExitDay", label: "Last exit on", type: "date" as FieldType },
              { key: "lastExit", label: "at", type: "text" as FieldType },
            ]),
        ...tail,
        ...(perDay ? [] : [{ key: "currentlyInside", label: "Now", type: "text" as FieldType }]),
      ];
      break;
    }
    case "geofence": {
      out = sorted
        .map((b) => {
          const g = fm.get(b.key);
          return {
            geofenceId: b.key,
            geofenceCode: g?.code ?? "",
            geofenceName: g ? `${g.name}${g.deletedAt ? " (deleted)" : ""}` : "(deleted)",
            type: g?.type === "POLYGON" ? "Polygon" : "Circle",
            purpose: g?.purpose === "RESTRICTED" ? "Restricted" : "Workplace",
            branchName: g?.branchId ? bm.get(String(g.branchId)) ?? "" : "",
            employees: b.employees.size,
            insideNow: insideByFence.get(b.key) ?? 0,
            ...common(b),
          };
        })
        .sort((a, b) => String(a.geofenceName).localeCompare(String(b.geofenceName)));
      columns = [
        { key: "geofenceCode", label: "Code", type: "text" },
        { key: "geofenceName", label: "Geofence", type: "text" },
        { key: "type", label: "Type", type: "text" },
        { key: "purpose", label: "Purpose", type: "text" },
        { key: "branchName", label: "Branch", type: "text" },
        { key: "employees", label: "Employees", type: "number" },
        ...tail,
        { key: "insideNow", label: "Inside now", type: "number" },
      ];
      break;
    }
    case "branch": {
      out = sorted.map((b) => ({ branchName: b.key ? bm.get(b.key) ?? "(removed)" : "No branch", employees: b.employees.size, geofences: b.geofences.size, ...common(b) })).sort((a, b) => String(a.branchName).localeCompare(String(b.branchName)));
      columns = [{ key: "branchName", label: "Branch", type: "text" }, { key: "geofences", label: "Geofences", type: "number" }, { key: "employees", label: "Employees", type: "number" }, ...tail];
      break;
    }
    default: {
      const label = params.kind === "monthly" ? "Month" : params.kind === "weekly" ? "Week of" : "Date";
      out = sorted.map((b) => ({ period: b.key, employees: b.employees.size, geofences: b.geofences.size, ...common(b) })).sort((a, b) => String(a.period).localeCompare(String(b.period)));
      columns = [{ key: "period", label, type: params.kind === "monthly" ? "month" : "date" }, { key: "employees", label: "Employees", type: "number" }, { key: "geofences", label: "Geofences", type: "number" }, ...tail];
    }
  }

  const totalMinutes = visits.reduce((s, v) => s + v.minutes, 0);
  const summary = {
    entries: counted.filter((e) => e.type === "ENTRY").length,
    exits: counted.filter((e) => e.type === "EXIT").length,
    employees: new Set(counted.map((e) => e.employeeId)).size,
    visits: visits.length,
    totalMinutes,
    avgVisitMinutes: visits.length ? Math.round(totalMinutes / visits.length) : 0,
    unpaired: unpaired.length,
    insideNow: insideSet.size,
    outsideNow: outsideSet.size,
  };
  return { kind: params.kind, title: REPORT_LABELS[params.kind], from: range.fromDay, to: range.toDay, timeZone: tz, columns, rows: out, summary };
}

function filterNote(r: Awaited<ReturnType<typeof geofenceReport>>, params: ReportParams): string {
  const parts = [`${r.from} to ${r.to}`];
  if (params.eventType) parts.push(params.eventType === "ENTRY" ? "Entries only" : "Exits only");
  if (params.geofenceId || params.employeeId || params.branchId) parts.push("filtered");
  return parts.join(" · ");
}

function summaryLines(r: Awaited<ReturnType<typeof geofenceReport>>) {
  const s = r.summary;
  return [
    { label: "Entries", value: String(s.entries) },
    { label: "Exits", value: String(s.exits) },
    { label: "Employees", value: String(s.employees) },
    { label: "Complete visits", value: String(s.visits) },
    { label: "Time inside", value: minutesText(s.totalMinutes) },
    { label: "Average visit", value: minutesText(s.avgVisitMinutes) },
    { label: "Unpaired events", value: String(s.unpaired) },
    { label: "Inside now", value: String(s.insideNow) },
  ];
}

export function reportExport(r: Awaited<ReturnType<typeof geofenceReport>>, params: ReportParams): ExportPayload {
  const columns: ExportColumn[] = r.columns.map((c) => ({ key: c.key, label: c.label, type: c.type === "month" ? undefined : c.type }));
  return { title: `Geofencing - ${r.title}`, columns, rows: r.rows, summary: summaryLines(r), filterNote: filterNote(r, params) };
}

export async function reportPdf(ctx: AuthContext, r: Awaited<ReturnType<typeof geofenceReport>>, params: ReportParams): Promise<PdfReport> {
  const b = await Business.findById(ctx.businessId, { name: 1 }).lean<AnyDoc>();
  return {
    business: b?.name ?? "",
    title: `Geofencing - ${r.title}`,
    periodLabel: `${r.from.split("-").reverse().join("-")} to ${r.to.split("-").reverse().join("-")}`,
    grainNote: "Time inside counts only entries followed by an exit; unpaired events add no time.",
    filterNote: filterNote(r, params),
    columns: r.columns,
    rows: r.rows,
    totals: {},
    summary: summaryLines(r).map((l) => ({ ...l, type: "text" as FieldType })),
  };
}
