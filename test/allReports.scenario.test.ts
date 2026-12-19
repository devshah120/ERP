import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { writeFileSync } from "node:fs";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("hr-all-reports-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

/**
 * One workspace with an entry for every HR and compliance report, then every report run
 * (screen JSON, Excel and register PDF) and its columns checked for values.
 */
describe("every HR report has data and fills its columns (real replica set)", () => {
  let businessId: Types.ObjectId;
  let token: string;
  const emp: Record<string, Types.ObjectId> = {};
  const seedProblems: string[] = [];

  async function call(key: string, qs: string) {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/hr/reports/[report]/route");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    return GET(new NextRequest(`http://localhost/api/hr/reports/${key}?${qs}`, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } }), { params: Promise.resolve({ report: key }) } as Any);
  }
  const step = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      seedProblems.push(`${label}: ${(e as Error).message}`);
    }
  };

  it("seeds a full workspace", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const hr = await import("@/models/hr");
    const { HrFine } = await import("@/models/fines");
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { createRun, createRunSchema, approveRun, markRunPaid } = await import("@/lib/hr/payroll");
    const { createLoan, loanCreateSchema } = await import("@/lib/hr/money");
    const { saveVariables, saveSchema } = await import("@/lib/hr/variables");
    const { applyLeave, applyLeaveSchema, approveLeave } = await import("@/lib/hr/leave");
    const { recordChange, changeSchema } = await import("@/lib/hr/history");
    const { postOvertime } = await import("@/lib/hr/overtime");
    const res = await provisionWorkspace({
      legalName: "All Reports Textiles Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@allreports.test",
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
    const ctx: Any = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] };
    token = signAccessToken({ sub: String(owner._id), businessId: String(businessId), roleId: String(owner.roleId), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] });

    const prod = await hr.HrDepartment.create({ businessId, code: "PROD", name: "Production" });
    const office = await hr.HrDepartment.create({ businessId, code: "OFF", name: "Office" });
    const operator = await hr.Designation.create({ businessId, code: "OPR", name: "Operator" });
    const accountant = await hr.Designation.create({ businessId, code: "ACC", name: "Accountant" });
    const cl = (await hr.LeaveType.findOne({ businessId, code: "CL" })) ?? (await hr.LeaveType.create({ businessId, code: "CL", name: "Casual Leave", annualQuota: 12, isPaid: true }));
    const sl = (await hr.LeaveType.findOne({ businessId, code: "SL" })) ?? (await hr.LeaveType.create({ businessId, code: "SL", name: "Sick Leave", annualQuota: 6, isPaid: true }));
    const el = (await hr.LeaveType.findOne({ businessId, code: "EL" })) ?? (await hr.LeaveType.create({ businessId, code: "EL", name: "Earned Leave", annualQuota: 15, isPaid: true, carryForward: true }));
    const group = await hr.LeaveGroup.create({ businessId, code: "STD", name: "Standard", leaveTypes: [{ leaveTypeId: cl._id, annualQuota: 12 }, { leaveTypeId: sl._id, annualQuota: 6 }, { leaveTypeId: el._id, annualQuota: 15 }] });
    const grade = await hr.HrGrade.create({ businessId, code: "G1", name: "Skilled" });
    await hr.GradeLeaveGroup.create({ businessId, gradeId: grade._id, leaveGroupId: group._id });
    const shift = (await hr.Shift.findOne({ businessId, isDefault: true })) ?? (await hr.Shift.create({ businessId, name: "General", startTime: "09:00", endTime: "18:00", weeklyOff1: "SUNDAY", isDefault: true }));
    await hr.Holiday.create({ businessId, name: "Gandhi Jayanti", date: day("2026-10-02"), type: "PUBLIC" }).catch((e: Error) => seedProblems.push(`holiday: ${e.message}`));
    const otSetting = await hr.OvertimeSetting.create({ businessId, name: "Double OT", rateMultiplier: "2", weeklyOffAsOt: true });
    await hr.PtSlab.create([
      { businessId, state: "Gujarat", minGross: "0", maxGross: "11999", amount: "0", februaryAmount: "0" },
      { businessId, state: "Gujarat", minGross: "12000", maxGross: "0", amount: "200", februaryAmount: "200" },
    ]);

    const common = { dateOfJoining: day("2020-01-01"), employmentStatus: "CONFIRMED", pfApplicable: true, gradeId: grade._id, shiftId: shift._id, salaryPaymentMode: "BANK" };
    const make = async (key: string, extra: Record<string, unknown>) => {
      emp[key] = (await hr.Employee.create({ businessId, name: key[0].toUpperCase() + key.slice(1) + " Test", employeeCode: `E-${key.toUpperCase()}`, ...common, ...extra }))._id;
    };
    const full = (n: number) => ({
      fatherOrSpouseName: `Father ${n}`,
      currentAddress: `${n} Mill Road, Surat`,
      permanentAddress: `${n} Village Road`,
      phone: `98250000${n}0`,
      aadhaarNumber: `12341234123${n}`,
      panNumber: `ABCPA123${n}K`,
      uanNumber: `10000000001${n}`,
      pfNumber: `GJSUR00123450000${n}`,
      bankName: "HDFC Bank",
      bankAccountNumber: `5010000000${n}`,
      ifscCode: "HDFC0001234",
      nomineeName: `Nominee ${n}`,
      nomineeRelation: "Spouse",
      nomineeDateOfBirth: day("1990-01-01"),
      nomineeAddress: "Surat",
      maritalStatus: "MARRIED",
    });
    // Asha: ESI member, bonus, PF loan, OT, leave, asset still with her, birthday in October.
    await make("asha", { ...full(1), gender: "FEMALE", dateOfBirth: day("1992-10-15"), departmentId: prod._id, designationId: operator._id, basic: "12000", hra: "3000", esiApplicable: true, esiNumber: "3100000001", bonusApplicable: true, loanApplicable: true, otApplicable: true, otSettingId: otSetting._id });
    // Bala: well paid, TDS, tax declaration, increment from October.
    await make("bala", { ...full(2), gender: "MALE", dateOfBirth: day("1980-03-03"), departmentId: office._id, designationId: accountant._id, basic: "60000", hra: "30000", specialAllowance: "20000", monthlyTds: "8000" });
    // Chitra: joined in October 2026, no UAN yet.
    await make("chitra", { gender: "FEMALE", fatherOrSpouseName: "Father 3", dateOfBirth: day("2000-07-07"), departmentId: prod._id, designationId: operator._id, basic: "11000", dateOfJoining: day("2026-10-10"), employmentStatus: "PROBATION", esiApplicable: true, esiNumber: "3100000003", bankAccountNumber: "501000000003", ifscCode: "SBIN0000001" });
    // Dev: resigned on 20 October 2026.
    await make("dev", { ...full(4), gender: "MALE", dateOfBirth: day("1985-01-01"), departmentId: prod._id, designationId: operator._id, basic: "14000", dateOfJoining: day("2019-06-01"), dateOfExit: day("2026-10-20"), employmentStatus: "RESIGNED", exitReason: "Better offer" });
    // Kiran: a salary advance and a fine.
    await make("kiran", { ...full(5), gender: "MALE", dateOfBirth: day("1995-10-25"), departmentId: prod._id, designationId: operator._id, basic: "13000", hra: "2000", advanceApplicable: true, bonusApplicable: true });
    // Ravi: damage deduction and a lost asset.
    await make("ravi", { ...full(6), gender: "MALE", dateOfBirth: day("1993-05-05"), departmentId: office._id, designationId: accountant._id, basic: "20000", hra: "5000" });

    await step("tax declaration", () => hr.TaxDeclaration.create({ businessId, code: "ITD-1", employeeId: emp.bala, financialYear: 2026, regime: "OLD", rentPaid: "300000", sec80C: "150000", sec80D: "25000" }));
    await step("PF loan", () => createLoan(ctx, loanCreateSchema.parse({ employeeId: String(emp.asha), loanType: "PF_LOAN", issueDate: "2026-08-15", amount: "20000", emiAmount: "2000", startMonth: 9, startYear: 2026, reason: "Medical" })));
    await step("advance", () => createLoan(ctx, loanCreateSchema.parse({ employeeId: String(emp.kiran), loanType: "ADVANCE", issueDate: "2026-08-20", amount: "6000", emiAmount: "2000", startMonth: 9, startYear: 2026, reason: "Festival" })));
    await step("increment", () => recordChange(ctx, String(emp.bala), changeSchema.parse({ changeType: "SALARY_REVISION", effectiveDate: "2026-10-01", reason: "Annual increment", changes: { basic: "66000" } }), { approved: true }));

    // Assets: a laptop still with Asha, a phone Ravi lost.
    await step("assets", async () => {
      const laptop = await hr.HrAsset.create({ businessId, assetTag: "LAP-1", name: "Laptop", category: "IT", serialNumber: "SN1", employeeId: emp.asha, assignedDate: day("2026-06-01"), assetStatus: "ALLOCATED", value: "55000" });
      const phone = await hr.HrAsset.create({ businessId, assetTag: "PH-1", name: "Phone", category: "IT", serialNumber: "SN2", assetStatus: "LOST", value: "15000" });
      await hr.AssetAllocation.create({ businessId, allocationNumber: "AAL-1", assetId: laptop._id, employeeId: emp.asha, allocatedOn: day("2026-06-01"), status: "ALLOCATED", issueNotes: "New joiner kit" });
      await hr.AssetAllocation.create({ businessId, allocationNumber: "AAL-2", assetId: phone._id, employeeId: emp.ravi, allocatedOn: day("2026-04-05"), status: "RETURNED", returnedOn: day("2026-10-12"), outcome: "LOST", recoveryAmount: "15000", returnNotes: "Lost on site" });
    });
    await step("fines", async () => {
      await HrFine.create({ businessId, code: "FIN-1", type: "FINE", employeeId: emp.kiran, offenceDate: day("2026-10-03"), particulars: "Late to the machine thrice", showCauseGiven: true, showCauseDate: day("2026-10-04"), heardInPresenceOf: "Supervisor Rao", wageYear: 2026, wageMonth: 10, amount: "300", realisedOn: day("2026-11-05") });
      await HrFine.create({ businessId, code: "FIN-2", type: "DAMAGE_LOSS", employeeId: emp.ravi, offenceDate: day("2026-10-08"), particulars: "Broke a weighing scale", showCauseGiven: true, showCauseDate: day("2026-10-09"), heardInPresenceOf: "Manager Shah", wageYear: 2026, wageMonth: 10, amount: "3000", instalments: 2 });
    });
    await step("contract labour", async () => {
      const ram = await Contractor.create({ businessId, contractorCode: "CON-1", name: "Ram Labour", defaultDailyWage: "500" });
      await ContractWorker.create({ businessId, workerCode: "W-1", name: "Mohan Worker", fatherName: "Shiv", gender: "MALE", dateOfBirth: day("1990-01-01"), contractorIds: [ram._id] });
    });
    await step("incentive matrix", () => hr.IncentiveMatrix.create({ businessId, code: "INC-1", name: "Full attendance", period: "CALENDAR_YEAR", basis: "DAYS", slabs: [{ minValue: 20, incentiveDays: 2 }] }));

    // September and October attendance: OT for Asha (and a Sunday worked), two absences for Bala, CL for Asha.
    await step("attendance", () =>
      hr.Attendance.create([
        { businessId, employeeId: emp.asha, date: day("2026-10-04"), status: "PRESENT", checkIn: new Date("2026-10-04T03:30:00Z"), checkOut: new Date("2026-10-04T11:30:00Z"), workedMinutes: 480, overtimeMinutes: 480 },
        { businessId, employeeId: emp.asha, date: day("2026-10-05"), status: "PRESENT", checkIn: new Date("2026-10-05T03:30:00Z"), checkOut: new Date("2026-10-05T14:30:00Z"), workedMinutes: 600, overtimeMinutes: 120 },
        { businessId, employeeId: emp.asha, date: day("2026-10-06"), status: "PRESENT", checkIn: new Date("2026-10-06T03:30:00Z"), checkOut: new Date("2026-10-06T14:00:00Z"), workedMinutes: 570, overtimeMinutes: 90 },
        { businessId, employeeId: emp.bala, date: day("2026-10-07"), status: "ABSENT" },
        { businessId, employeeId: emp.bala, date: day("2026-10-08"), status: "ABSENT" },
        { businessId, employeeId: emp.ravi, date: day("2026-09-10"), status: "HALF_DAY" },
      ])
    );
    await step("leave", async () => {
      const r: Any = await applyLeave(ctx, applyLeaveSchema.parse({ employeeId: String(emp.asha), leaveTypeId: String(cl._id), fromDate: "2026-10-12", toDate: "2026-10-13", reason: "Family function" }), { self: false });
      const id = String(r?._id ?? r?.id ?? r?.leave?._id ?? (await hr.LeaveApplication.findOne({ businessId, employeeId: emp.asha }).lean<Any>())?._id);
      await approveLeave(ctx, id, "ok");
      const r2: Any = await applyLeave(ctx, applyLeaveSchema.parse({ employeeId: String(emp.asha), leaveTypeId: String(el._id), fromDate: "2026-10-19", toDate: "2026-10-21", reason: "Holiday trip" }), { self: false });
      await approveLeave(ctx, String(r2?._id ?? (await hr.LeaveApplication.findOne({ businessId, employeeId: emp.asha, leaveTypeId: el._id }).lean<Any>())?._id), "ok");
    });
    await step("overtime posting", () => postOvertime(ctx, { year: 2026, month: 10 }, { approved: true }));
    await step("bonus variable", async () => {
      const puja = await hr.PayComponent.create({ businessId, code: "PUJA", name: "Puja Bonus", kind: "EARNING" });
      const bonus = (await hr.PayComponent.findOne({ businessId, code: "BONUS" })) ?? (await hr.PayComponent.create({ businessId, code: "BONUS", name: "Annual Bonus", kind: "EARNING" }));
      await saveVariables(ctx, saveSchema.parse({ year: 2026, month: 10, rows: [{ employeeId: String(emp.asha), amounts: { [String(puja._id)]: "1500" } }, { employeeId: String(emp.kiran), amounts: { [String(bonus._id)]: "1000" } }] }), { approved: true });
    });

    for (const month of [9, 10]) {
      await step(`payroll ${month}`, async () => {
        await createRun(ctx, createRunSchema.parse({ year: 2026, month }));
        const run = await hr.PayrollRun.findOne({ businessId, year: 2026, month }).lean<Any>();
        await approveRun(ctx, String(run._id), { payUnmarkedAsPresent: true });
        await markRunPaid(ctx, String(run._id), { paidOn: month === 9 ? "2026-10-05" : "2026-11-05", reference: `NEFT-${month}` }, { approved: true });
      });
    }
    expect(seedProblems).toEqual([]);
  }, 300_000);

  it("runs every report and checks its columns", async () => {
    const { HR_REPORTS } = await import("@/lib/hr/reportCatalog");
    const perPerson: Record<string, string> = { "form-16-leave-book": "asha", "pf-ledger": "asha", "tax-calculation-sheet": "bala" };
    const qsFor = (needs: string) => (needs === "month" ? "year=2026&month=10" : needs === "year" ? "year=2026" : needs === "period" || needs === "fy" ? "year=2026&fy=1" : "");
    const out: Any[] = [];
    for (const r of HR_REPORTS as readonly Any[]) {
      let qs = qsFor(r.needs);
      if (perPerson[r.key]) qs += `&employeeId=${emp[perPerson[r.key]]}`;
      const entry: Any = { key: r.key, needs: r.needs };
      try {
        const res = await call(r.key, qs);
        const body = await res.json();
        entry.status = res.status;
        if (res.status !== 200) entry.error = JSON.stringify(body).slice(0, 300);
        else {
          const d = body.data;
          const rows = (d.rows ?? []).filter((x: Any) => !x._bold);
          entry.rows = rows.length;
          entry.columns = d.columns.length;
          entry.blank = d.columns.filter((c: Any) => rows.length && rows.every((x: Any) => x[c.key] === null || x[c.key] === undefined || x[c.key] === "")).map((c: Any) => c.key);
          entry.issues = (d.issues ?? []).map((i: Any) => `${i.level}: ${i.message}`).slice(0, 4);
          entry.sample = rows[0];
          entry.all = d.rows;
          entry.summary = d.summary;
        }
        const pdf = await call(r.key, `${qs}&format=pdf`);
        entry.pdf = pdf.status === 200 && Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString() === "%PDF-" ? "ok" : `fail ${pdf.status}`;
        const xlsx = await call(r.key, `${qs}&format=xlsx`);
        entry.xlsx = xlsx.status === 200 ? "ok" : `fail ${xlsx.status}`;
      } catch (e) {
        entry.error = (e as Error).stack?.slice(0, 400);
      }
      out.push(entry);
    }
    const file = process.env.REPORT_OUT;
    if (file) writeFileSync(file, JSON.stringify({ seedProblems, reports: out }, null, 2));
    expect(out.filter((e) => e.status !== 200 || e.pdf !== "ok" || e.xlsx !== "ok").map((e) => `${e.key} ${e.error ?? ""}`)).toEqual([]);
    // Every report finds the seeded entries.
    expect(out.filter((e) => !e.rows).map((e) => e.key)).toEqual([]);
    const rows = (key: string) => out.find((e) => e.key === key).all as Any[];
    const of = (key: string, code: string) => rows(key).find((r) => (r.employeeCode ?? r.code) === code);
    // Overtime reaches the payslip, Form 10 and the registers.
    expect(of("overtime-register", "E-ASHA")).toMatchObject({ amount: "1021.51", posted: "Yes" });
    expect(of("form-10", "E-ASHA")).toMatchObject({ paidInPayroll: "1021.51", paidOn: "2026-11-05" });
    expect(of("wages-register", "E-ASHA").overtime).toBe("1021.51");
    // Earned leave on the leave book and Form 15; casual leave stays off them.
    expect(rows("form-16-leave-book").find((r) => r.fromDate)).toMatchObject({ fromDate: "2026-10-19", enjoyed: 3, balance: "12" });
    expect(of("form-15", "E-ASHA")).toMatchObject({ earned: 15, leaveEnjoyed: 3, balance: 12 });
    // Bonus: puja set off, statutory bonus paid with its date.
    expect(of("bonus-register", "E-ASHA")).toMatchObject({ puja: "1500.00", netPayable: "0.00" });
    expect(of("bonus-register", "E-KIRAN")).toMatchObject({ paid: "1000.00", paidOn: "05-11-2026 by bank", balance: "166.00" });
    expect(of("pf-coverage", "E-CHITRA").reason).toContain("UAN to be generated");
    expect(of("increment-report", "E-BALA")).toMatchObject({ oldGross: "110000.00", newGross: "116000.00" });
    expect(rows("join-left-report").map((r) => [r.kind, r.employeeCode])).toEqual([["Joined", "E-CHITRA"], ["Left", "E-DEV"]]);
    expect(rows("form-12").find((r) => r.code === "W-1").engaged).toBe("Ram Labour");
    // No broken values anywhere.
    const bad = /NaN|undefined|Invalid Date|\[object/;
    expect(out.flatMap((e) => (e.all ?? []).flatMap((r: Any) => Object.entries(r).filter(([, v]) => (typeof v === "string" && bad.test(v)) || (typeof v === "number" && !Number.isFinite(v))).map(([k, v]) => `${e.key}.${k}=${v}`)))).toEqual([]);
  }, 600_000);
});
