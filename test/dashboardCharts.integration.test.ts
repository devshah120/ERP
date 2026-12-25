import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  await mongoose.connect(replSet.getUri("hr-charts-test"));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const dec = (v: string) => Types.Decimal128.fromString(v);

describe("HR dashboard graphical view", () => {
  const businessId = new Types.ObjectId();
  const otherBusiness = new Types.ObjectId();
  const sales = new Types.ObjectId();
  const ops = new Types.ObjectId();
  const north = new Types.ObjectId();
  const south = new Types.ObjectId();
  const cl = new Types.ObjectId();
  const e1 = new Types.ObjectId(); // sales, north, joined long ago
  const e2 = new Types.ObjectId(); // ops, south, joins 10 Dec
  const e3 = new Types.ObjectId(); // sales, north, leaves 20 Dec
  const ctx = (permissions = ["*"], branchIds: Types.ObjectId[] = []) =>
    ({ userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions, branchIds, warehouseIds: [], products: ["HRMS"] }) as never;

  beforeAll(async () => {
    const { Employee, HrDepartment, LeaveType, LeaveApplication, Attendance, Payslip, ExpenseClaim } = await import("@/models/hr");
    const { Branch } = await import("@/models/Branch");
    await HrDepartment.collection.insertMany([
      { _id: sales, businessId, name: "Sales", deletedAt: null },
      { _id: ops, businessId, name: "Operations", deletedAt: null },
    ]);
    await Branch.collection.insertMany([
      { _id: north, businessId, name: "North", deletedAt: null },
      { _id: south, businessId, name: "South", deletedAt: null },
    ]);
    await LeaveType.collection.insertOne({ _id: cl, businessId, code: "CL", name: "Casual leave" });
    const emp = (id: Types.ObjectId, dept: Types.ObjectId, branch: Types.ObjectId, gender: string, joined: string, exit: string | null) => ({
      _id: id,
      businessId,
      employeeCode: String(id),
      code: String(id),
      departmentId: dept,
      branchId: branch,
      gender,
      employmentType: "FULL_TIME",
      dateOfJoining: day(joined),
      dateOfExit: exit ? day(exit) : null,
      deletedAt: null,
    });
    await Employee.collection.insertMany([
      emp(e1, sales, north, "MALE", "2024-01-01", null),
      emp(e2, ops, south, "FEMALE", "2026-12-10", null),
      emp(e3, sales, north, "", "2025-06-01", "2026-12-20"),
      // Someone in another workspace never shows up.
      { ...emp(new Types.ObjectId(), sales, north, "MALE", "2024-01-01", null), businessId: otherBusiness },
    ]);
    await Attendance.collection.insertMany([
      { businessId, employeeId: e1, date: day("2026-12-01"), status: "PRESENT" },
      { businessId, employeeId: e1, date: day("2026-12-02"), status: "HALF_DAY" },
      { businessId, employeeId: e3, date: day("2026-12-01"), status: "ABSENT" },
      { businessId, employeeId: e2, date: day("2026-12-11"), status: "LEAVE" },
    ]);
    await LeaveApplication.collection.insertMany([
      // Runs into January: only the December days count.
      { businessId, employeeId: e1, leaveTypeId: cl, fromDate: day("2026-12-30"), toDate: day("2027-01-02"), days: 4, status: "APPROVED" },
      { businessId, employeeId: e2, leaveTypeId: cl, fromDate: day("2026-12-11"), toDate: day("2026-12-11"), days: 1, status: "PENDING" },
    ]);
    await Payslip.collection.insertMany([
      { businessId, employeeId: e1, year: 2026, month: 12, status: "APPROVED", grossEarnings: dec("30000.10"), netPay: dec("27000.05") },
      { businessId, employeeId: e2, year: 2026, month: 12, status: "DRAFT", grossEarnings: dec("20000.20"), netPay: dec("18000.10") },
      { businessId, employeeId: e3, year: 2026, month: 12, status: "CANCELLED", grossEarnings: dec("99999"), netPay: dec("99999") },
    ]);
    await ExpenseClaim.collection.insertMany([
      { businessId, employeeId: e1, claimDate: day("2026-12-05"), amount: dec("1200.50"), status: "APPROVED" },
      { businessId, employeeId: e2, claimDate: day("2026-12-12"), amount: dec("300"), status: "PENDING" },
      { businessId, employeeId: e3, claimDate: day("2026-12-06"), amount: dec("50"), status: "CANCELLED" },
    ]);
  });

  it("reads every chart from the same employees over the range", async () => {
    const { hrDashboardCharts, chartFiltersSchema } = await import("@/lib/hr/dashboardCharts");
    const r = await hrDashboardCharts(ctx(), chartFiltersSchema.parse({ from: "2026-12-01", to: "2026-12-31" }));
    expect(r.grain).toBe("day");
    expect(r.buckets).toHaveLength(31);
    expect(r.kpis).toMatchObject({ headcount: 2, joiners: 1, exits: 1, markedDays: 4, approvedLeaveDays: 2, payrollGross: "50000.30", claimsApproved: "1200.50" });
    // 1 present + ½ half day out of 4 marked days.
    expect(r.kpis.attendanceRate).toBe(37.5);
    expect(r.attendance.present[0]).toBe(1);
    expect(r.attendance.absent[0]).toBe(1);
    expect(r.headcount[0]).toBe(2); // e1 and e3 on 1 Dec
    expect(r.headcount[30]).toBe(2); // e1 and e2 on 31 Dec
    expect(r.leaveByType).toEqual([{ name: "Casual leave", approved: 2, pending: 1 }]);
    expect(r.payroll).toEqual([{ key: "2026-12", label: "Dec 26", gross: "50000.30", net: "45000.15", employees: 2 }]);
    expect(r.claims.pending[11]).toBe("300.00");
    expect(r.departments).toEqual([
      { name: "Operations", count: 1 },
      { name: "Sales", count: 1 },
    ]);
    expect(r.options.branches.map((b) => b.name)).toEqual(["North", "South"]);
  });

  it("applies department and gender filters", async () => {
    const { hrDashboardCharts, chartFiltersSchema } = await import("@/lib/hr/dashboardCharts");
    const bySales = await hrDashboardCharts(ctx(), chartFiltersSchema.parse({ from: "2026-12-01", to: "2026-12-31", departmentId: String(sales) }));
    expect(bySales.kpis).toMatchObject({ headcount: 1, joiners: 0, exits: 1, payrollGross: "30000.10" });
    const notSet = await hrDashboardCharts(ctx(), chartFiltersSchema.parse({ from: "2026-12-01", to: "2026-12-31", gender: "NOT_SET" }));
    expect(notSet.kpis).toMatchObject({ headcount: 0, exits: 1, markedDays: 1 });
  });

  it("keeps a branch-restricted user to their branches", async () => {
    const { hrDashboardCharts, chartFiltersSchema } = await import("@/lib/hr/dashboardCharts");
    const r = await hrDashboardCharts(ctx(["hr-dashboard.view"], [south]), chartFiltersSchema.parse({ from: "2026-12-01", to: "2026-12-31" }));
    expect(r.kpis.headcount).toBe(1);
    expect(r.options.branches.map((b) => b.name)).toEqual(["South"]);
    await expect(
      hrDashboardCharts(ctx(["hr-dashboard.view"], [south]), chartFiltersSchema.parse({ from: "2026-12-01", to: "2026-12-31", branchId: String(north) }))
    ).rejects.toMatchObject({ code: "BRANCH_FORBIDDEN" });
  });

  it("draws a year by month and refuses more than two years", async () => {
    const { hrDashboardCharts, chartFiltersSchema } = await import("@/lib/hr/dashboardCharts");
    const r = await hrDashboardCharts(ctx(), chartFiltersSchema.parse({ from: "2026-04-01", to: "2027-03-31" }));
    expect(r.grain).toBe("month");
    expect(r.buckets).toHaveLength(12);
    expect(r.payroll).toHaveLength(12);
    await expect(hrDashboardCharts(ctx(), chartFiltersSchema.parse({ from: "2024-01-01", to: "2026-12-31" }))).rejects.toMatchObject({ code: "RANGE_TOO_LONG" });
  });
});
