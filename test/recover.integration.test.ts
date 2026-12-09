import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("recover-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Contractor and worker warnings, the recycle bin and restore. */
describe("Recover", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["ERP", "HRMS"] } as unknown as AuthContext;
  const live = { businessId, deletedAt: null, status: "ACTIVE" };

  const defOf = async (resource: string) => (await import("@/lib/resources/hrRegistry")).HR_RESOURCES[resource];
  const remove = async (resource: string, id: unknown, cascade = false) => {
    const { deleteResourceRecord } = await import("@/lib/resources/handlers");
    return deleteResourceRecord(await defOf(resource), ctx, String(id), { cascade });
  };
  const insert = async (model: { collection: { insertOne: (d: object) => Promise<{ insertedId: unknown }> } }, doc: object) =>
    (await model.collection.insertOne(doc)).insertedId as Types.ObjectId;
  const raw = async (name: string, id: unknown) => (await mongoose.models[name].collection.findOne({ _id: id as Types.ObjectId }))!;
  const entry = async (documentId: unknown, kind = "DELETE") => {
    const { DeletedRecord } = await import("@/models/DeletedRecord");
    return (await DeletedRecord.findOne({ businessId, documentId, kind, restoredAt: null }).sort({ createdAt: -1 }).lean<{ _id: Types.ObjectId }>())!;
  };
  const restore = async (id: unknown, newCode?: string) => (await import("@/lib/recover/store")).restoreRecord(ctx, String(id), { newCode });

  let shree: Types.ObjectId;
  let other: Types.ObjectId;
  let solo: Types.ObjectId;
  let shared: Types.ObjectId;

  it("sets up a contractor with a worker of its own and one shared with another", async () => {
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    await Contractor.init();
    shree = await insert(Contractor as never, { ...live, contractorCode: "CON-1", name: "Shree Labour" });
    other = await insert(Contractor as never, { ...live, contractorCode: "CON-2", name: "Other Agency" });
    solo = await insert(ContractWorker as never, { ...live, workerCode: "W-1", name: "Solo", contractorIds: [shree] });
    shared = await insert(ContractWorker as never, { ...live, workerCode: "W-2", name: "Shared", contractorIds: [shree, other] });
  });

  it("refuses while workers depend on it, sub-contractors exist or wages are unpaid", async () => {
    const { Contractor, ContractAttendance, LabourPayrollRun } = await import("@/models/contractLabour");
    await expect(remove("hr-contractors", shree)).rejects.toMatchObject({ code: "RECORD_IN_USE", message: expect.stringContaining("work only under this contractor") });

    const sub = await insert(Contractor as never, { ...live, contractorCode: "CON-3", name: "Sub", parentContractorId: shree });
    await expect(remove("hr-contractors", shree, true)).rejects.toMatchObject({ message: expect.stringContaining("sub-contractor") });
    await Contractor.collection.deleteOne({ _id: sub });

    await insert(ContractAttendance as never, { businessId, workerId: solo, contractorId: shree, date: new Date("2031-01-05"), status: "PRESENT" });
    await expect(remove("hr-contractors", shree, true)).rejects.toMatchObject({ message: expect.stringContaining("wages are not paid") });
    await expect(remove("hr-contract-workers", solo)).rejects.toMatchObject({ code: "RECORD_IN_USE" });
    await insert(LabourPayrollRun as never, { businessId, contractorId: shree, year: 2031, month: 1, status: "PAID", runNumber: "LP-1" });
  });

  it("deletes the contractor with its own workers when asked, and only unlinks the shared one", async () => {
    await remove("hr-contractors", shree, true);
    expect((await raw("Contractor", shree)).deletedAt).toBeInstanceOf(Date);
    expect((await raw("ContractWorker", solo)).deletedAt).toBeInstanceOf(Date);
    const w2 = await raw("ContractWorker", shared);
    expect(w2.deletedAt).toBeNull();
    expect(w2.contractorIds.map(String)).toEqual([String(other)]);
  });

  it("restores the contractor, its workers and the removed link together", async () => {
    const res = await restore((await entry(shree))._id);
    expect(res.restored).toBe(2);
    const c = await raw("Contractor", shree);
    expect(c.deletedAt).toBeNull();
    expect(c.status).toBe("ACTIVE");
    expect((await raw("ContractWorker", solo)).deletedAt).toBeNull();
    expect((await raw("ContractWorker", shared)).contractorIds.map(String).sort()).toEqual([String(other), String(shree)].sort());
  });

  it("asks for a new code when the old one has been taken", async () => {
    const { Contractor } = await import("@/models/contractLabour");
    const temp = await insert(Contractor as never, { ...live, contractorCode: "CON-9", name: "Temp", status: "INACTIVE" });
    await remove("hr-contractors", temp);
    await insert(Contractor as never, { ...live, contractorCode: "CON-9", name: "New holder of the code" });
    const e = await entry(temp);
    await expect(restore(e._id)).rejects.toMatchObject({ code: "CODE_TAKEN" });
    expect((await raw("Contractor", temp)).deletedAt).toBeInstanceOf(Date); // nothing half done
    await restore(e._id, "con-10");
    const back = await raw("Contractor", temp);
    expect(back).toMatchObject({ contractorCode: "CON-10", deletedAt: null, status: "INACTIVE" }); // the status it had
    await expect(restore(e._id)).rejects.toMatchObject({ code: "ALREADY_RESTORED" });
  });

  it("won't restore a worker whose contractors are all deleted", async () => {
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    const boss = await insert(Contractor as never, { ...live, contractorCode: "CON-11", name: "Boss" });
    const w = await insert(ContractWorker as never, { ...live, workerCode: "W-9", name: "Alone", contractorIds: [boss] });
    await remove("hr-contract-workers", w);
    await remove("hr-contractors", boss);
    await expect(restore((await entry(w))._id)).rejects.toMatchObject({ code: "PARENT_DELETED" });
    await restore((await entry(boss))._id);
    await restore((await entry(w))._id);
    expect((await raw("ContractWorker", w)).deletedAt).toBeNull();
  });

  it("takes a calendar's holidays with it and brings them back", async () => {
    const { HolidayCalendar, Holiday } = await import("@/models/hr");
    const cal = await insert(HolidayCalendar as never, { ...live, code: "HC1", name: "Gujarat" });
    const day = await insert(Holiday as never, { ...live, name: "Diwali", calendarId: cal, date: new Date("2031-11-01") });
    await remove("hr-holiday-calendars", cal);
    expect((await raw("Holiday", day)).deletedAt).toBeInstanceOf(Date);
    await restore((await entry(cal))._id);
    expect((await raw("Holiday", day)).deletedAt).toBeNull();
  });

  it("goes back to an earlier version of an edited record, unless it changed again", async () => {
    const { updateResourceRecord } = await import("@/lib/resources/handlers");
    const { Designation } = await import("@/models/hr");
    const id = await insert(Designation as never, { ...live, code: "DG1", name: "Packer", updatedAt: new Date() });
    const def = await defOf("hr-designations");
    await updateResourceRecord(def, ctx, String(id), { name: "Senior Packer" });
    const first = await entry(id, "UPDATE");
    await updateResourceRecord(def, ctx, String(id), { name: "Lead Packer" });
    await expect(restore(first._id)).rejects.toMatchObject({ code: "CHANGED_SINCE" });
    await restore((await entry(id, "UPDATE"))._id);
    expect((await raw("Designation", id)).name).toBe("Senior Packer");
    await restore(first._id);
    expect((await raw("Designation", id)).name).toBe("Packer");
  });

  it("brings back something that was erased outright", async () => {
    const { Role } = await import("@/models/Role");
    const { copyBeforeHardDelete } = await import("@/lib/recover/store");
    const id = await insert(Role as never, { businessId, name: "Temp role", permissions: ["items.view"] });
    await copyBeforeHardDelete(ctx, { resource: "roles", label: "Role", model: Role, id });
    await Role.collection.deleteOne({ _id: id });
    await restore((await entry(id))._id);
    expect((await raw("Role", id)).permissions).toEqual(["items.view"]);
  });

  it("lists what can be restored without showing other workspaces", async () => {
    const { listRecoverable } = await import("@/lib/recover/store");
    const mine = await listRecoverable(ctx, { kind: "DELETE" });
    expect(mine.items.every((r) => r.id && r.type)).toBe(true);
    const theirs = await listRecoverable({ ...ctx, businessId: new Types.ObjectId() }, { kind: "DELETE" });
    expect(theirs.total).toBe(0);
  });
});
