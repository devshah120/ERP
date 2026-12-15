import { Types } from "mongoose";
import { Notification } from "@/models/approval";
import { Employee } from "@/models/hr";
import { EmployeeLocation, Geofence, GeofenceAssignment, GeofencePresence } from "@/models/geofence";
import { withinSchedule } from "./schedule";
import { businessTimeZone, loadSettings, timeIn, WORKING_EMPLOYEE, type AnyDoc } from "./common";

/*
 * Geofence alerts go through the in-app notices (the bell on the web, the
 * Notifications screen in the app). Each alert is tied to something that
 * happens once (one event, one stretch outside, one silence), so the same
 * alert is never sent twice:
 * - entry / exit: one notice per event (events are unique per reading);
 * - remained outside: once per stretch, `GeofencePresence.outsideAlertedAt`;
 * - tracking unavailable: once per silence, `EmployeeLocation.silentAlertedAt`.
 * A notice that can't be written never fails the sync that caused it.
 */

export const ADMIN_HREF = (geofenceId: unknown) => `/hr/geofencing/fences/${String(geofenceId)}`;
/** The app opens its Geofencing screen for this link. */
export const SELF_HREF = "/hr/me/geofence";

interface Notice {
  userIds: unknown[];
  title: string;
  body: string;
  href: string;
}

async function send(businessId: Types.ObjectId, notices: Notice[]) {
  const docs = notices.flatMap((n) =>
    [...new Set(n.userIds.filter(Boolean).map(String))].map((u) => ({ businessId, userId: new Types.ObjectId(u), kind: "GEOFENCE_ALERT", title: n.title, body: n.body, href: n.href }))
  );
  if (!docs.length) return;
  try {
    await Notification.insertMany(docs, { ordered: false });
  } catch (err) {
    console.error("[GEOFENCE_NOTIFY_FAILED]", err);
  }
}

/** The reporting manager's login, if they have one. */
async function managerUserId(businessId: Types.ObjectId, emp: AnyDoc): Promise<Types.ObjectId | null> {
  if (!emp?.reportingManagerId) return null;
  const m = await Employee.findOne({ _id: emp.reportingManagerId, businessId }, { userId: 1 }).lean<AnyDoc>();
  return m?.userId ?? null;
}

export interface NewEvent {
  geofenceId: Types.ObjectId;
  eventType: "ENTRY" | "EXIT";
  occurredAt: Date;
  withinSchedule: boolean;
  initial: boolean;
}

/** Notices for the events one sync confirmed. */
export async function notifyEvents(businessId: Types.ObjectId, emp: AnyDoc, events: NewEvent[], fences: Map<string, AnyDoc>) {
  if (!events.length) return;
  const tz = await businessTimeZone(businessId);
  const manager = await managerUserId(businessId, emp);
  const notices: Notice[] = [];
  for (const e of events) {
    const g = fences.get(String(e.geofenceId));
    if (!g) continue;
    const restricted = g.purpose === "RESTRICTED";
    // Restricted areas alert on every entry, any time; the rest only for real crossings within working hours.
    const wanted = restricted && e.eventType === "ENTRY" ? true : !e.initial && e.withinSchedule && (e.eventType === "ENTRY" ? Boolean(g.notify?.onEntry) : g.notify?.onExit !== false);
    if (!wanted) continue;
    const at = timeIn(e.occurredAt, tz);
    const verb = e.eventType === "ENTRY" ? (restricted ? "entered the restricted area" : "arrived at") : restricted ? "left the restricted area" : "left";
    const admins: unknown[] = [...(g.notify?.userIds ?? [])];
    if (g.notify?.manager && manager) admins.push(manager);
    notices.push({ userIds: admins, title: `${emp.name} ${verb} ${g.name}`, body: `${emp.employeeCode ?? ""} · ${at}${e.initial ? " · when tracking started" : ""}`.replace(/^ · /, ""), href: ADMIN_HREF(g._id) });
    if (g.notify?.employee !== false && emp.userId && !(restricted && e.eventType === "EXIT")) {
      const mine = e.eventType === "ENTRY" ? (restricted ? `You entered the restricted area ${g.name}` : `You arrived at ${g.name}`) : `You left ${g.name}`;
      notices.push({ userIds: [emp.userId], title: mine, body: `Recorded at ${at}`, href: SELF_HREF });
    }
  }
  await send(businessId, notices);
}

