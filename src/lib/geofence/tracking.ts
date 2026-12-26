import mongoose, { Types } from "mongoose";
import { z } from "zod";
import type { AuthContext } from "@/lib/auth/context";
import { selfEmployee } from "@/lib/hr/common";
import { EmployeeLocation, Geofence, GeofenceAssignment, GeofenceEvent, GeofencePresence, LocationPing } from "@/models/geofence";
import { haversine, signedDistance, validCoordinate } from "./geo";
import { emptyMemory, run, type PresenceMemory, type Reading } from "./detector";
import { withinSchedule } from "./schedule";
import { checkOutsideFor, notifyDeviceProblem, notifyEvents, type NewEvent } from "./alerts";
import { businessTimeZone, geofenceDto, loadSettings, rulesFrom, shapeOf, type AnyDoc, type TrackingSettings } from "./common";

/*
 * The phone's side of geofencing. The app sends what the GPS read (with its
 * own reading ids and its own clock); it never sends "entered" or "left".
 * The server checks every reading, puts them in time order, and runs the
 * detector against the state it keeps per employee and geofence, so a
 * tampered app, a replayed batch or a wrong phone clock can't make events.
 */

export const PERMISSION_STATES = ["ALWAYS", "WHILE_IN_USE", "DENIED", "DENIED_FOREVER", "UNKNOWN"] as const;

const sampleSchema = z.object({
  id: z.string().trim().min(8).max(64),
  lat: z.number(),
  lng: z.number(),
  accuracy: z.number().min(0).max(100_000).nullable().optional(),
  speed: z.number().min(-1).max(1000).nullable().optional(),
  heading: z.number().min(-1).max(360).nullable().optional(),
  recordedAt: z.coerce.date(),
  /** Android reports readings from a mock-location app. */
  mocked: z.boolean().optional(),
});

export const syncSchema = z.object({
  deviceId: z.string().trim().max(100).default(""),
  platform: z.string().trim().max(20).default(""),
  appVersion: z.string().trim().max(30).default(""),
  /** The phone's clock when it sent the batch: the difference to the server's clock corrects every reading time. */
  sentAt: z.coerce.date(),
  permission: z.enum(PERMISSION_STATES).default("UNKNOWN"),
  servicesEnabled: z.boolean().default(true),
  trackingEnabled: z.boolean().default(true),
  battery: z.number().min(0).max(100).nullable().optional(),
  samples: z.array(sampleSchema).max(500).default([]),
});
export type SyncInput = z.infer<typeof syncSchema>;

/** Device clock differences under this are network delay, not a wrong clock. */
const SKEW_TOLERANCE_MS = 60_000;
/** Faster than this between two readings is a jump no person makes (spoofing or a GPS glitch). */
const MAX_SPEED_MS = 250;
const FUTURE_TOLERANCE_MS = 2 * 60_000;

export type RejectReason = "INVALID_COORDINATE" | "FUTURE_TIME" | "TOO_OLD" | "MOCK_LOCATION" | "IMPOSSIBLE_JUMP" | "DUPLICATE_IN_BATCH";

interface CleanSample {
  id: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  deviceAt: Date;
  at: Date;
}

