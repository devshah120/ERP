import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { Business } from "@/models/Business";
import { Employee, WORKING_STATUSES } from "@/models/hr";
import { Geofence, GeofenceSettings } from "@/models/geofence";
import type { Shape } from "./geo";
import type { DetectorRules } from "./detector";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDoc = any;

export const oid = (v: unknown) => new Types.ObjectId(String(v));
export const isOid = (v: unknown) => typeof v === "string" && Types.ObjectId.isValid(v);

/** People who can be tracked: on the rolls, not deleted. */
export const WORKING_EMPLOYEE = { deletedAt: null, status: "ACTIVE", employmentStatus: { $in: [...WORKING_STATUSES] } };

export interface TrackingSettings {
  maxAccuracyMeters: number;
  exitBufferMeters: number;
  confirmReadings: number;
  heartbeatMinutes: number;
  distanceFilterMeters: number;
  historyRetentionDays: number;
  trackingLostAfterMinutes: number;
  maxOfflineHours: number;
}

export const DEFAULT_SETTINGS: TrackingSettings = {
  maxAccuracyMeters: 100,
  exitBufferMeters: 25,
  confirmReadings: 2,
  heartbeatMinutes: 5,
  distanceFilterMeters: 20,
  historyRetentionDays: 30,
  trackingLostAfterMinutes: 30,
  maxOfflineHours: 72,
};

export const settingsSchema = z.object({
  maxAccuracyMeters: z.coerce.number().int().min(10).max(500),
  exitBufferMeters: z.coerce.number().int().min(0).max(500),
  confirmReadings: z.coerce.number().int().min(1).max(5),
  heartbeatMinutes: z.coerce.number().int().min(1).max(60),
  distanceFilterMeters: z.coerce.number().int().min(5).max(500),
  historyRetentionDays: z.coerce.number().int().min(0).max(365),
  trackingLostAfterMinutes: z.coerce.number().int().min(0).max(24 * 60),
  maxOfflineHours: z.coerce.number().int().min(1).max(14 * 24),
});

export async function loadSettings(businessId: Types.ObjectId): Promise<TrackingSettings> {
  const row = await GeofenceSettings.findOne({ businessId }).lean<AnyDoc>();
  const out = { ...DEFAULT_SETTINGS };
  if (row) for (const k of Object.keys(out) as (keyof TrackingSettings)[]) if (typeof row[k] === "number") out[k] = row[k];
  return out;
}

export function rulesFrom(s: TrackingSettings): DetectorRules {
  return { maxAccuracy: s.maxAccuracyMeters, exitBuffer: s.exitBufferMeters, confirmReadings: s.confirmReadings };
}

export async function businessTimeZone(businessId: Types.ObjectId): Promise<string> {
  const b = await Business.findById(businessId, { timeZone: 1 }).lean<AnyDoc>();
  return b?.timeZone || "Asia/Kolkata";
}

/** Branch-restricted users (not the owner) only see their branches' people and geofences. */
export function branchRestricted(ctx: AuthContext): boolean {
  return !ctx.permissions.includes("*") && ctx.branchIds.length > 0;
}

/** Mongo filter for the geofences the user may see. */
export function geofenceScope(ctx: AuthContext): Record<string, unknown> {
  const f: Record<string, unknown> = { businessId: ctx.businessId, deletedAt: null };
  if (branchRestricted(ctx)) f.branchId = { $in: [...ctx.branchIds, null] };
  return f;
}

/** Employee ids the user may see, or null for everyone. */
export async function employeeScope(ctx: AuthContext): Promise<Types.ObjectId[] | null> {
  if (!branchRestricted(ctx)) return null;
  return Employee.distinct("_id", { businessId: ctx.businessId, branchId: { $in: ctx.branchIds } });
}

export async function findGeofence(ctx: AuthContext, id: string): Promise<AnyDoc> {
  if (!isOid(id)) throw AppError.notFound("Geofence not found");
  const g = await Geofence.findOne({ ...geofenceScope(ctx), _id: oid(id) }).lean<AnyDoc>();
  if (!g) throw AppError.notFound("Geofence not found");
  return g;
}

export function shapeOf(g: AnyDoc): Shape {
  return g.type === "CIRCLE"
    ? { type: "CIRCLE", latitude: g.latitude, longitude: g.longitude, radius: g.radius }
    : { type: "POLYGON", polygon: (g.polygon ?? []).map((p: AnyDoc) => ({ lat: p.lat, lng: p.lng })) };
}

/** A geofence as the screens and the app read it. */
export function geofenceDto(g: AnyDoc) {
  return {
    id: String(g._id),
    code: g.code,
    name: g.name,
    description: g.description ?? "",
    type: g.type,
    purpose: g.purpose ?? "WORKPLACE",
    latitude: g.latitude,
    longitude: g.longitude,
    radius: g.radius ?? 0,
    polygon: (g.polygon ?? []).map((p: AnyDoc) => ({ lat: p.lat, lng: p.lng })),
    address: g.address ?? "",
    branchId: g.branchId ? String(g.branchId) : null,
    status: g.status,
    entryEnabled: g.entryEnabled !== false,
    exitEnabled: g.exitEnabled !== false,
    schedule: g.schedule ? { days: g.schedule.days ?? [], start: g.schedule.start, end: g.schedule.end } : null,
    notify: {
      onEntry: Boolean(g.notify?.onEntry),
      onExit: g.notify?.onExit !== false,
      employee: g.notify?.employee !== false,
      manager: Boolean(g.notify?.manager),
      userIds: (g.notify?.userIds ?? []).map(String),
      outsideAfterMinutes: g.notify?.outsideAfterMinutes ?? 0,
    },
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  };
}

/** Start of a YYYY-MM-DD day in a time zone, as a Date (UTC instant). */
export function zonedDayStart(day: string, timeZone: string): Date {
  const guess = new Date(`${day}T00:00:00Z`);
  // Offset of the zone at that moment, by reading the guess back as local time.
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(guess);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess.getTime() - (asLocal - guess.getTime()));
}

export const dayRe = /^\d{4}-\d{2}-\d{2}$/;

/** A [from, to) range from YYYY-MM-DD strings in the workspace's zone; defaults to the last `defaultDays` days up to today. */
export function dayRange(from: string | undefined, to: string | undefined, timeZone: string, defaultDays = 7): { from: Date; to: Date; fromDay: string; toDay: string } {
  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const toDay = to && dayRe.test(to) ? to : todayKey;
  let fromDay = from && dayRe.test(from) ? from : "";
  if (!fromDay) {
    const d = new Date(`${toDay}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (defaultDays - 1));
    fromDay = d.toISOString().slice(0, 10);
  }
  if (fromDay > toDay) throw AppError.badRequest("The From date is after the To date.");
  const end = new Date(`${toDay}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  const span = (end.getTime() - new Date(`${fromDay}T00:00:00Z`).getTime()) / 86_400_000;
  if (span > 366) throw AppError.badRequest("Choose a period of at most one year.");
  return { from: zonedDayStart(fromDay, timeZone), to: zonedDayStart(end.toISOString().slice(0, 10), timeZone), fromDay, toDay };
}

export function dayKeyIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function timeIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
