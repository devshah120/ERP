import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  await mongoose.connect(replSet.getUri("list-filters-test"));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const f = (filters: Record<string, string>) => new URLSearchParams(Object.entries(filters).map(([k, v]) => [`f.${k}`, v]));

describe("column filters of paged lists (real replica set)", () => {
  const businessId = new Types.ObjectId();
  const otherBusiness = new Types.ObjectId();
  const user = (id = new Types.ObjectId(), permissions = ["*"]): Any => ({ userId: id, businessId, roleId: new Types.ObjectId(), permissions, branchIds: [], warehouseIds: [], products: ["ERP", "HRMS"] });
  const hr = user();
  const manager = user(new Types.ObjectId(), ["hr-self.view"]);

  beforeAll(async () => {
    const { Employee, HrDepartment, LeaveType, LeaveApplication, ExpenseClaim } = await import("@/models/hr");
    const { User } = await import("@/models/User");
    const { AuditLog } = await import("@/models/AuditLog");
    const { ApprovalRequest } = await import("@/models/approval");
    const dept = await HrDepartment.create({ businessId, code: "WEAVE", name: "Weaving" });
    const emp = (name: string, extra: Record<string, unknown> = {}) =>
      Employee.create({ businessId, name, employeeCode: `E-${name.toUpperCase()}`, dateOfJoining: day("2025-01-01"), employmentStatus: "CONFIRMED", ...extra });
    const boss = await emp("Boss", { userId: manager.userId });
    const asha = await emp("Asha", { reportingManagerId: boss._id, departmentId: dept._id });
    const bala = await emp("Bala", { reportingManagerId: boss._id });
    const chitra = await emp("Chitra", { departmentId: dept._id });
    const stranger = await Employee.create({ businessId: otherBusiness, name: "Asha", employeeCode: "X-1", dateOfJoining: day("2025-01-01"), employmentStatus: "CONFIRMED" });

    const casual = await LeaveType.create({ businessId, code: "CL", name: "Casual leave", annualQuota: 10 });
    const leave = (leaveNumber: string, employeeId: Types.ObjectId, from: string, to: string, days: number, b = businessId) =>
      LeaveApplication.create({ businessId: b, leaveNumber, employeeId, leaveTypeId: casual._id, fromDate: day(from), toDate: day(to), days, reason: "Family" });
    await leave("LV-1", asha._id, "2026-10-01", "2026-10-05", 5);
    await leave("LV-2", bala._id, "2026-10-10", "2026-10-10", 1);
    await leave("LV-3", chitra._id, "2026-10-04", "2026-10-06", 3);
    await leave("LV-4", stranger._id, "2026-10-04", "2026-10-04", 1, otherBusiness);

    const claim = (claimNumber: string, employeeId: Types.ObjectId, amount: string, date: string, b = businessId) =>
      ExpenseClaim.create({ businessId: b, claimNumber, employeeId, claimDate: day(date), category: "TRAVEL", amount, description: "" });
    await claim("CLM-1", asha._id, "999.99", "2026-10-01");
    await claim("CLM-2", bala._id, "1000.00", "2026-10-15");
    await claim("CLM-3", chitra._id, "10000.00", "2026-11-01");
    await claim("CLM-4", stranger._id, "5000.00", "2026-10-15", otherBusiness);

    await User.collection.insertOne({ _id: hr.userId, businessId, name: "Hema HR", email: "hema@x.test" } as Any);
    await AuditLog.create([
      { businessId, userId: hr.userId, action: "CREATE", module: "sales", documentType: "SalesInvoice", reason: "First bill" },
      { businessId, userId: null, action: "UPDATE", module: "hr", documentType: "Employee" },
      { businessId: otherBusiness, userId: hr.userId, action: "CREATE", module: "sales", documentType: "SalesInvoice" },
    ]);
    const request = (requestNo: string, requestedByUserId: Types.ObjectId, amount: string) => ({ _id: new Types.ObjectId(), businessId, requestNo, document: "sales-invoices", recordNumber: requestNo, summary: "", requestedByUserId, requestedByName: "Someone", departmentName: "", amount: Types.Decimal128.fromString(amount), status: "PENDING", currentStage: 1, stages: [], closedReason: "", createdAt: new Date() });
    await ApprovalRequest.collection.insertMany([request("APR-1", manager.userId, "500"), request("APR-2", hr.userId, "900"), request("APR-3", manager.userId, "1500")] as Any);
  });

  const claims = async (filters: Record<string, string>) => {
    const { listClaims, claimListSchema } = await import("@/lib/hr/money");
    return (await listClaims(hr, claimListSchema.parse({}), { columns: f(filters) })).items.map((i: Any) => i.claimNumber).sort();
  };

  it("compares money as money, not as text", async () => {
    expect(await claims({ amount: ">=1000" })).toEqual(["CLM-2", "CLM-3"]);
    expect(await claims({ amount: "999.99" })).toEqual(["CLM-1"]);
    expect(await claims({ amount: "900-1,000" })).toEqual(["CLM-1", "CLM-2"]);
  });

  it("finds people by name, code or department, and combines filters", async () => {
    expect(await claims({ employeeName: "weav" })).toEqual(["CLM-1", "CLM-3"]);
    expect(await claims({ employeeName: "e-bala" })).toEqual(["CLM-2"]);
    expect(await claims({ employeeName: "weav", amount: ">1000" })).toEqual(["CLM-3"]);
  });

  it("filters dates from, to and between", async () => {
    expect(await claims({ claimDate: "2026-10-15.." })).toEqual(["CLM-2", "CLM-3"]);
    expect(await claims({ claimDate: "..2026-10-15" })).toEqual(["CLM-1", "CLM-2"]);
    expect(await claims({ claimDate: "2026-10-15..2026-10-31" })).toEqual(["CLM-2"]);
  });

  it("ignores columns a list doesn't declare and treats typed text literally", async () => {
    expect(await claims({ businessId: String(otherBusiness) })).toHaveLength(3);
    expect(await claims({ claimNumber: "CLM.*" })).toEqual([]);
    expect(await claims({ amount: "abc" })).toHaveLength(3);
  });

  it("keeps a manager's leave list to their own team whatever is filtered", async () => {
    const { listLeaves, listTeamLeaves, leaveListSchema } = await import("@/lib/hr/leave");
    const p = leaveListSchema.parse({});
    const all = await listLeaves(hr, p, { columns: f({ dates: "2026-10-05..2026-10-05" }) });
    expect(all.items.map((i: Any) => i.leaveNumber).sort()).toEqual(["LV-1", "LV-3"]);
    const team = await listTeamLeaves(manager, p, f({ dates: "2026-10-05..2026-10-05" }));
    expect(team.items.map((i: Any) => i.leaveNumber)).toEqual(["LV-1"]);
    expect((await listTeamLeaves(manager, p, f({ employeeName: "Chitra" }))).total).toBe(0);
    expect((await listTeamLeaves(manager, p, f({ leaveType: "casual", days: "1" }))).items.map((i: Any) => i.leaveNumber)).toEqual(["LV-2"]);
  });

  it("keeps the approval queue to the viewer's scope", async () => {
    const { approvalQueue, queueSchema } = await import("@/lib/approvals/service");
    const raised = async (filters: Record<string, string>) => (await approvalQueue(manager, queueSchema.parse({ scope: "raised" }), false, f(filters))).items.map((i: Any) => i.requestNo).sort();
    expect(await raised({})).toEqual(["APR-1", "APR-3"]);
    expect(await raised({ amount: "<1000" })).toEqual(["APR-1"]);
    expect(await raised({ request: "APR-2" })).toEqual([]);
  });

  it("filters the activity log by person and by record as it is shown", async () => {
    const { listAuditLogs, auditQuerySchema } = await import("@/lib/services/adminService");
    const log = async (filters: Record<string, string>) => (await listAuditLogs(businessId, auditQuerySchema.parse({}), f(filters))).items.map((i) => i.documentType);
    expect(await log({ user: "hema" })).toEqual(["SalesInvoice"]);
    expect(await log({ documentType: "sales invoice" })).toEqual(["SalesInvoice"]);
    expect(await log({ reason: "first" })).toEqual(["SalesInvoice"]);
  });
});