/** Checks a batch: corrects times for the phone's clock, refuses impossible readings, sorts by time. Pure. */
export function cleanBatch(input: Pick<SyncInput, "sentAt" | "samples">, now: Date, settings: Pick<TrackingSettings, "maxOfflineHours">, previous: { lat: number; lng: number; at: Date } | null) {
  const rawSkew = input.sentAt.getTime() - now.getTime();
  const skew = Math.abs(rawSkew) < SKEW_TOLERANCE_MS ? 0 : rawSkew;
  const rejected: { id: string; reason: RejectReason }[] = [];
  const seen = new Set<string>();
  const candidates: CleanSample[] = [];
  for (const s of input.samples) {
    if (seen.has(s.id)) {
      rejected.push({ id: s.id, reason: "DUPLICATE_IN_BATCH" });
      continue;
    }
    seen.add(s.id);
    if (!validCoordinate({ lat: s.lat, lng: s.lng })) {
      rejected.push({ id: s.id, reason: "INVALID_COORDINATE" });
      continue;
    }
    if (s.mocked) {
      rejected.push({ id: s.id, reason: "MOCK_LOCATION" });
      continue;
    }
    const at = new Date(s.recordedAt.getTime() - skew);
    if (at.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
      rejected.push({ id: s.id, reason: "FUTURE_TIME" });
      continue;
    }
    if (at.getTime() < now.getTime() - settings.maxOfflineHours * 3600_000) {
      rejected.push({ id: s.id, reason: "TOO_OLD" });
      continue;
    }
    candidates.push({ id: s.id, lat: s.lat, lng: s.lng, accuracy: s.accuracy ?? null, speed: s.speed ?? null, heading: s.heading ?? null, deviceAt: s.recordedAt, at });
  }
  candidates.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
  const accepted: CleanSample[] = [];
  let last = previous;
  for (const c of candidates) {
    if (last && c.at.getTime() > last.at.getTime()) {
      const seconds = (c.at.getTime() - last.at.getTime()) / 1000;
      // Allow for both readings' accuracy before calling it a jump.
      const metres = Math.max(0, haversine(last, c) - (c.accuracy ?? 0) - 50);
      if (seconds > 0 && metres / seconds > MAX_SPEED_MS) {
        rejected.push({ id: c.id, reason: "IMPOSSIBLE_JUMP" });
        continue;
      }
    }
    accepted.push(c);
    if (!last || c.at.getTime() >= last.at.getTime()) last = { lat: c.lat, lng: c.lng, at: c.at };
  }
  return { accepted, rejected, skewMs: skew };
}

function memoryOf(p: AnyDoc | undefined): PresenceMemory {
  if (!p) return emptyMemory();
  return {
    state: p.state ?? "UNKNOWN",
    pendingState: p.pendingState ?? null,
    pendingCount: p.pendingCount ?? 0,
    pendingSince: p.pendingSince ?? null,
    pendingPoint: p.pendingPoint?.lat != null ? { lat: p.pendingPoint.lat, lng: p.pendingPoint.lng, accuracy: p.pendingPoint.accuracy ?? null } : null,
    lastSampleAt: p.lastSampleAt ?? null,
    lastDistance: p.lastDistance ?? null,
    since: p.since ?? null,
  };
}

/** The active geofences an employee is assigned to. */
export async function fencesFor(businessId: Types.ObjectId, employeeId: Types.ObjectId): Promise<AnyDoc[]> {
  const ids = await GeofenceAssignment.distinct("geofenceId", { businessId, employeeId });
  if (!ids.length) return [];
  return Geofence.find({ businessId, _id: { $in: ids }, status: "ACTIVE", deletedAt: null }).lean<AnyDoc[]>();
}

const deviceProblem = (d: { permission: string; servicesEnabled: boolean; trackingEnabled: boolean }): string | null => {
  if (!d.trackingEnabled) return "Tracking was switched off on their phone (signed out or stopped).";
  if (!d.servicesEnabled) return "Location services (GPS) are turned off on their phone.";
  if (d.permission === "DENIED" || d.permission === "DENIED_FOREVER") return "The Staffloom app no longer has location permission.";
  return null;
};