/** "Remained outside" for one employee's WORKPLACE geofences whose alert time has passed. */
async function checkOutside(businessId: Types.ObjectId, tz: string, now: Date, presences: AnyDoc[], fences: Map<string, AnyDoc>, emps: Map<string, AnyDoc>) {
  const notices: Notice[] = [];
  const marked: Types.ObjectId[] = [];
  for (const p of presences) {
    const g = fences.get(String(p.geofenceId));
    const emp = emps.get(String(p.employeeId));
    const mins = g?.notify?.outsideAfterMinutes ?? 0;
    if (!g || !emp || g.purpose === "RESTRICTED" || mins <= 0 || !p.since) continue;
    if (p.outsideAlertedAt && p.outsideAlertedAt >= p.since) continue;
    if (now.getTime() - new Date(p.since).getTime() < mins * 60_000) continue;
    if (!withinSchedule(g.schedule, now, tz)) continue;
    const admins: unknown[] = [...(g.notify?.userIds ?? [])];
    const manager = g.notify?.manager ? await managerUserId(businessId, emp) : null;
    if (manager) admins.push(manager);
    const away = Math.round((now.getTime() - new Date(p.since).getTime()) / 60_000);
    notices.push({ userIds: admins, title: `${emp.name} has been away from ${g.name} for ${away >= 120 ? `${Math.floor(away / 60)} h` : `${away} min`}`, body: `${emp.employeeCode ?? ""} · outside since ${timeIn(new Date(p.since), tz)}`, href: ADMIN_HREF(g._id) });
    marked.push(p._id);
  }
  if (marked.length) await GeofencePresence.updateMany({ _id: { $in: marked }, businessId }, { $set: { outsideAlertedAt: now } });
  await send(businessId, notices);
}

/** Outside-too-long checks for one employee, run after their sync. */
export async function checkOutsideFor(businessId: Types.ObjectId, emp: AnyDoc, fences: Map<string, AnyDoc>) {
  const presences = await GeofencePresence.find({ businessId, employeeId: emp._id, state: "OUTSIDE", geofenceId: { $in: [...fences.values()].map((g) => g._id) } }).lean<AnyDoc[]>();
  if (!presences.length) return;
  await checkOutside(businessId, await businessTimeZone(businessId), new Date(), presences, fences, new Map([[String(emp._id), emp]]));
}

/** A phone told the server tracking can't work (permission taken away, GPS off, tracking off): one notice per stretch. */
export async function notifyDeviceProblem(businessId: Types.ObjectId, emp: AnyDoc, problem: string) {
  const fences = await assignedActiveFences(businessId, emp._id);
  if (!fences.length) return;
  const admins: unknown[] = fences.flatMap((g) => g.notify?.userIds ?? []);
  if (fences.some((g) => g.notify?.manager)) {
    const m = await managerUserId(businessId, emp);
    if (m) admins.push(m);
  }
  await send(businessId, [{ userIds: admins, title: `Location tracking unavailable for ${emp.name}`, body: problem, href: `/hr/geofencing/monitor?employee=${String(emp._id)}` }]);
}

async function assignedActiveFences(businessId: Types.ObjectId, employeeId: Types.ObjectId): Promise<AnyDoc[]> {
  const ids = await GeofenceAssignment.distinct("geofenceId", { businessId, employeeId });
  if (!ids.length) return [];
  return Geofence.find({ businessId, _id: { $in: ids }, status: "ACTIVE", deletedAt: null }).lean<AnyDoc[]>();
}

const lastSweep = new Map<string, number>();

