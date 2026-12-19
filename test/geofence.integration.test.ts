import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

/** These flows run without approval schemes, so nothing is held for approval; narrows the module's result type. */
function applied<T>(r: T): Exclude<T, { pendingApproval: true }> {
  if (r && typeof r === "object" && (r as { pendingApproval?: unknown }).pendingApproval === true) throw new Error("Unexpectedly held for approval");
  return r as Exclude<T, { pendingApproval: true }>;
}

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("geofence-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const office = { lat: 23.0225, lng: 72.5714 };
const north = (m: number) => ({ lat: office.lat + m / 111_195, lng: office.lng });

/** Geofencing end to end: admin creates and assigns, the phone sends readings, the server makes the events. */
describe("geofencing", () => {
  const businessId = new Types.ObjectId();
  const admin = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const phoneUser = new Types.ObjectId();
  const phone = { ...admin, userId: phoneUser, permissions: ["hr-self.view", "hr-self-geofence.view"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};
  let fenceId = "";
  let polyId = "";
  let n = 0;
  const sample = (p: { lat: number; lng: number }, at: Date, accuracy = 15) => ({ id: `reading-${String(++n).padStart(4, "0")}`, lat: p.lat, lng: p.lng, accuracy, recordedAt: at });
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  beforeAll(async () => {
    const { Employee } = await import("@/models/hr");
    const { Branch } = await import("@/models/Branch");
    const { Business } = await import("@/models/Business");
    const { User } = await import("@/models/User");
    await Business.collection.insertOne({ _id: businessId, name: "Test Co", timeZone: "Asia/Kolkata" });
    await User.collection.insertMany([
      { _id: admin.userId, businessId, name: "Admin", username: "admin", email: "admin@test.local", status: "ACTIVE" },
      { _id: phoneUser, businessId, name: "Asha Verma", username: "asha", email: "asha@test.local", status: "ACTIVE" },
    ]);
    const branches = await Branch.collection.insertMany([
      { businessId, name: "Ahmedabad", code: "AMD", status: "ACTIVE", deletedAt: null },
      { businessId, name: "Surat", code: "SRT", status: "ACTIVE", deletedAt: null },
    ]);
    ids.amd = branches.insertedIds[0];
    ids.srt = branches.insertedIds[1];
    const emps = await Employee.collection.insertMany([
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000001", name: "Asha Verma", employmentStatus: "CONFIRMED", userId: phoneUser, branchId: ids.amd },
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000002", name: "Ravi Shah", employmentStatus: "RESIGNED", branchId: ids.amd },
    ]);
    ids.asha = emps.insertedIds[0];
    ids.ravi = emps.insertedIds[1];
  });

  it("creates circle and polygon geofences and refuses bad shapes", async () => {
    const { createGeofence, geofenceInputSchema } = await import("@/lib/geofence/service");
    const circle = applied(await createGeofence(
      admin,
      geofenceInputSchema.parse({ name: "Ahmedabad Office", type: "CIRCLE", latitude: office.lat, longitude: office.lng, radius: 100, branchId: String(ids.amd), notify: { onEntry: true, onExit: true, employee: true, userIds: [String(admin.userId)] }, employeeIds: [String(ids.asha)] })
    ));
    expect(circle.code).toBe("GF-000001");
    expect(circle.assignedCount).toBe(1);
    fenceId = circle.id;

    const d = 0.0005;
    const poly = applied(await createGeofence(
      admin,
      geofenceInputSchema.parse({
        name: "Surat Site",
        type: "POLYGON",
        branchId: String(ids.srt),
        polygon: [
          { lat: 21.17 - d, lng: 72.83 - d },
          { lat: 21.17 - d, lng: 72.83 + d },
          { lat: 21.17 + d, lng: 72.83 + d },
          { lat: 21.17 + d, lng: 72.83 - d },
          { lat: 21.17 - d, lng: 72.83 - d },
        ],
      })
    ));
    expect(poly.polygon).toHaveLength(4); // closing point dropped
    expect(poly.latitude).toBeCloseTo(21.17, 5); // centroid
    polyId = poly.id;

    await expect(createGeofence(admin, geofenceInputSchema.parse({ name: "Tiny", type: "CIRCLE", latitude: office.lat, longitude: office.lng, radius: 3 }))).rejects.toMatchObject({ code: "INVALID_GEOFENCE_SHAPE" });
    // Someone who has left can't be assigned.
    const { assignEmployees } = await import("@/lib/geofence/service");
    await expect(assignEmployees(admin, fenceId, [String(ids.ravi)])).rejects.toMatchObject({ code: "EMPLOYEE_NOT_ASSIGNABLE" });
  });

  it("turns readings into one entry and one exit, ignoring jitter and repeats", async () => {
    const { syncLocations, syncSchema, selfGeofenceOverview } = await import("@/lib/geofence/tracking");
    const sync = (samples: ReturnType<typeof sample>[]) => syncLocations(phone, syncSchema.parse({ sentAt: new Date(), platform: "android", permission: "ALWAYS", samples }));

    const outside = await sync([sample(north(800), minutesAgo(30))]);
    expect(outside.presence[0].state).toBe("OUTSIDE");
    expect(outside.events).toHaveLength(0);

    const batch = [sample(north(40), minutesAgo(20)), sample(north(30), minutesAgo(19)), sample(north(110), minutesAgo(18)), sample(north(20), minutesAgo(17))];
    const arrived = await sync(batch);
    expect(arrived.events.map((e) => e.eventType)).toEqual(["ENTRY"]);
    // The same batch again (the phone retried after a timeout): nothing new.
    const again = await sync(batch);
    expect(again.events).toHaveLength(0);
    expect(again.duplicates).toBe(4);

    const left = await sync([sample(north(300), minutesAgo(5)), sample(north(320), minutesAgo(4))]);
    expect(left.events.map((e) => e.eventType)).toEqual(["EXIT"]);

    const me = await selfGeofenceOverview(phone);
    expect(me.geofences.map((g) => g.name)).toEqual(["Ahmedabad Office"]);
    expect(me.geofences[0].state).toBe("OUTSIDE");
    expect(me.recentEvents.map((e) => e.eventType)).toEqual(["EXIT", "ENTRY"]);

    const { GeofenceEvent } = await import("@/models/geofence");
    const { Notification } = await import("@/models/approval");
    expect(await GeofenceEvent.countDocuments({ businessId })).toBe(2);
    // Admin + employee, for the entry and the exit.
    expect(await Notification.countDocuments({ businessId, kind: "GEOFENCE_ALERT" })).toBe(4);
  });

  it("reports time inside from the entry / exit pair", async () => {
    const { geofenceReport, reportSchema } = await import("@/lib/geofence/reports");
    const r = await geofenceReport(admin, reportSchema.parse({ kind: "employee" }));
    expect(r.summary).toMatchObject({ entries: 1, exits: 1, visits: 1, unpaired: 0 });
    expect(r.summary.totalMinutes).toBe(15);
    expect(r.rows[0]).toMatchObject({ employeeName: "Asha Verma", entries: 1, exits: 1, timeInside: "15m" });
    const daily = await geofenceReport(admin, reportSchema.parse({ kind: "geofence" }));
    expect(daily.rows[0]).toMatchObject({ geofenceName: "Ahmedabad Office", visits: 1 });
  });

  it("keeps other branches' geofences and people out of reach", async () => {
    const { listGeofences, listSchema, getGeofence } = await import("@/lib/geofence/service");
    const surat = { ...admin, permissions: ["hr-geofences.view"], branchIds: [ids.srt] } as unknown as AuthContext;
    const list = await listGeofences(surat, listSchema.parse({}));
    expect(list.items.map((g) => g.name)).toEqual(["Surat Site"]);
    await expect(getGeofence(surat, fenceId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { liveMonitor, monitorSchema } = await import("@/lib/geofence/monitor");
    const live = await liveMonitor(surat, monitorSchema.parse({}));
    expect(live.people).toHaveLength(0);
    expect(polyId).toBeTruthy();
  });

  it("forgets presence when a geofence is switched off", async () => {
    const { setGeofenceStatus } = await import("@/lib/geofence/service");
    const { GeofencePresence } = await import("@/models/geofence");
    await setGeofenceStatus(admin, fenceId, "INACTIVE");
    expect(await GeofencePresence.countDocuments({ businessId, geofenceId: new Types.ObjectId(fenceId) })).toBe(0);
    const { selfGeofenceOverview } = await import("@/lib/geofence/tracking");
    expect((await selfGeofenceOverview(phone)).config.tracked).toBe(false);
  });
});