/** One batch from the employee's phone. */
export async function syncLocations(ctx: AuthContext, input: SyncInput) {
  const emp = await selfEmployee(ctx);
  const businessId = ctx.businessId;
  const now = new Date();
  const [settings, tz, fences, current] = await Promise.all([
    loadSettings(businessId),
    businessTimeZone(businessId),
    fencesFor(businessId, emp._id),
    EmployeeLocation.findOne({ businessId, employeeId: emp._id }).lean<AnyDoc>(),
  ]);
  const previous = current?.recordedAt && current.latitude != null ? { lat: current.latitude, lng: current.longitude, at: new Date(current.recordedAt) } : null;
  const { accepted, rejected, skewMs } = cleanBatch(input, now, settings, previous);

  // The trail: once per reading id, kept for the retention period.
  let duplicates = 0;
  if (accepted.length && settings.historyRetentionDays > 0) {
    const known = new Set(
      (await LocationPing.find({ businessId, employeeId: emp._id, clientId: { $in: accepted.map((a) => a.id) } }, { clientId: 1 }).lean<AnyDoc[]>()).map((p) => p.clientId as string)
    );
    duplicates = known.size;
    const fresh = accepted.filter((a) => !known.has(a.id));
    if (fresh.length) {
      try {
        await LocationPing.insertMany(
          fresh.map((a) => ({
            businessId,
            employeeId: emp._id,
            clientId: a.id,
            latitude: a.lat,
            longitude: a.lng,
            accuracy: a.accuracy,
            speed: a.speed,
            heading: a.heading,
            recordedAt: a.at,
            expiresAt: new Date(a.at.getTime() + settings.historyRetentionDays * 86_400_000),
          })),
          { ordered: false }
        );
      } catch (err) {
        // A batch sent twice at once: the copies are refused by the unique index; anything else is real.
        if ((err as { code?: number }).code !== 11000 && !String((err as Error).message).includes("E11000")) throw err;
      }
    }
  }

  // Entry / exit, against the stored state, in one transaction so two batches can't both move it.
  const created: AnyDoc[] = [];
  const presenceOut: { geofenceId: string; state: string; distance: number | null; since: Date | null }[] = [];
  const rules = rulesFrom(settings);
  if (fences.length && accepted.length) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        created.length = 0;
        presenceOut.length = 0;
        const stored = await GeofencePresence.find({ businessId, employeeId: emp._id, geofenceId: { $in: fences.map((g) => g._id) } }).session(session).lean<AnyDoc[]>();
        const byFence = new Map(stored.map((p) => [String(p.geofenceId), p]));
        const events: AnyDoc[] = [];
        const writes: AnyDoc[] = [];
        for (const g of fences) {
          const shape = shapeOf(g);
          const readings: Reading[] = accepted.map((a) => ({ id: a.id, lat: a.lat, lng: a.lng, accuracy: a.accuracy, at: a.at, distance: signedDistance(shape, a) }));
          const { memory, transitions } = run(memoryOf(byFence.get(String(g._id))), readings, rules);
          for (const t of transitions) {
            if (t.type === "ENTRY" && g.entryEnabled === false) continue;
            if (t.type === "EXIT" && g.exitEnabled === false) continue;
            events.push({
              businessId,
              geofenceId: g._id,
              employeeId: emp._id,
              userId: ctx.userId,
              branchId: g.branchId ?? emp.branchId ?? null,
              eventType: t.type,
              latitude: t.lat,
              longitude: t.lng,
              accuracy: t.accuracy,
              distance: Math.round(t.distance * 10) / 10,
              occurredAt: t.at,
              deviceTimestamp: new Date(t.at.getTime() + skewMs),
              serverTimestamp: now,
              clockSkewMs: skewMs,
              delayed: now.getTime() - t.at.getTime() > 5 * 60_000,
              withinSchedule: withinSchedule(g.schedule, t.at, tz),
              initial: t.initial,
              idempotencyKey: `${String(emp._id)}:${String(g._id)}:${t.type}:${t.readingId}`,
              deviceId: input.deviceId,
            });
          }
          writes.push({
            updateOne: {
              filter: { businessId, employeeId: emp._id, geofenceId: g._id },
              update: {
                $set: {
                  state: memory.state,
                  pendingState: memory.pendingState,
                  pendingCount: memory.pendingCount,
                  pendingSince: memory.pendingSince,
                  pendingPoint: memory.pendingPoint,
                  lastSampleAt: memory.lastSampleAt,
                  lastDistance: memory.lastDistance == null ? null : Math.round(memory.lastDistance * 10) / 10,
                  since: memory.since,
                },
              },
              upsert: true,
            },
          });
          presenceOut.push({ geofenceId: String(g._id), state: memory.state, distance: memory.lastDistance, since: memory.since });
        }
        if (writes.length) await GeofencePresence.bulkWrite(writes, { session });
        if (events.length) {
          // Checked first: a duplicate-key insert would abort the transaction.
          const existing = new Set(
            (await GeofenceEvent.find({ businessId, idempotencyKey: { $in: events.map((e) => e.idempotencyKey) } }, { idempotencyKey: 1 }).session(session).lean<AnyDoc[]>()).map((e) => e.idempotencyKey)
          );
          const fresh = events.filter((e) => !existing.has(e.idempotencyKey));
          if (fresh.length) created.push(...(await GeofenceEvent.insertMany(fresh, { session })).map((d: AnyDoc) => d.toObject()));
        }
      });
    } finally {
      await session.endSession();
    }
  } else if (fences.length) {
    const stored = await GeofencePresence.find({ businessId, employeeId: emp._id, geofenceId: { $in: fences.map((g) => g._id) } }).lean<AnyDoc[]>();
    const byFence = new Map(stored.map((p) => [String(p.geofenceId), p]));
    for (const g of fences) {
      const p = byFence.get(String(g._id));
      presenceOut.push({ geofenceId: String(g._id), state: p?.state ?? "UNKNOWN", distance: p?.lastDistance ?? null, since: p?.since ?? null });
    }
  }

  // Live position and phone status.
  const latest = accepted.length ? accepted[accepted.length - 1] : null;
  const newer = latest && (!current?.recordedAt || latest.at.getTime() > new Date(current.recordedAt).getTime());
  const device = { platform: input.platform, appVersion: input.appVersion, deviceId: input.deviceId, permission: input.permission, servicesEnabled: input.servicesEnabled, trackingEnabled: input.trackingEnabled, battery: input.battery ?? null };
  const problem = deviceProblem(device);
  const wasProblem = current?.device ? deviceProblem({ permission: current.device.permission ?? "", servicesEnabled: current.device.servicesEnabled !== false, trackingEnabled: current.device.trackingEnabled !== false }) : null;
  const set: Record<string, unknown> = { lastSyncAt: now, device };
  if (newer && latest) Object.assign(set, { latitude: latest.lat, longitude: latest.lng, accuracy: latest.accuracy, speed: latest.speed, heading: latest.heading, recordedAt: latest.at });
  // Quiet or broken stretch over: the next one may alert again.
  if (!problem) set.silentAlertedAt = null;
  else if (!wasProblem || !current?.silentAlertedAt) set.silentAlertedAt = now;
  await EmployeeLocation.updateOne({ businessId, employeeId: emp._id }, { $set: set, $setOnInsert: { businessId, employeeId: emp._id } }, { upsert: true });

  const fenceMap = new Map(fences.map((g) => [String(g._id), g]));
  const newEvents: NewEvent[] = created.map((e) => ({ geofenceId: e.geofenceId, eventType: e.eventType, occurredAt: e.occurredAt, withinSchedule: e.withinSchedule, initial: e.initial }));
  await notifyEvents(businessId, emp, newEvents, fenceMap);
  if (problem && (!wasProblem || !current?.silentAlertedAt) && fences.length) await notifyDeviceProblem(businessId, emp, problem);
  if (fences.length) await checkOutsideFor(businessId, emp, fenceMap);

  return {
    serverTime: now,
    accepted: accepted.length,
    duplicates,
    rejected,
    clockSkewMs: skewMs,
    events: created.map((e) => ({ id: String(e._id), geofenceId: String(e.geofenceId), geofenceName: fenceMap.get(String(e.geofenceId))?.name ?? "", eventType: e.eventType, occurredAt: e.occurredAt, initial: e.initial, notifyEmployee: fenceMap.get(String(e.geofenceId))?.notify?.employee !== false })),
    presence: presenceOut,
    config: trackingConfig(settings, fences.length > 0),
  };
}