/**
 * Time-based alerts no phone triggers by itself: people outside too long, and
 * phones that went quiet within working hours. Runs from the cron endpoint
 * and, at most once a minute per workspace, when the dashboard or the live
 * map is opened.
 */
export async function sweepAlerts(businessId: Types.ObjectId, opts: { force?: boolean } = {}) {
  const key = String(businessId);
  const now = new Date();
  if (!opts.force && now.getTime() - (lastSweep.get(key) ?? 0) < 60_000) return { skipped: true };
  lastSweep.set(key, now.getTime());

  const [settings, tz, fenceRows] = await Promise.all([loadSettings(businessId), businessTimeZone(businessId), Geofence.find({ businessId, status: "ACTIVE", deletedAt: null }).lean<AnyDoc[]>()]);
  if (!fenceRows.length) return { outside: 0, silent: 0 };
  const fences = new Map(fenceRows.map((g) => [String(g._id), g]));

  // Remained outside.
  const watched = fenceRows.filter((g) => g.purpose !== "RESTRICTED" && (g.notify?.outsideAfterMinutes ?? 0) > 0).map((g) => g._id);
  let outside = 0;
  if (watched.length) {
    const presences = await GeofencePresence.find({ businessId, geofenceId: { $in: watched }, state: "OUTSIDE" }).lean<AnyDoc[]>();
    if (presences.length) {
      const emps = await Employee.find({ businessId, _id: { $in: presences.map((p) => p.employeeId) }, ...WORKING_EMPLOYEE }).lean<AnyDoc[]>();
      outside = presences.length;
      await checkOutside(businessId, tz, now, presences, fences, new Map(emps.map((e) => [String(e._id), e])));
    }
  }

  // Tracking unavailable: assigned, synced before, quiet for too long, now within one of their geofences' hours.
  let silent = 0;
  if (settings.trackingLostAfterMinutes > 0) {
    const cutoff = new Date(now.getTime() - settings.trackingLostAfterMinutes * 60_000);
    const quiet = await EmployeeLocation.find({ businessId, lastSyncAt: { $lt: cutoff }, silentAlertedAt: null }).limit(2000).lean<AnyDoc[]>();
    if (quiet.length) {
      const assignments = await GeofenceAssignment.find({ businessId, employeeId: { $in: quiet.map((q) => q.employeeId) }, geofenceId: { $in: fenceRows.map((g) => g._id) } }).lean<AnyDoc[]>();
      const byEmp = new Map<string, AnyDoc[]>();
      for (const a of assignments) byEmp.set(String(a.employeeId), [...(byEmp.get(String(a.employeeId)) ?? []), fences.get(String(a.geofenceId))]);
      const emps = await Employee.find({ businessId, _id: { $in: [...byEmp.keys()].map((k) => new Types.ObjectId(k)) }, ...WORKING_EMPLOYEE }).lean<AnyDoc[]>();
      const notices: Notice[] = [];
      const marked: Types.ObjectId[] = [];
      for (const emp of emps) {
        const theirs = (byEmp.get(String(emp._id)) ?? []).filter(Boolean);
        if (!theirs.some((g) => withinSchedule(g.schedule, now, tz))) continue;
        const loc = quiet.find((q) => String(q.employeeId) === String(emp._id));
        const admins: unknown[] = theirs.flatMap((g) => g.notify?.userIds ?? []);
        if (theirs.some((g) => g.notify?.manager)) {
          const m = await managerUserId(businessId, emp);
          if (m) admins.push(m);
        }
        notices.push({ userIds: admins, title: `Location tracking unavailable for ${emp.name}`, body: `No update from their phone since ${timeIn(new Date(loc.lastSyncAt), tz)}`, href: `/hr/geofencing/monitor?employee=${String(emp._id)}` });
        marked.push(loc._id);
      }
      if (marked.length) await EmployeeLocation.updateMany({ _id: { $in: marked }, businessId }, { $set: { silentAlertedAt: now } });
      silent = marked.length;
      await send(businessId, notices);
    }
  }
  return { outside, silent };
}
