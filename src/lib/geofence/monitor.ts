import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { Branch } from "@/models/Branch";
import { Employee, HrDepartment } from "@/models/hr";
import { EmployeeLocation, Geofence, GeofenceAssignment, GeofenceEvent, GeofencePresence, LocationPing, GEOFENCE_EVENT_TYPES } from "@/models/geofence";
import { sweepAlerts } from "./alerts";
import {
  businessTimeZone,
  dayKeyIn,
  dayRange,
  dayRe,
  employeeScope,
  findGeofence,
  geofenceDto,
  geofenceScope,
  isOid,
  loadSettings,
  oid,
  timeIn,
  zonedDayStart,
  type AnyDoc,
} from "./common";

/* ------------------------------------------------------------------ */
/* Shared lookups                                                      */
/* ------------------------------------------------------------------ */

export async function employeeInfo(businessId: Types.ObjectId, ids: unknown[]) {
  const unique = [...new Set(ids.map(String))].filter((x) => Types.ObjectId.isValid(x));
  const emps = await Employee.find({ businessId, _id: { $in: unique.map((x) => new Types.ObjectId(x)) } }, { name: 1, employeeCode: 1, departmentId: 1, branchId: 1, reportingManagerId: 1 }).lean<AnyDoc[]>();
  const depts = await HrDepartment.find({ businessId, _id: { $in: emps.map((e) => e.departmentId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>();
  const dm = new Map(depts.map((d) => [String(d._id), d.name as string]));
  return new Map(emps.map((e) => [String(e._id), { id: String(e._id), code: e.employeeCode as string, name: e.name as string, department: e.departmentId ? dm.get(String(e.departmentId)) ?? "" : "", branchId: e.branchId ? String(e.branchId) : null }]));
}

async function branchNames(businessId: Types.ObjectId, ids: unknown[]) {
  const rows = await Branch.find({ businessId, _id: { $in: [...new Set(ids.filter(Boolean).map(String))].map((x) => new Types.ObjectId(x)) } }, { name: 1 }).lean<AnyDoc[]>();
  return new Map(rows.map((b) => [String(b._id), b.name as string]));
}

/** Phone health from the last check-in: LIVE (within two heartbeats), STALE, OFF (permission / GPS / tracking off), NEVER. */
export function trackingHealth(loc: AnyDoc | undefined, heartbeatMinutes: number, now = new Date()): "LIVE" | "STALE" | "OFF" | "NEVER" {
  if (!loc?.lastSyncAt) return "NEVER";
  const d = loc.device ?? {};
  if (d.trackingEnabled === false || d.servicesEnabled === false || d.permission === "DENIED" || d.permission === "DENIED_FOREVER") return "OFF";
  return now.getTime() - new Date(loc.lastSyncAt).getTime() <= Math.max(2 * heartbeatMinutes, 10) * 60_000 ? "LIVE" : "STALE";
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

export async function geofenceDashboard(ctx: AuthContext) {
  const businessId = ctx.businessId;
  void sweepAlerts(businessId).catch((err) => console.error("[GEOFENCE_SWEEP_FAILED]", err));
  const [tz, settings] = await Promise.all([businessTimeZone(businessId), loadSettings(businessId)]);
  const scope = await employeeScope(ctx);
  const fences = await Geofence.find(geofenceScope(ctx)).lean<AnyDoc[]>();
  const fenceIds = fences.map((g) => g._id);
  const activeIds = fences.filter((g) => g.status === "ACTIVE").map((g) => g._id);
  const workplaceIds = new Set(fences.filter((g) => g.status === "ACTIVE" && g.purpose !== "RESTRICTED").map((g) => String(g._id)));
  const empFilter = scope ? { employeeId: { $in: scope } } : {};

  const todayKey = dayKeyIn(new Date(), tz);
  const todayStart = zonedDayStart(todayKey, tz);
  const trendStart = new Date(todayStart.getTime() - 13 * 86_400_000);

  const [assignments, presences, todayCounts, recent, trendEvents] = await Promise.all([
    GeofenceAssignment.find({ businessId, geofenceId: { $in: fenceIds }, ...empFilter }, { geofenceId: 1, employeeId: 1 }).lean<AnyDoc[]>(),
    GeofencePresence.find({ businessId, geofenceId: { $in: activeIds }, ...empFilter }, { geofenceId: 1, employeeId: 1, state: 1 }).lean<AnyDoc[]>(),
    GeofenceEvent.aggregate([{ $match: { businessId, geofenceId: { $in: fenceIds }, occurredAt: { $gte: todayStart }, ...empFilter } }, { $group: { _id: "$eventType", n: { $sum: 1 } } }]),
    GeofenceEvent.find({ businessId, geofenceId: { $in: fenceIds }, ...empFilter }).sort({ occurredAt: -1 }).limit(12).lean<AnyDoc[]>(),
    GeofenceEvent.find({ businessId, geofenceId: { $in: fenceIds }, occurredAt: { $gte: trendStart }, ...empFilter }, { eventType: 1, occurredAt: 1 }).lean<AnyDoc[]>(),
  ]);

  const assignedEmployees = new Set(assignments.map((a) => String(a.employeeId)));
  const activeAssigned = new Set(assignments.filter((a) => activeIds.some((x) => String(x) === String(a.geofenceId))).map((a) => String(a.employeeId)));
  const insideAny = new Set(presences.filter((p) => p.state === "INSIDE").map((p) => String(p.employeeId)));
  const insideWorkplace = new Set(presences.filter((p) => p.state === "INSIDE" && workplaceIds.has(String(p.geofenceId))).map((p) => String(p.employeeId)));
  // Outside = assigned to an active workplace geofence, seen outside it, and inside none of theirs.
  const outside = new Set(presences.filter((p) => p.state === "OUTSIDE" && workplaceIds.has(String(p.geofenceId)) && !insideWorkplace.has(String(p.employeeId))).map((p) => String(p.employeeId)));
  const insideRestricted = new Set(presences.filter((p) => p.state === "INSIDE" && !workplaceIds.has(String(p.geofenceId))).map((p) => String(p.employeeId)));

  const locations = await EmployeeLocation.find({ businessId, employeeId: { $in: [...activeAssigned].map(oid) } }, { lastSyncAt: 1, device: 1, employeeId: 1 }).lean<AnyDoc[]>();
  const lm = new Map(locations.map((l) => [String(l.employeeId), l]));
  const health = { LIVE: 0, STALE: 0, OFF: 0, NEVER: 0 };
  for (const e of activeAssigned) health[trackingHealth(lm.get(e), settings.heartbeatMinutes)] += 1;

  const insideByFence = new Map<string, number>();
  const assignedByFence = new Map<string, number>();
  for (const p of presences) if (p.state === "INSIDE") insideByFence.set(String(p.geofenceId), (insideByFence.get(String(p.geofenceId)) ?? 0) + 1);
  for (const a of assignments) assignedByFence.set(String(a.geofenceId), (assignedByFence.get(String(a.geofenceId)) ?? 0) + 1);

  const trend = Array.from({ length: 14 }, (_, i) => {
    const day = dayKeyIn(new Date(trendStart.getTime() + i * 86_400_000 + 12 * 3600_000), tz);
    return { day, entries: 0, exits: 0 };
  });
  const tIndex = new Map(trend.map((t, i) => [t.day, i]));
  for (const e of trendEvents) {
    const i = tIndex.get(dayKeyIn(new Date(e.occurredAt), tz));
    if (i === undefined) continue;
    if (e.eventType === "ENTRY") trend[i].entries += 1;
    else trend[i].exits += 1;
  }

  const emps = await employeeInfo(businessId, recent.map((e) => e.employeeId));
  const fm = new Map(fences.map((g) => [String(g._id), g]));
  const counts = Object.fromEntries(todayCounts.map((c) => [c._id, c.n]));
  return {
    today: todayKey,
    timeZone: tz,
    totals: {
      geofences: fences.length,
      active: activeIds.length,
      inactive: fences.length - activeIds.length,
      circles: fences.filter((g) => g.type === "CIRCLE").length,
      polygons: fences.filter((g) => g.type === "POLYGON").length,
      restricted: fences.filter((g) => g.purpose === "RESTRICTED").length,
    },
    people: { assigned: assignedEmployees.size, tracked: activeAssigned.size, inside: insideAny.size, outside: outside.size, inRestricted: insideRestricted.size, unknown: Math.max(0, activeAssigned.size - insideAny.size - outside.size) },
    todayEvents: { entries: counts.ENTRY ?? 0, exits: counts.EXIT ?? 0 },
    health,
    trend,
    recent: recent.map((e) => ({
      id: String(e._id),
      eventType: e.eventType,
      occurredAt: e.occurredAt,
      time: timeIn(new Date(e.occurredAt), tz),
      day: dayKeyIn(new Date(e.occurredAt), tz),
      employeeId: String(e.employeeId),
      employeeName: emps.get(String(e.employeeId))?.name ?? "",
      employeeCode: emps.get(String(e.employeeId))?.code ?? "",
      geofenceId: String(e.geofenceId),
      geofenceName: fm.get(String(e.geofenceId))?.name ?? "(deleted)",
      purpose: fm.get(String(e.geofenceId))?.purpose ?? "WORKPLACE",
      delayed: Boolean(e.delayed),
      initial: Boolean(e.initial),
    })),
    fences: fences.map((g) => ({ ...geofenceDto(g), insideCount: insideByFence.get(String(g._id)) ?? 0, assignedCount: assignedByFence.get(String(g._id)) ?? 0 })),
  };
}

/* ------------------------------------------------------------------ */
/* Live monitoring                                                     */
/* ------------------------------------------------------------------ */

export const monitorSchema = z.object({
  geofenceId: z.string().optional(),
  branchId: z.string().optional(),
  state: z.enum(["INSIDE", "OUTSIDE", "UNKNOWN"]).optional(),
  health: z.enum(["LIVE", "STALE", "OFF", "NEVER"]).optional(),
  query: z.string().trim().max(100).optional(),
});

/** Every tracked employee's last known position and where the server has them, for the live map. */
export async function liveMonitor(ctx: AuthContext, params: z.infer<typeof monitorSchema>) {
  const businessId = ctx.businessId;
  void sweepAlerts(businessId).catch((err) => console.error("[GEOFENCE_SWEEP_FAILED]", err));
  const [tz, settings] = await Promise.all([businessTimeZone(businessId), loadSettings(businessId)]);
  const scope = await employeeScope(ctx);
  const fenceFilter: Record<string, unknown> = { ...geofenceScope(ctx), status: "ACTIVE" };
  if (params.geofenceId && isOid(params.geofenceId)) fenceFilter._id = oid(params.geofenceId);
  if (params.branchId && isOid(params.branchId)) fenceFilter.branchId = oid(params.branchId);
  const fences = await Geofence.find(fenceFilter).lean<AnyDoc[]>();
  const fm = new Map(fences.map((g) => [String(g._id), g]));
  const assignments = await GeofenceAssignment.find({ businessId, geofenceId: { $in: fences.map((g) => g._id) }, ...(scope ? { employeeId: { $in: scope } } : {}) }, { geofenceId: 1, employeeId: 1 }).lean<AnyDoc[]>();
  const empIds = [...new Set(assignments.map((a) => String(a.employeeId)))].map(oid);
  const [emps, locations, presences] = await Promise.all([
    employeeInfo(businessId, empIds),
    EmployeeLocation.find({ businessId, employeeId: { $in: empIds } }).lean<AnyDoc[]>(),
    GeofencePresence.find({ businessId, employeeId: { $in: empIds }, geofenceId: { $in: fences.map((g) => g._id) } }).lean<AnyDoc[]>(),
  ]);
  const lm = new Map(locations.map((l) => [String(l.employeeId), l]));
  const byEmp = new Map<string, AnyDoc[]>();
  for (const p of presences) byEmp.set(String(p.employeeId), [...(byEmp.get(String(p.employeeId)) ?? []), p]);
  const assignedTo = new Map<string, string[]>();
  for (const a of assignments) assignedTo.set(String(a.employeeId), [...(assignedTo.get(String(a.employeeId)) ?? []), String(a.geofenceId)]);
  const now = new Date();
  const q = params.query?.toLowerCase();

  const people = empIds
    .map((id) => {
      const key = String(id);
      const e = emps.get(key);
      if (!e) return null;
      const loc = lm.get(key);
      const ps = byEmp.get(key) ?? [];
      const insideOf = ps.filter((p) => p.state === "INSIDE").map((p) => fm.get(String(p.geofenceId))).filter(Boolean);
      const state = insideOf.length ? "INSIDE" : ps.some((p) => p.state === "OUTSIDE") ? "OUTSIDE" : "UNKNOWN";
      const nearest = ps.filter((p) => p.lastDistance != null).sort((a, b) => a.lastDistance - b.lastDistance)[0];
      return {
        employeeId: key,
        employeeCode: e.code,
        name: e.name,
        department: e.department,
        latitude: loc?.latitude ?? null,
        longitude: loc?.longitude ?? null,
        accuracy: loc?.accuracy ?? null,
        speed: loc?.speed ?? null,
        recordedAt: loc?.recordedAt ?? null,
        lastSyncAt: loc?.lastSyncAt ?? null,
        device: loc?.device ? { platform: loc.device.platform, appVersion: loc.device.appVersion, permission: loc.device.permission, servicesEnabled: loc.device.servicesEnabled !== false, trackingEnabled: loc.device.trackingEnabled !== false, battery: loc.device.battery ?? null } : null,
        health: trackingHealth(loc, settings.heartbeatMinutes, now),
        state,
        insideOf: insideOf.map((g: AnyDoc) => ({ id: String(g._id), name: g.name, purpose: g.purpose })),
        nearest: nearest ? { geofenceId: String(nearest.geofenceId), name: fm.get(String(nearest.geofenceId))?.name ?? "", distance: Math.round(nearest.lastDistance) } : null,
        assigned: (assignedTo.get(key) ?? []).map((g) => fm.get(g)?.name ?? "").filter(Boolean),
      };
    })
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .filter((p) => (!params.state || p.state === params.state) && (!params.health || p.health === params.health) && (!q || p.name.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q) || p.department.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    serverTime: now,
    timeZone: tz,
    heartbeatMinutes: settings.heartbeatMinutes,
    fences: fences.map((g) => geofenceDto(g)),
    people,
  };
}

/** One employee's trail for a day (only while history is kept) and that day's events. */
export async function employeeTrail(ctx: AuthContext, employeeId: string, day: string | undefined) {
  if (!isOid(employeeId)) throw AppError.notFound("Employee not found");
  const scope = await employeeScope(ctx);
  if (scope && !scope.some((s) => String(s) === employeeId)) throw AppError.forbidden("This employee is outside your branches.");
  const businessId = ctx.businessId;
  const [tz, settings] = await Promise.all([businessTimeZone(businessId), loadSettings(businessId)]);
  const key = day && dayRe.test(day) ? day : dayKeyIn(new Date(), tz);
  const { from, to } = dayRange(key, key, tz, 1);
  const emps = await employeeInfo(businessId, [employeeId]);
  const emp = emps.get(employeeId);
  if (!emp) throw AppError.notFound("Employee not found");
  const [pings, events] = await Promise.all([
    LocationPing.find({ businessId, employeeId: oid(employeeId), recordedAt: { $gte: from, $lt: to } }, { latitude: 1, longitude: 1, accuracy: 1, speed: 1, recordedAt: 1 }).sort({ recordedAt: 1 }).limit(5000).lean<AnyDoc[]>(),
    GeofenceEvent.find({ businessId, employeeId: oid(employeeId), occurredAt: { $gte: from, $lt: to } }).sort({ occurredAt: 1 }).lean<AnyDoc[]>(),
  ]);
  const fences = await Geofence.find({ businessId, _id: { $in: events.map((e) => e.geofenceId) } }, { name: 1 }).lean<AnyDoc[]>();
  const fm = new Map(fences.map((g) => [String(g._id), g.name as string]));
  return {
    day: key,
    employee: emp,
    historyKept: settings.historyRetentionDays > 0,
    retentionDays: settings.historyRetentionDays,
    points: pings.map((p) => ({ lat: p.latitude, lng: p.longitude, accuracy: p.accuracy, speed: p.speed, at: p.recordedAt, time: timeIn(new Date(p.recordedAt), tz) })),
    events: events.map((e) => ({ id: String(e._id), eventType: e.eventType, geofenceName: fm.get(String(e.geofenceId)) ?? "(deleted)", lat: e.latitude, lng: e.longitude, at: e.occurredAt, time: timeIn(new Date(e.occurredAt), tz) })),
  };
}

/* ------------------------------------------------------------------ */
/* Events log                                                          */
/* ------------------------------------------------------------------ */

export const eventsSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  employeeId: z.string().optional(),
  geofenceId: z.string().optional(),
  branchId: z.string().optional(),
  eventType: z.enum(GEOFENCE_EVENT_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
});

/** Filter for the events the user may read in a period. */
export async function eventFilter(ctx: AuthContext, params: Pick<z.infer<typeof eventsSchema>, "from" | "to" | "employeeId" | "geofenceId" | "branchId" | "eventType">, tz: string, defaultDays = 7) {
  const range = dayRange(params.from, params.to, tz, defaultDays);
  const filter: Record<string, unknown> = { businessId: ctx.businessId, occurredAt: { $gte: range.from, $lt: range.to } };
  const scope = await employeeScope(ctx);
  if (scope) filter.employeeId = { $in: scope };
  if (params.employeeId && isOid(params.employeeId)) {
    if (scope && !scope.some((s) => String(s) === params.employeeId)) throw AppError.forbidden("This employee is outside your branches.");
    filter.employeeId = oid(params.employeeId);
  }
  // Only geofences the user may see (deleted ones keep their history).
  const visible = await Geofence.distinct("_id", { ...geofenceScope(ctx), deletedAt: { $exists: true } });
  filter.geofenceId = { $in: visible };
  if (params.geofenceId && isOid(params.geofenceId)) {
    if (!visible.some((v: Types.ObjectId) => String(v) === params.geofenceId)) throw AppError.notFound("Geofence not found");
    filter.geofenceId = oid(params.geofenceId);
  }
  if (params.branchId && isOid(params.branchId)) filter.branchId = oid(params.branchId);
  if (params.eventType) filter.eventType = params.eventType;
  return { filter, range };
}

export async function listEvents(ctx: AuthContext, params: z.infer<typeof eventsSchema>) {
  const tz = await businessTimeZone(ctx.businessId);
  const { filter, range } = await eventFilter(ctx, params, tz);
  const [rows, total] = await Promise.all([
    GeofenceEvent.find(filter).sort({ occurredAt: -1, _id: -1 }).skip((params.page - 1) * params.pageSize).limit(params.pageSize).lean<AnyDoc[]>(),
    GeofenceEvent.countDocuments(filter),
  ]);
  return { total, from: range.fromDay, to: range.toDay, items: await eventRows(ctx.businessId, rows, tz) };
}

export async function eventRows(businessId: Types.ObjectId, rows: AnyDoc[], tz: string) {
  const [emps, fences, branches] = await Promise.all([
    employeeInfo(businessId, rows.map((e) => e.employeeId)),
    Geofence.find({ businessId, _id: { $in: [...new Set(rows.map((e) => String(e.geofenceId)))].map(oid) } }, { name: 1, code: 1, purpose: 1, type: 1 }).lean<AnyDoc[]>(),
    branchNames(businessId, rows.map((e) => e.branchId)),
  ]);
  const fm = new Map(fences.map((g) => [String(g._id), g]));
  return rows.map((e) => {
    const emp = emps.get(String(e.employeeId));
    const g = fm.get(String(e.geofenceId));
    const at = new Date(e.occurredAt);
    return {
      id: String(e._id),
      eventType: e.eventType as "ENTRY" | "EXIT",
      occurredAt: e.occurredAt,
      day: dayKeyIn(at, tz),
      time: timeIn(at, tz),
      serverTimestamp: e.serverTimestamp,
      receivedTime: `${dayKeyIn(new Date(e.serverTimestamp), tz)} ${timeIn(new Date(e.serverTimestamp), tz)}`,
      employeeId: String(e.employeeId),
      employeeCode: emp?.code ?? "",
      employeeName: emp?.name ?? "",
      department: emp?.department ?? "",
      geofenceId: String(e.geofenceId),
      geofenceCode: g?.code ?? "",
      geofenceName: g?.name ?? "(deleted)",
      purpose: g?.purpose ?? "WORKPLACE",
      branchName: e.branchId ? branches.get(String(e.branchId)) ?? "" : "",
      latitude: e.latitude,
      longitude: e.longitude,
      accuracy: e.accuracy == null ? null : Math.round(e.accuracy),
      distance: e.distance,
      delayed: Boolean(e.delayed),
      initial: Boolean(e.initial),
      withinSchedule: e.withinSchedule !== false,
      clockSkewMinutes: Math.round((e.clockSkewMs ?? 0) / 60_000),
    };
  });
}

/** A geofence's detail page: who is inside now and its recent entries and exits. */
export async function geofenceActivity(ctx: AuthContext, id: string) {
  const g = await findGeofence(ctx, id);
  const tz = await businessTimeZone(ctx.businessId);
  const scope = await employeeScope(ctx);
  const empFilter = scope ? { employeeId: { $in: scope } } : {};
  const [inside, events] = await Promise.all([
    GeofencePresence.find({ businessId: ctx.businessId, geofenceId: g._id, state: "INSIDE", ...empFilter }).sort({ since: 1 }).lean<AnyDoc[]>(),
    GeofenceEvent.find({ businessId: ctx.businessId, geofenceId: g._id, ...empFilter }).sort({ occurredAt: -1 }).limit(100).lean<AnyDoc[]>(),
  ]);
  const emps = await employeeInfo(ctx.businessId, inside.map((p) => p.employeeId));
  return {
    inside: inside.map((p) => ({ employeeId: String(p.employeeId), name: emps.get(String(p.employeeId))?.name ?? "", code: emps.get(String(p.employeeId))?.code ?? "", since: p.since, sinceText: p.since ? `${dayKeyIn(new Date(p.since), tz)} ${timeIn(new Date(p.since), tz)}` : "" })),
    events: await eventRows(ctx.businessId, events, tz),
  };
}
