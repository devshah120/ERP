import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("hr-statutory-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

describe("Labour incentive, PF text file, salary breakdown and factory forms (real replica set)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  let token: string;
  const emp: Record<string, Types.ObjectId> = {};
  const worker: Record<string, Types.ObjectId> = {};
  const contractor: Record<string, Types.ObjectId> = {};

  /** The report API itself, as the screen calls it. */
  async function report(key: string, qs: string) {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/hr/reports/[report]/route");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    return GET(new NextRequest(`http://localhost/api/hr/reports/${key}?${qs}`, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } }), { params: Promise.resolve({ report: key }) } as Any);
  }
  const data = async (key: string, qs: string): Promise<Any> => (await (await report(key, qs)).json()).data;

  it("sets up a workspace with employees, contract workers and an October 2026 payroll", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const { Employee, HrDepartment, SalaryStructure, Attendance } = await import("@/models/hr");
    const { Contractor, ContractWorker, ContractAttendance } = await import("@/models/contractLabour");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { createRun, createRunSchema } = await import("@/lib/hr/payroll");
    const res = await provisionWorkspace({
      legalName: "Statutory Mills Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@statutory.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products: ["HRMS"],
      plan: "STARTER",
      maxEmployees: 50,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    });
    businessId = new Types.ObjectId(res.businessId);
    const owner = await User.findOne({ businessId }).lean<Any>();
    ctx = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] };
    token = signAccessToken({ sub: String(owner._id), businessId: String(businessId), roleId: String(owner.roleId), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] });

    const weaving = await HrDepartment.create({ businessId, code: "WEAVE", name: "Weaving" });
    const office = await HrDepartment.create({ businessId, code: "OFFICEX", name: "Front Office" });
    const structure = await SalaryStructure.create({ businessId, code: "STAFF", name: "Staff structure", lines: [{ component: "BASIC", calcType: "BALANCE", value: 0 }] });
    const make = async (key: string, extra: Record<string, unknown>) => {
      emp[key] = (await Employee.create({ businessId, name: key, employeeCode: `E-${key.toUpperCase()}`, dateOfJoining: day("2025-01-01"), employmentStatus: "CONFIRMED", pfApplicable: true, ptApplicable: false, ...extra }))._id;
    };
    await make("asha", { departmentId: weaving._id, basic: "18000", hra: "8000", uanNumber: "100000000001", fatherOrSpouseName: "Mohan Rao", currentAddress: "12 Mill Road", dateOfBirth: day("1990-05-05"), salaryStructureId: structure._id });
    await make("bala", { departmentId: weaving._id, basic: "12000", hra: "1000", uanNumber: "100000000002", dateOfBirth: day("1960-01-01") });
    await make("chitra", { departmentId: office._id, basic: "10000", uanNumber: "", salaryStructureId: structure._id });
    await make("dev", { departmentId: office._id, basic: "26000", pfApplicable: false });

    // Asha works 2 hours and 1.5 hours of overtime; Bala is absent for two days.
    await Attendance.create([
      { businessId, employeeId: emp.asha, date: day("2026-10-05"), status: "PRESENT", overtimeMinutes: 120 },
      { businessId, employeeId: emp.asha, date: day("2026-10-09"), status: "PRESENT", overtimeMinutes: 90 },
      { businessId, employeeId: emp.bala, date: day("2026-10-06"), status: "ABSENT" },
      { businessId, employeeId: emp.bala, date: day("2026-10-07"), status: "ABSENT" },
    ]);
    await createRun(ctx, createRunSchema.parse({ year: 2026, month: 10 }));

    contractor.ram = (await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500", overtimeMultiplier: 2 }))._id;
    contractor.shyam = (await Contractor.create({ businessId, contractorCode: "CON-2", name: "Shyam Labour", defaultDailyWage: "400" }))._id;
    const addWorker = async (key: string, days: number, extra: Record<string, unknown> = {}, under = contractor.ram) => {
      worker[key] = (await ContractWorker.create({ businessId, workerCode: `W-${key.toUpperCase()}`, name: key, contractorIds: [under], ...extra }))._id;
      const rows = Array.from({ length: 31 }, (_, i) => ({
        businessId,
        workerId: worker[key],
        contractorId: under,
        date: new Date(Date.UTC(2026, 9, i + 1)),
        status: i < days ? "PRESENT" : "WEEKLY_OFF",
        overtimeMinutes: key === "full" && i === 0 ? 60 : 0,
      }));
      await ContractAttendance.insertMany(rows);
    };
    await addWorker("full", 30, { dailyWage: "600" });
    await addWorker("short", 29);
    await addWorker("other", 31, {}, contractor.shyam);
  });

  it("creates the incentive matrix from its form and adds 1 day's wage for 30 days to the chosen payroll", async () => {
    const { NextRequest } = await import("next/server");
    const { createHandler } = await import("@/lib/resources/handlers");
    const { HR_RESOURCES } = await import("@/lib/resources/hrRegistry");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    const { LabourIncentiveMatrix, LabourIncentive } = await import("@/models/contractLabour");
    const { overtimeReport } = await import("@/lib/hr/contractLabour");
    const api = await import("@/app/api/hr/contract-labour/incentive/route");
    const headers = { "content-type": "application/json", cookie: `${ACCESS_TOKEN_COOKIE}=${token}` };
    const create = (body: Record<string, unknown>) =>
      createHandler(HR_RESOURCES["hr-labour-incentive-matrices"])(new NextRequest("http://localhost/api/masters/hr-labour-incentive-matrices", { method: "POST", body: JSON.stringify(body), headers }));
    const get = async (qs: string) => (await api.GET(new NextRequest(`http://localhost/api/hr/contract-labour/incentive?${qs}`, { headers }), {} as Any)).json() as Promise<Any>;
    const post = async (body: Record<string, unknown>) => (await api.POST(new NextRequest("http://localhost/api/hr/contract-labour/incentive", { method: "POST", body: JSON.stringify(body), headers }), {} as Any)).json() as Promise<Any>;

    // "Next month" payroll, only for Ram Labour.
    await create({ name: "Full month", period: "MONTH", basis: "DAYS", payoutMonth: 13, slabs: [{ minValue: 30, incentiveDays: 1 }], contractorIds: [String(contractor.ram)] });
    const matrix = await LabourIncentiveMatrix.findOne({ businessId }).lean<Any>();
    expect(matrix.code).toMatch(/^LIM-/);
    const q = { matrixId: String(matrix._id), year: 2026, month: 10 };
    const qs = new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();

    const { data: preview } = await get(qs);
    expect(preview.payout.label).toBe("November 2026");
    expect(preview.rows.map((r: Any) => [r.name, r.daysCounted, r.incentiveDays, r.amount])).toEqual([
      ["full", 30, 1, "600.00"],
      ["short", 29, 0, "0.00"],
    ]);

    // Added to November, then moved to October: never in both.
    expect((await post(q)).data).toMatchObject({ added: 1, payout: "November 2026", amount: "600.00" });
    const nov = await overtimeReport(ctx, 2026, 11);
    expect(nov.rows).toHaveLength(1);
    expect(nov.rows[0]).toMatchObject({ name: "full", wages: "0.00", incentiveDays: "1", incentiveAmount: "600.00", total: "600.00" });
    expect((await post({ ...q, payYear: 2026, payMonth: 10 })).data).toMatchObject({ added: 1, payout: "October 2026" });
    expect((await overtimeReport(ctx, 2026, 11)).rows).toHaveLength(0);
    const oct = await overtimeReport(ctx, 2026, 10);
    const full = oct.rows.find((r) => r.name === "full")!;
    // 30 × 600 wages + 1 hour at 600 ÷ 9 × 2 + 600 incentive.
    expect(full).toMatchObject({ wages: "18000.00", overtimeAmount: "133.33", incentiveAmount: "600.00", total: "18733.33" });
    expect(oct.rows.find((r) => r.name === "short")).toMatchObject({ wages: "14500.00", incentiveAmount: "0.00", total: "14500.00" });
    expect(oct.totals.incentiveAmount).toBe("600.00");
    expect(oct.contractorTotals.find((c) => c.contractor === "Ram Labour")).toMatchObject({ incentiveAmount: "600.00", total: "33233.33" });

    // Not before the days were worked, and removing takes it out again.
    await expect(get(`${qs}&payYear=2026&payMonth=9`)).resolves.toMatchObject({ success: false });
    expect((await post({ ...q, remove: true })).data).toMatchObject({ added: 0, removed: 1 });
    expect(await LabourIncentive.countDocuments({ businessId })).toBe(0);
    expect((await post({ ...q, remove: true })).success).toBe(false);
  });

  it("holds the incentive for approval when a scheme asks for it", async () => {
    const { saveScheme, schemeInputSchema, requestForAction } = await import("@/lib/approvals/service");
    const { actOnApproval } = await import("@/lib/approvals/adapters");
    const { postLabourIncentive, labourIncentivePostSchema } = await import("@/lib/hr/labourIncentive");
    const { LabourIncentiveMatrix, LabourIncentive } = await import("@/models/contractLabour");
    const { User } = await import("@/models/User");
    const approver = await User.create({ businessId, name: "Approver", username: "approver", email: "approver@statutory.test", passwordHash: "x", roleId: ctx.roleId, status: "ACTIVE" });
    await saveScheme(ctx, "hr-labour-incentive", schemeInputSchema.parse({ approvalRequired: true, stages: [{ approverType: "SPECIFIC_USER", userId: String(approver._id) }] }));
    const matrix = await LabourIncentiveMatrix.findOne({ businessId }).lean<Any>();
    const held = (await postLabourIncentive(ctx, labourIncentivePostSchema.parse({ matrixId: String(matrix._id), year: 2026, month: 10 }))) as Any;
    expect(held.pendingApproval).toBe(true);
    expect(await LabourIncentive.countDocuments({ businessId })).toBe(0);
    const who = { ...ctx, userId: approver._id, permissions: ["hr-self.view"] };
    await actOnApproval(who, await requestForAction(who, held.approvalId), "approve", "ok");
    expect(await LabourIncentive.findOne({ businessId }).lean<Any>()).toMatchObject({ payYear: 2026, payMonth: 11, incentiveDays: 1 });
    await saveScheme(ctx, "hr-labour-incentive", schemeInputSchema.parse({ approvalRequired: false, stages: [] }));
  });

  it("gives the PF text file, refusing members the portal would reject", async () => {
    const { Employee } = await import("@/models/hr");
    const { updateSettings } = await import("@/lib/settings/service");
    const statement = await data("pf-statement", "year=2026&month=10");
    expect(statement.ecr).toEqual({ ready: 2, failing: 1 });
    expect(statement.rows.find((r: Any) => r.name === "CHITRA").problem).toBe("UAN missing");
    const text = statement.issues.map((i: Any) => `${i.level}: ${i.message}`).join("\n");
    expect(text).toMatch(/error: UAN missing: CHITRA/);
    expect(text).toMatch(/warning: .*still a draft/);
    // Asha's basic of 18,000 is cut to 15,000 by PF Settings, below the new statutory ceiling.
    expect(text).toMatch(/warning: 1 employee\(s\) have an earned basic above the ₹15000 ceiling/);

    const refused = await report("pf-statement", "year=2026&month=10&format=txt");
    expect(refused.status).toBe(400);
    const skipped = await report("pf-statement", "year=2026&month=10&format=txt&skip=1");
    expect(skipped.headers.get("content-disposition")).toContain('filename="ECR202610.txt"');
    // Bala is over 58 (no EPS) and lost two of 31 days: 12,000 × 29/31 = 11,225.81 → 1,347 (12%).
    expect(await skipped.text()).toBe(
      ["100000000001#~#ASHA#~#26000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#0#~#0", "100000000002#~#BALA#~#12161#~#11226#~#0#~#11226#~#1347#~#0#~#1347#~#2#~#0", ""].join("\r\n")
    );

    await Employee.updateOne({ _id: emp.chitra }, { uanNumber: "100000000001" });
    expect((await data("pf-statement", "year=2026&month=10")).rows.filter((r: Any) => r.problem === "UAN used by more than one employee")).toHaveLength(2);
    await Employee.updateOne({ _id: emp.chitra }, { uanNumber: "100000000003" });
    expect((await (await report("pf-statement", "year=2026&month=10&format=txt")).text()).split("\r\n")).toHaveLength(4);

    // With the ceiling raised, a new draft deducts on the whole 18,000.
    await updateSettings(ctx.businessId, ctx.userId, "hr-pf-settings", { wageCeiling: 25000 });
    const { createRun, createRunSchema } = await import("@/lib/hr/payroll");
    await createRun(ctx, createRunSchema.parse({ year: 2026, month: 11 }));
    const nov = await data("pf-statement", "year=2026&month=11");
    expect(nov.rows.find((r: Any) => r.name === "ASHA")).toMatchObject({ epfWages: "18000", eeShare: "2160", epsShare: "1499", erShare: "661" });
    expect(nov.issues.some((i: Any) => /PF Settings/.test(i.message))).toBe(false);
  });

  it("breaks the salary down by department and by salary structure", async () => {
    const dept = await data("salary-breakdown", "year=2026&month=10&groupBy=DEPARTMENT&detail=0");
    expect(dept.rows.map((r: Any) => [r.group, r.employees])).toEqual([["Front Office", 2], ["Weaving", 2]]);
    const weaving = dept.rows[1];
    expect(weaving).toMatchObject({ e_BASIC: "29225.81", e_HRA: "8935.48", gross: "38161.29", d_PF: "3147.00", c_PF_ER: "3147.00", net: "35014.29", cost: "41308.29" });
    expect(dept.columns.find((c: Any) => c.key === "e_HRA").label).toBe("House rent allowance");
    expect(dept.totals.employees).toBe("4");

    const structure = await data("salary-breakdown", "year=2026&month=10&groupBy=STRUCTURE&detail=1");
    expect(structure.rows.map((r: Any) => [r.group, r.name])).toEqual([
      ["Staff structure", "asha"],
      ["Staff structure", "chitra"],
      ["Staff structure: total", "2 employees"],
      ["No structure (typed by hand)", "bala"],
      ["No structure (typed by hand)", "dev"],
      ["No structure (typed by hand): total", "2 employees"],
    ]);
    expect(structure.rows[2]).toMatchObject({ gross: "36000.00", _bold: true });
    expect(structure.totals.gross).toBe(dept.totals.gross);
    expect((await report("salary-breakdown", "year=2026&month=10&groupBy=STRUCTURE&detail=1&format=xlsx")).status).toBe(200);
  });

  it("fills Forms 10, 12, 15 and 16", async () => {
    const { LeaveType, LeaveAllocation, LeaveApplication } = await import("@/models/hr");
    const { applyLeave, approveLeave } = await import("@/lib/hr/leave");

    const f10 = await data("form-10", "year=2026&month=10");
    // Gross 26,000 ÷ 26 ÷ 9 hours = 111.11; double 222.22; 3.5 hours.
    expect(f10.rows[0]).toMatchObject({ name: "asha", engaged: "Direct", dates: "05/10 (2h), 09/10 (1.5h)", totalHours: "3.5", normalRate: "111.11", overtimeRate: "222.22", overtimeEarnings: "777.77", normalEarnings: "26000.00" });
    expect(f10.rows[1]).toMatchObject({ name: "full", engaged: "Ram Labour", overtimeEarnings: "133.33", normalEarnings: "18000.00" });
    expect(f10.rows).toHaveLength(2);

    const f12 = await data("form-12", "");
    expect(f12.rows).toHaveLength(7);
    expect(f12.rows[0]).toMatchObject({ sr: 1, name: "asha", father: "Mohan Rao", address: "12 Mill Road", remarks: "" });
    expect(f12.rows.find((r: Any) => r.name === "full")).toMatchObject({ engaged: "Ram Labour", remarks: expect.stringContaining("Date of birth missing") });
    expect(f12.rows.find((r: Any) => r.name === "full").remarks).toContain("Through Ram Labour");
    expect(f12.columns.map((c: Any) => c.key)).toEqual(["sr", "code", "name", "father", "dateOfBirth", "age", "gender", "work", "skill", "relay", "weeklyRest", "dateOfJoining", "statutory", "card", "remarks"]);

    const el = await LeaveType.findOne({ businessId, code: "EL" }).lean<Any>();
    await LeaveAllocation.create({ businessId, employeeId: emp.dev, leaveTypeId: el._id, year: 2025, allocated: 15, carriedForward: 4 });
    const a = (await applyLeave(ctx, { employeeId: String(emp.dev), leaveTypeId: String(el._id), fromDate: "2025-12-02", toDate: "2025-12-04", halfDay: false, reason: "" }, { self: false })) as Any;
    await approveLeave(ctx, a.id, "");
    const taken = await LeaveApplication.findOne({ businessId, employeeId: emp.dev }).lean<Any>();

    const f15 = await data("form-15", "year=2025");
    const dev = f15.rows.find((r: Any) => r.name === "dev");
    // 26,000 ÷ 26 = 1,000 a day.
    expect(dev).toMatchObject({ opening: 4, earned: 15, leaveEnjoyed: 3, balance: 16, leaveDates: "02/12–04/12 (3)", dailyRate: "1000.00", leaveWages: "3000.00" });
    expect(dev.remarks).toContain(`By law ${dev.statutory} day(s)`);
    expect(dev.statutory).toBe(Math.round(dev.daysWorked / 20));

    const book = await data("form-16-leave-book", `year=2025&employeeId=${emp.dev}`);
    expect(book.people).toHaveLength(4);
    expect(book.rows.map((r: Any) => [r.particulars.split(" (")[0], r.balance])).toEqual([
      ["Balance from last year", "4"],
      ["Leave earned in 2025", "19"],
      ["Leave taken", "16"],
      ["Balance", 16],
    ]);
    expect(book.rows[2].particulars).toContain(taken.leaveNumber);
    expect((await report("form-15", "year=2100")).status).toBe(400);

    // Each form has its own permission.
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const keep = token;
    token = signAccessToken({ sub: String(ctx.userId), businessId: String(businessId), roleId: String(ctx.roleId), permissions: ["hr-report-form-12.view"], branchIds: [], warehouseIds: [], products: ["HRMS"] });
    expect((await report("form-12", "")).status).toBe(200);
    expect((await report("form-15", "year=2025")).status).toBe(403);
    token = keep;
  });
});