function trackingConfig(s: TrackingSettings, tracked: boolean) {
  return {
    tracked,
    heartbeatMinutes: s.heartbeatMinutes,
    distanceFilterMeters: s.distanceFilterMeters,
    maxAccuracyMeters: s.maxAccuracyMeters,
    exitBufferMeters: s.exitBufferMeters,
    confirmReadings: s.confirmReadings,
  };
}

/** What the app needs to start: the employee's geofences, where the server thinks they are, the tracking rules and the latest events. */
export async function selfGeofenceOverview(ctx: AuthContext) {
  const emp = await selfEmployee(ctx);
  const businessId = ctx.businessId;
  const [settings, fences, current] = await Promise.all([loadSettings(businessId), fencesFor(businessId, emp._id), EmployeeLocation.findOne({ businessId, employeeId: emp._id }).lean<AnyDoc>()]);
  const [presence, events] = await Promise.all([
    GeofencePresence.find({ businessId, employeeId: emp._id, geofenceId: { $in: fences.map((g) => g._id) } }).lean<AnyDoc[]>(),
    GeofenceEvent.find({ businessId, employeeId: emp._id }).sort({ occurredAt: -1 }).limit(20).lean<AnyDoc[]>(),
  ]);
  const pm = new Map(presence.map((p) => [String(p.geofenceId), p]));
  const names = await geofenceNames(businessId, events.map((e) => e.geofenceId));
  return {
    serverTime: new Date(),
    employee: { id: String(emp._id), code: emp.employeeCode, name: emp.name },
    config: trackingConfig(settings, fences.length > 0),
    geofences: fences.map((g) => {
      const d = geofenceDto(g);
      const p = pm.get(String(g._id));
      return {
        id: d.id,
        code: d.code,
        name: d.name,
        description: d.description,
        type: d.type,
        purpose: d.purpose,
        latitude: d.latitude,
        longitude: d.longitude,
        radius: d.radius,
        polygon: d.polygon,
        address: d.address,
        schedule: d.schedule,
        entryEnabled: d.entryEnabled,
        exitEnabled: d.exitEnabled,
        notifyEmployee: d.notify.employee,
        state: p?.state ?? "UNKNOWN",
        since: p?.since ?? null,
        distance: p?.lastDistance ?? null,
      };
    }),
    lastSyncAt: current?.lastSyncAt ?? null,
    lastLocation: current?.latitude != null ? { lat: current.latitude, lng: current.longitude, accuracy: current.accuracy, recordedAt: current.recordedAt } : null,
    recentEvents: events.map((e) => eventRow(e, names)),
  };
}

