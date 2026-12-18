import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("visitors-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** A 1×1 PNG, enough for the file-type check. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** Visitor passes end to end: the desk records, the host decides, the desk checks out. */
describe("visitor passes", () => {
  const businessId = new Types.ObjectId();
  const guardUser = new Types.ObjectId();
  const hostUser = new Types.ObjectId();
  const otherUser = new Types.ObjectId();
  const base = { businessId, roleId: new Types.ObjectId(), branchIds: [], warehouseIds: [], products: ["HRMS"] };
  const guard = { ...base, userId: guardUser, permissions: ["hr-visitors.view", "hr-visitors.create", "hr-visitors.checkout", "hr-visitors.cancel"] } as unknown as AuthContext;
  const supervisor = { ...base, userId: new Types.ObjectId(), permissions: ["hr-visitors.view", "hr-visitors.approve"] } as unknown as AuthContext;
  const host = { ...base, userId: hostUser, permissions: ["hr-self.view", "hr-self-visitors.view"] } as unknown as AuthContext;
  const other = { ...base, userId: otherUser, permissions: ["hr-self.view", "hr-self-visitors.view"] } as unknown as AuthContext;
  const ids: Record<string, Types.ObjectId> = {};

  const visitor = (extra: Record<string, unknown> = {}) => ({
    firstName: "Neha",
    lastName: "Joshi",
    mobile: "9876543210",
    companyName: "Acme Supplies",
    idProofType: "AADHAAR",
    idProofNumber: "1234 5678 9012",
    hostEmployeeId: String(ids.asha),
    personCount: 2,
    companions: "Raj Joshi",
    ...extra,
  });

  beforeAll(async () => {
    const { Employee, HrDepartment } = await import("@/models/hr");
    const { Business } = await import("@/models/Business");
    const { User } = await import("@/models/User");
    await Business.collection.insertOne({ _id: businessId, name: "Test Co", timeZone: "Asia/Kolkata" });
    await User.collection.insertMany([
      { _id: guardUser, businessId, name: "Gate Guard", username: "guard", email: "guard@test.local", status: "ACTIVE" },
      { _id: hostUser, businessId, name: "Asha Verma", username: "asha", email: "asha@test.local", status: "ACTIVE" },
      { _id: otherUser, businessId, name: "Ravi Shah", username: "ravi", email: "ravi@test.local", status: "ACTIVE" },
    ]);
    const dept = await HrDepartment.collection.insertOne({ businessId, name: "Purchase", code: "PUR", status: "ACTIVE", deletedAt: null });
    const emps = await Employee.collection.insertMany([
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000001", name: "Asha Verma", employmentStatus: "CONFIRMED", userId: hostUser, departmentId: dept.insertedId },
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000002", name: "Ravi Shah", employmentStatus: "CONFIRMED", userId: otherUser },
      { businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000003", name: "Old Timer", employmentStatus: "RESIGNED" },
    ]);
    ids.asha = emps.insertedIds[0];
    ids.ravi = emps.insertedIds[1];
    ids.gone = emps.insertedIds[2];
  });

  it("records a visitor with photo and ID proof, numbers the pass and tells the host", async () => {
    const { createVisitorPass, createVisitorSchema, readVisitorFile } = await import("@/lib/hr/visitors");
    const { Notification } = await import("@/models/approval");
    const { saveMySignature } = await import("@/lib/auth/signature");
    // The guard and the host have signatures; they are copied onto the pass when each signs.
    await saveMySignature(guard, new File([PNG], "guard.png", { type: "image/png" }));
    await saveMySignature(host, new File([PNG], "asha.png", { type: "image/png" }));
    const pass = await createVisitorPass(guard, createVisitorSchema.parse(visitor()), { photo: { bytes: PNG, mime: "image/png" }, idProof: { bytes: PNG, mime: "image/png" } });
    expect(pass.securitySignUrl).toMatch(/\/signature\/security\?v=/);
    expect(pass.hostSignUrl).toBeNull();
    ids.pass = new Types.ObjectId(pass.id);
    expect(pass.passNumber).toBe("VP-000001");
    expect(pass.status).toBe("PENDING");
    expect(pass.hostName).toBe("Asha Verma");
    expect(pass.hostDepartment).toBe("Purchase");
    expect(pass.personCount).toBe(2);
    expect(pass.photoUrl).toMatch(/\/photo\?v=/);
    expect(pass.hostHasLogin).toBe(true);

    const notices = await Notification.find({ businessId, userId: hostUser, kind: "VISITOR" }).lean();
    expect(notices).toHaveLength(1);
    expect(notices[0].href).toBe("/hr/me/visitors");

    // The host sees the photo of their own visitor, never the ID scan; others see neither.
    expect((await readVisitorFile(host, pass.id, "PHOTO")).mimeType).toBe("image/png");
    await expect(readVisitorFile(host, pass.id, "ID_PROOF")).rejects.toMatchObject({ statusCode: 403 });
    await expect(readVisitorFile(other, pass.id, "PHOTO")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("refuses a host who has left and a check-in in the future", async () => {
    const { createVisitorPass, createVisitorSchema } = await import("@/lib/hr/visitors");
    await expect(createVisitorPass(guard, createVisitorSchema.parse(visitor({ hostEmployeeId: String(ids.gone) })), { photo: null, idProof: null })).rejects.toMatchObject({ code: "HOST_NOT_WORKING" });
    expect(createVisitorSchema.safeParse(visitor({ checkInAt: new Date(Date.now() + 3_600_000).toISOString() })).success).toBe(false);
    expect(createVisitorSchema.safeParse(visitor({ idProofNumber: "" })).success).toBe(false);
    expect(createVisitorSchema.safeParse(visitor({ personCount: 0 })).success).toBe(false);
  });

  it("shows the pass only to its host, with the ID proof number masked", async () => {
    const { listMyVisitors, visitorListSchema, readVisitorFile } = await import("@/lib/hr/visitors");
    const mine = await listMyVisitors(host, visitorListSchema.parse({ status: "PENDING" }));
    expect(mine.items.map((p) => p.passNumber)).toEqual(["VP-000001"]);
    expect(mine.items[0].idProofNumber).toBe("XXXX XXXX 9012");
    expect(mine.items[0].companyName).toBe("Acme Supplies");
    expect((await readVisitorFile(host, String(ids.pass), "SECURITY_SIGN")).mimeType).toBe("image/png");
    expect(mine.items[0].idProofUrl).toBeNull();
    expect((await listMyVisitors(other, visitorListSchema.parse({}))).total).toBe(0);
  });

  it("lets only the host decide from the portal, once, and tells the desk", async () => {
    const { decideAsHost, decideAtDesk, checkOutVisitor } = await import("@/lib/hr/visitors");
    const { Notification } = await import("@/models/approval");
    await expect(decideAsHost(other, String(ids.pass), "approve", "")).rejects.toMatchObject({ statusCode: 404 });
    await expect(checkOutVisitor(guard, String(ids.pass), { note: "" })).rejects.toMatchObject({ code: "PASS_NOT_INSIDE" });
    await expect(decideAsHost(host, String(ids.pass), "reject", "")).rejects.toMatchObject({ code: "REASON_REQUIRED" });

    const done = await decideAsHost(host, String(ids.pass), "approve", "Send them to meeting room 2");
    expect(done.status).toBe("APPROVED");
    expect(done.decidedAs).toBe("HOST");
    expect(done.hostSignUrl).toMatch(/\/signature\/host\?v=/);
    // Changing the signature later doesn't change the signed pass.
    const { removeMySignature } = await import("@/lib/auth/signature");
    const { readVisitorFile } = await import("@/lib/hr/visitors");
    await removeMySignature(host);
    expect((await readVisitorFile(guard, String(ids.pass), "HOST_SIGN")).data.length).toBe(PNG.length);
    await expect(decideAtDesk(supervisor, String(ids.pass), "reject", "too late")).rejects.toMatchObject({ code: "PASS_NOT_PENDING" });

    const toDesk = await Notification.find({ businessId, userId: guardUser, kind: "VISITOR" }).lean();
    expect(toDesk).toHaveLength(1);
    expect(toDesk[0].body).toContain("Let them in");
  });

  it("checks the visitor out and counts the day", async () => {
    const { checkOutVisitor, listVisitorPasses, visitorListSchema } = await import("@/lib/hr/visitors");
    const before = await listVisitorPasses(guard, visitorListSchema.parse({ status: "INSIDE" }));
    expect(before.summary).toMatchObject({ insidePasses: 1, insidePersons: 2, pending: 0 });

    const out = await checkOutVisitor(guard, String(ids.pass), { note: "Badge returned" });
    expect(out.status).toBe("CHECKED_OUT");
    await expect(checkOutVisitor(guard, String(ids.pass), { note: "" })).rejects.toMatchObject({ code: "PASS_NOT_INSIDE" });

    const after = await listVisitorPasses(guard, visitorListSchema.parse({}));
    expect(after.summary).toMatchObject({ insidePasses: 0, checkedOutToday: 1, todayPasses: 1, todayPersons: 2 });
  });

  it("lets the desk decide for the host, cancel a waiting pass, and finds a returning visitor", async () => {
    const { createVisitorPass, createVisitorSchema, decideAtDesk, cancelVisitorPass, lookupVisitor } = await import("@/lib/hr/visitors");
    const { Notification } = await import("@/models/approval");
    const second = await createVisitorPass(guard, createVisitorSchema.parse(visitor({ personCount: 1, companions: "" })), { photo: null, idProof: null });
    expect(second.passNumber).toBe("VP-000002");
    const rejected = await decideAtDesk(supervisor, second.id, "reject", "Host on leave today");
    expect(rejected).toMatchObject({ status: "REJECTED", decidedAs: "DESK" });
    const toHost = await Notification.find({ businessId, userId: hostUser, kind: "VISITOR" }).sort({ createdAt: 1 }).lean();
    expect(toHost.at(-1)?.title).toContain("rejected");

    const third = await createVisitorPass(guard, createVisitorSchema.parse(visitor({ hostEmployeeId: String(ids.ravi), personCount: 1, companions: "" })), { photo: null, idProof: null });
    await expect(cancelVisitorPass(guard, second.id, "mistake")).rejects.toMatchObject({ code: "PASS_NOT_PENDING" });
    expect((await cancelVisitorPass(guard, third.id, "Left before Ravi answered")).status).toBe("CANCELLED");

    const found = await lookupVisitor(guard, "9876543210");
    expect(found).toMatchObject({ found: true, visits: 1, visitor: { firstName: "Neha", companyName: "Acme Supplies", idProofType: "AADHAAR" } });
    expect((await lookupVisitor(guard, "9000000000")).found).toBe(false);
  });
});
