import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { renderPayslipsPdf, type PayslipPrintData } from "@/lib/hr/payslipPdf";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("payslip-leave-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** The payslip's Leave Details table: opening, credited, availed and balance per month. */
describe("Payslip leave details", () => {
  const businessId = new Types.ObjectId();
  let emp: Types.ObjectId;
  let joiner: Types.ObjectId;

  const table = async (month: number, employeeId: Types.ObjectId) => {
    const { payslipLeaveDetails } = await import("@/lib/hr/payslipLeave");
    return (await payslipLeaveDetails(businessId, 2031, month, [{ employeeId }])).get(String(employeeId))!;
  };

  it("sets up leave types, two employees and some approved leave", async () => {
    const { Employee, LeaveType, LeaveAllocation, LeaveApplication, Attendance, HrGrade, LeaveGroup, GradeLeaveGroup } = await import("@/models/hr");
    const live = { businessId, deletedAt: null, status: "ACTIVE" };
    const add = async (model: { collection: { insertOne: (d: object) => Promise<{ insertedId: unknown }> } }, doc: object) => (await model.collection.insertOne(doc)).insertedId as Types.ObjectId;

    const pto = await add(LeaveType as never, { ...live, code: "PTO", name: "Paid time off", isPaid: true, prorateForJoiners: false });
    const lop = await add(LeaveType as never, { ...live, code: "LOP", name: "Loss of pay", isPaid: false });
    // Leave is credited through the leave group of the employee's grade.
    const grade = await add(HrGrade as never, { ...live, code: "G1", name: "Staff" });
    const group = await add(LeaveGroup as never, { ...live, code: "LG1", name: "Staff", leaveTypes: [{ leaveTypeId: pto, annualQuota: 12 }] });
    await add(GradeLeaveGroup as never, { ...live, gradeId: grade, leaveGroupId: group });
    emp = await add(Employee as never, { ...live, employeeCode: "L1", name: "Asha", dateOfJoining: new Date("2020-01-01"), gradeId: grade });
    joiner = await add(Employee as never, { ...live, employeeCode: "L2", name: "New", dateOfJoining: new Date("2031-03-10"), gradeId: grade });
    await add(LeaveAllocation as never, { businessId, employeeId: emp, leaveTypeId: pto, year: 2031, allocated: 12, carriedForward: 3 });

    const leave = async (typeId: Types.ObjectId, days: [string, string][]) => {
      const app = await add(LeaveApplication as never, { businessId, employeeId: emp, leaveTypeId: typeId, status: "APPROVED", leaveNumber: `L${days[0][0]}`, fromDate: new Date(days[0][0]), toDate: new Date(days[days.length - 1][0]), days: days.length });
      for (const [date, status] of days) await add(Attendance as never, { businessId, employeeId: emp, date: new Date(date), status, leaveApplicationId: app });
    };
    await leave(pto, [["2031-01-06", "LEAVE"], ["2031-01-07", "LEAVE"]]);
    // Runs over two months, with a half day.
    await leave(pto, [["2031-02-28", "LEAVE"], ["2031-03-01", "HALF_DAY"]]);
    await leave(lop, [["2031-03-04", "LEAVE"]]);
  });

  it("credits the year in January and carries the balance forward month by month", async () => {
    expect(await table(1, emp)).toEqual([{ code: "PTO", name: "Paid time off", opening: 3, credited: 12, availed: 2, balance: 13 }]);
    expect(await table(2, emp)).toEqual([{ code: "PTO", name: "Paid time off", opening: 13, credited: 0, availed: 1, balance: 12 }]);
  });

  it("splits a leave across months, counts half days, and lists unpaid leave only when taken", async () => {
    expect(await table(3, emp)).toEqual([
      { code: "LOP", name: "Loss of pay", opening: null, credited: null, availed: 1, balance: null },
      { code: "PTO", name: "Paid time off", opening: 12, credited: 0, availed: 0.5, balance: 11.5 },
    ]);
  });

  it("credits a joiner in the month they joined", async () => {
    expect(await table(3, joiner)).toEqual([{ code: "PTO", name: "Paid time off", opening: 0, credited: 12, availed: 0, balance: 12 }]);
    expect(await table(4, joiner)).toEqual([{ code: "PTO", name: "Paid time off", opening: 12, credited: 0, availed: 0, balance: 12 }]);
  });

  it("draws the table on the PDF, and still prints a payslip without one", async () => {
    const slip: PayslipPrintData = {
      period: "March 2031",
      status: "APPROVED",
      employee: { code: "L1", name: "Asha" },
      daysInMonth: 31,
      payableDays: 30,
      lopDays: 1,
      presentDays: 20,
      paidLeaveDays: 0.5,
      holidays: 1,
      weeklyOffs: 8,
      earnings: [{ code: "BASIC", label: "Basic", amount: "10000" }],
      deductions: [],
      employerContributions: [],
      grossEarnings: "10000",
      reimbursements: "0",
      totalDeductions: "0",
      netPay: "10000",
      netPayInWords: "Ten thousand only",
      business: { name: "Test Co", tradeName: "", address: "" },
    };
    const without = await renderPayslipsPdf([slip], "x");
    const withTable = await renderPayslipsPdf([{ ...slip, leaveDetails: await table(3, emp) }], "x");
    expect(withTable.length).toBeGreaterThan(without.length);
  });
});
