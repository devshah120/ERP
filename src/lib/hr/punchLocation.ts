import type { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { Attendance } from "@/models/hr";
import { Geofence } from "@/models/geofence";
import { isInside, validCoordinate } from "@/lib/geofence/geo";
import { isOid, oid, shapeOf } from "@/lib/geofence/common";
import { reverseGeocode } from "@/lib/geofence/service";
import type { AnyDoc } from "./common";

/*
 * Where an employee was at check-in and check-out. The app sends the phone's
 * position with the punch; the readable address is looked up only when HR
 * opens the day, then kept on the record.
 */

export const punchLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).nullable().optional(),
  mocked: z.boolean().optional(),
});
export type PunchLocation = z.infer<typeof punchLocationSchema>;

export interface PunchPlace {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  /** The work site (geofence) the point is inside, "" when none. */
  site: string;
  /** "" until HR first views it. */
  address: string;
}

/** The place as stored on the day, or null when the punch came without one (the web's punch button). */
export async function punchPlace(businessId: Types.ObjectId, input?: PunchLocation): Promise<PunchPlace | null> {
  if (!input) return null;
  if (input.mocked) throw AppError.badRequest("A fake (mock) location was detected. Turn it off and try again.", "MOCK_LOCATION");
  const point = { lat: input.latitude, lng: input.longitude };
  if (!validCoordinate(point) || (point.lat === 0 && point.lng === 0)) throw AppError.badRequest("Your phone did not give a usable location. Try again.", "BAD_LOCATION");
  const fences = await Geofence.find({ businessId, status: "ACTIVE", deletedAt: null }).lean<AnyDoc[]>();
  const site = fences.find((f) => isInside(shapeOf(f), point));
  return { latitude: point.lat, longitude: point.lng, accuracy: input.accuracy ?? null, site: (site?.name as string) ?? "", address: "" };
}

/** A day's stored place as the HR sheets read it; none when the day no longer has that time. */
export function placeDto(time: unknown, p: AnyDoc): PunchPlace | null {
  if (!time || p?.latitude == null) return null;
  return { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy ?? null, site: p.site ?? "", address: p.address ?? "" };
}

/** The readable address of one punch, looked up once and saved. */
export async function punchAddress(ctx: AuthContext, attendanceId: string, which: "in" | "out") {
  const field = which === "in" ? "checkInLocation" : "checkOutLocation";
  if (!isOid(attendanceId)) throw AppError.notFound("Attendance not found");
  const filter = { _id: oid(attendanceId), businessId: ctx.businessId };
  const rec = await Attendance.findOne(filter).lean<AnyDoc>();
  const p = rec?.[field];
  if (p?.latitude == null) throw AppError.notFound("No location was recorded for this punch.");
  if (p.address) return { address: p.address as string };
  const address = await reverseGeocode(p.latitude, p.longitude);
  // timestamps: false, so a lookup doesn't look like an edit of the day.
  if (address) await Attendance.updateOne(filter, { $set: { [`${field}.address`]: address } }, { timestamps: false });
  return { address };
}