export async function geofenceNames(businessId: Types.ObjectId, ids: unknown[]): Promise<Map<string, AnyDoc>> {
  const rows = await Geofence.find({ businessId, _id: { $in: [...new Set(ids.map(String))].map((x) => new Types.ObjectId(x)) } }, { name: 1, code: 1, type: 1, purpose: 1, deletedAt: 1 }).lean<AnyDoc[]>();
  return new Map(rows.map((r) => [String(r._id), r]));
}

function eventRow(e: AnyDoc, names: Map<string, AnyDoc>) {
  const g = names.get(String(e.geofenceId));
  return {
    id: String(e._id),
    geofenceId: String(e.geofenceId),
    geofenceName: g?.name ?? "(deleted geofence)",
    eventType: e.eventType,
    occurredAt: e.occurredAt,
    latitude: e.latitude,
    longitude: e.longitude,
    accuracy: e.accuracy,
    delayed: Boolean(e.delayed),
    initial: Boolean(e.initial),
  };
}

export const selfEventsSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30) });

export async function selfGeofenceEvents(ctx: AuthContext, params: z.infer<typeof selfEventsSchema>) {
  const emp = await selfEmployee(ctx);
  const filter = { businessId: ctx.businessId, employeeId: emp._id };
  const [rows, total] = await Promise.all([
    GeofenceEvent.find(filter).sort({ occurredAt: -1 }).skip((params.page - 1) * params.pageSize).limit(params.pageSize).lean<AnyDoc[]>(),
    GeofenceEvent.countDocuments(filter),
  ]);
  const names = await geofenceNames(ctx.businessId, rows.map((e) => e.geofenceId));
  return { total, page: params.page, pageSize: params.pageSize, items: rows.map((e) => eventRow(e, names)) };
}
