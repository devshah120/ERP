import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("delete-protection-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Phase 1: a delete is refused while money, stock or open work is linked; everything else deletes as before. */
describe("Delete protection", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["ERP", "HRMS"] } as unknown as AuthContext;
  const live = { businessId, deletedAt: null, status: "ACTIVE" };

  const remove = async (resource: string, id: unknown) => {
    const { deleteResourceRecord } = await import("@/lib/resources/handlers");
    const { RESOURCES } = await import("@/lib/resources/registry");
    const { HR_RESOURCES } = await import("@/lib/resources/hrRegistry");
    const def = resource.startsWith("hr-") ? HR_RESOURCES[resource] : RESOURCES[resource];
    return deleteResourceRecord(def, ctx, String(id));
  };
  const insert = async (model: { collection: { insertOne: (d: object) => Promise<{ insertedId: unknown }> } }, doc: object) =>
    (await model.collection.insertOne(doc)).insertedId as Types.ObjectId;
  const isDeleted = async (model: { findById: (id: unknown) => { lean: <T>() => Promise<T> } }, id: unknown) =>
    Boolean((await model.findById(id).lean<{ deletedAt: Date | null }>()).deletedAt);

  it("1A: a resource with no rule deletes exactly as before", async () => {
    const { Announcement } = await import("@/models/hr");
    const id = await insert(Announcement as never, { ...live, title: "Notice", message: "Hello" });
    await expect(remove("hr-announcements", id)).resolves.toEqual({ deleted: true });
    expect(await isDeleted(Announcement as never, id)).toBe(true);
  });

  it("1B: system accounts and accounts in use can't be deleted", async () => {
    const { Account } = await import("@/models/Account");
    const { Voucher } = await import("@/models/Voucher");
    const system = await insert(Account as never, { ...live, code: "1000", name: "Cash", systemRole: "CASH", openingBalance: mongoose.Types.Decimal128.fromString("0") });
    await expect(remove("chart-of-accounts", system)).rejects.toMatchObject({ code: "RECORD_IN_USE", message: expect.stringContaining("system account") });
    expect(await isDeleted(Account as never, system)).toBe(false);

    const used = await insert(Account as never, { ...live, code: "5001", name: "Travel" });
    await insert(Voucher as never, { businessId, lines: [{ accountId: used }] });
    await expect(remove("chart-of-accounts", used)).rejects.toMatchObject({ code: "RECORD_IN_USE", message: expect.stringContaining("1 voucher(s)") });

    const parent = await insert(Account as never, { ...live, code: "5002", name: "Group" });
    await insert(Account as never, { ...live, code: "5003", name: "Child", parentId: parent });
    await expect(remove("chart-of-accounts", parent)).rejects.toMatchObject({ message: expect.stringContaining("account(s) under it") });

    const opening = await insert(Account as never, { ...live, code: "5004", name: "Has balance", openingBalance: mongoose.Types.Decimal128.fromString("10.00") });
    await expect(remove("chart-of-accounts", opening)).rejects.toMatchObject({ message: expect.stringContaining("opening balance") });

    const unused = await insert(Account as never, { ...live, code: "5005", name: "Unused", openingBalance: mongoose.Types.Decimal128.fromString("0") });
    await expect(remove("chart-of-accounts", unused)).resolves.toEqual({ deleted: true });
  });

  it("1C: a pay component with unpaid variable pay stays; one only used in approved months can go", async () => {
    const { PayComponent, PayrollVariable, PayrollRun } = await import("@/models/hr");
    const id = await insert(PayComponent as never, { ...live, code: "BONUS", name: "Bonus", kind: "EARNING" });
    await insert(PayrollVariable as never, { businessId, componentId: id, employeeId: new Types.ObjectId(), year: 2031, month: 1 });
    await expect(remove("hr-pay-components", id)).rejects.toMatchObject({ code: "RECORD_IN_USE", message: expect.stringContaining("not yet approved") });
    await insert(PayrollRun as never, { businessId, year: 2031, month: 1, status: "APPROVED", runNumber: "P1" });
    await expect(remove("hr-pay-components", id)).resolves.toEqual({ deleted: true });
  });

  it("1C: a leave type with requests, balances or groups stays", async () => {
    const { LeaveType, LeaveApplication, LeaveGroup } = await import("@/models/hr");
    const id = await insert(LeaveType as never, { ...live, code: "CL9", name: "Casual" });
    await insert(LeaveApplication as never, { businessId, leaveTypeId: id, status: "PENDING", leaveNumber: "L1" });
    await insert(LeaveGroup as never, { ...live, code: "G1", name: "Staff", leaveTypes: [{ leaveTypeId: id }] });
    await expect(remove("hr-leave-types", id)).rejects.toMatchObject({ message: expect.stringMatching(/1 pending or approved leave request.*1 leave group/) });

    // A rejected request alone is not a reason to keep it.
    const other = await insert(LeaveType as never, { ...live, code: "XL", name: "Unused" });
    await insert(LeaveApplication as never, { businessId, leaveTypeId: other, status: "REJECTED", leaveNumber: "L2" });
    await expect(remove("hr-leave-types", other)).resolves.toEqual({ deleted: true });
  });

  it("1D: an employee with history or open items stays; one entered by mistake can be deleted", async () => {
    const { Employee, Attendance, EmployeeLoan, HrAsset } = await import("@/models/hr");
    const busy = await insert(Employee as never, { ...live, employeeCode: "E1", name: "Asha", employmentStatus: "CONFIRMED" });
    await insert(Attendance as never, { businessId, employeeId: busy, date: new Date("2031-01-02") });
    await insert(EmployeeLoan as never, { businessId, employeeId: busy, status: "ACTIVE", loanNumber: "LN1" });
    await insert(HrAsset as never, { ...live, code: "AS1", employeeId: busy, returnedDate: null });
    await insert(Employee as never, { ...live, employeeCode: "E2", name: "Report", reportingManagerId: busy, employmentStatus: "CONFIRMED" });
    await expect(remove("hr-employees", busy)).rejects.toMatchObject({
      code: "RECORD_IN_USE",
      message: expect.stringMatching(/1 day\(s\) of attendance.*1 open loan.*1 company asset.*1 employee\(s\) reporting.*Full & Final/),
    });
    expect(await isDeleted(Employee as never, busy)).toBe(false);

    const mistake = await insert(Employee as never, { ...live, employeeCode: "E3", name: "Typo", employmentStatus: "PROBATION" });
    // Closed items don't hold anyone back.
    await insert(EmployeeLoan as never, { businessId, employeeId: mistake, status: "CLOSED", loanNumber: "LN2" });
    await expect(remove("hr-employees", mistake)).resolves.toEqual({ deleted: true });
  });

  it("1E: items and warehouses holding stock stay", async () => {
    const { Item } = await import("@/models/Item");
    const { Warehouse } = await import("@/models/Warehouse");
    const { StockBalance } = await import("@/models/inventory");
    const { PosRegister } = await import("@/models/pos");
    const item = await insert(Item as never, { ...live, itemCode: "I1", name: "Shirt" });
    const store = await insert(Warehouse as never, { ...live, code: "W1", name: "Main" });
    const balance = await insert(StockBalance as never, { businessId, itemId: item, warehouseId: store, quantity: 5 });
    await expect(remove("items", item)).rejects.toMatchObject({ code: "RECORD_IN_USE", message: expect.stringContaining("stock") });
    await expect(remove("warehouses", store)).rejects.toMatchObject({ code: "RECORD_IN_USE" });

    await StockBalance.collection.updateOne({ _id: balance }, { $set: { quantity: 0 } });
    await expect(remove("items", item)).resolves.toEqual({ deleted: true });
    await insert(PosRegister as never, { businessId, warehouseId: store, status: "OPEN" });
    await expect(remove("warehouses", store)).rejects.toMatchObject({ message: expect.stringContaining("open POS register") });
  });
});
