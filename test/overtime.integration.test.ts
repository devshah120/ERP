import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import Decimal from "decimal.js";
import { overtimeMinutes, overtimePay, hoursText, type OtDay, type OtRule } from "@/lib/hr/overtime";
import { toDay } from "@/lib/hr/calendar";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

const NINE_HOURS = 540;
const rule = (over: Partial<OtRule> = {}): OtRule => ({ minMinutes: 0, weeklyOffAsOt: false, holidayAsOt: false, ...over });
const work = (workedMinutes: number): OtDay => ({ kind: "WORKING", workedMinutes });
const off = (workedMinutes: number): OtDay => ({ kind: "WEEKLY_OFF", workedMinutes });
const holiday = (workedMinutes: number): OtDay => ({ kind: "HOLIDAY", workedMinutes });

describe("Overtime: the rules on their own", () => {
  it("daily method counts each day's time past the shift hours", () => {
    const r = overtimeMinutes("DAILY", rule(), NINE_HOURS, [work(630), work(540), work(570), work(480), work(0)]);
    expect(r.perDay).toEqual([90, 0, 30, 0, 0]);
    expect(r.total).toBe(120);
  });

  it("the minimum keeps small overtime out, and then counts all of what reaches it", () => {
    const r = overtimeMinutes("DAILY", rule({ minMinutes: 45 }), NINE_HOURS, [work(630), work(570), work(585)]);
    expect(r.perDay).toEqual([90, 0, 45]); // 30 is below 45; 45 reaches it and counts in full
    expect(r.total).toBe(135);
  });

  it("weekly offs and holidays count wholly as overtime only when the setting says so", () => {
    const days = [work(540), off(300), holiday(200)];
    expect(overtimeMinutes("DAILY", rule(), NINE_HOURS, days).total).toBe(0);
    expect(overtimeMinutes("DAILY", rule({ weeklyOffAsOt: true }), NINE_HOURS, days).total).toBe(300);
    expect(overtimeMinutes("DAILY", rule({ holidayAsOt: true }), NINE_HOURS, days).total).toBe(200);
    expect(overtimeMinutes("DAILY", rule({ weeklyOffAsOt: true, holidayAsOt: true }), NINE_HOURS, days).total).toBe(500);
    // The minimum applies to those days too.
    expect(overtimeMinutes("DAILY", rule({ weeklyOffAsOt: true, minMinutes: 400 }), NINE_HOURS, days).total).toBe(0);
  });

  it("summary method sets short days against long ones across the month", () => {
    // +90, -60, +0: the month is 30 minutes over, not 90.
    expect(overtimeMinutes("SUMMARY", rule(), NINE_HOURS, [work(630), work(480), work(540)]).total).toBe(30);
    // Short days can't make it negative.
    expect(overtimeMinutes("SUMMARY", rule(), NINE_HOURS, [work(480), work(480)]).total).toBe(0);
    // Days with nothing punched don't count as short.
    expect(overtimeMinutes("SUMMARY", rule(), NINE_HOURS, [work(630), work(0), work(0)]).total).toBe(90);
    // The minimum is checked on the month's total.
    expect(overtimeMinutes("SUMMARY", rule({ minMinutes: 100 }), NINE_HOURS, [work(630), work(600)]).total).toBe(150);
    expect(overtimeMinutes("SUMMARY", rule({ minMinutes: 200 }), NINE_HOURS, [work(630), work(600)]).total).toBe(0);
    // Off and holiday work is added on top when the setting counts it.
    expect(overtimeMinutes("SUMMARY", rule({ weeklyOffAsOt: true }), NINE_HOURS, [work(630), off(300)]).total).toBe(390);
  });

  it("prices overtime in hours × hourly rate × multiplier, to the paisa", () => {
    expect(overtimePay(90, new Decimal(100), new Decimal(1.5)).toFixed(2)).toBe("225.00");
    expect(overtimePay(0, new Decimal(100), new Decimal(2)).toFixed(2)).toBe("0.00");
    // 20 minutes at 107.526881… × 2 = 71.68, rounded half up.
    expect(overtimePay(20, new Decimal(30000).dividedBy(31).dividedBy(9), new Decimal(2)).toFixed(2)).toBe("71.68");
    expect(hoursText(150)).toBe("2:30");
    expect(hoursText(5)).toBe("0:05");
  });
});

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("overtime-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

describe("Overtime: worked out from attendance and posted to payroll", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let settingId: Types.ObjectId;
  const emp: Record<string, Types.ObjectId> = {};
  const YEAR = 2031;
  const MONTH = 3; // 31 days. 2 March 2031 is a Sunday (the default weekly off).

  const attend = async (employeeId: Types.ObjectId, key: string, workedMinutes: number) => {
    const { Attendance } = await import("@/models/hr");
    await Attendance.updateOne({ businessId, employeeId, date: toDay(key) }, { $set: { status: "PRESENT", workedMinutes, source: "MANUAL" } }, { upsert: true });
  };
  const configure = async (changes: Record<string, unknown>) => {
    const { OvertimeSetting } = await import("@/models/hr");
    await OvertimeSetting.updateOne({ _id: settingId }, { $set: changes });
  };
  const method = async (overtimeMethod: "DAILY" | "SUMMARY") => {
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, overtimeMethod });
  };
  const mine = async (employeeId = emp.a) => {
    const { overtimeCalculation } = await import("@/lib/hr/overtime");
    return (await overtimeCalculation(ctx, { year: YEAR, month: MONTH })).rows.find((r) => r.employeeId === String(employeeId));
  };
  // 30,000 a month over 31 days of 9-hour shifts.
  const hourly = new Decimal(30000).dividedBy(31).dividedBy(9);

  it("sets up a workspace, an OT setting and employees", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee, OvertimeSetting } = await import("@/models/hr");

    const res = await provisionWorkspace({
      legalName: "Overtime Check Ltd",
      ownerName: "Owner",
      email: "owner@overtime.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products: ["HRMS"],
      plan: "STARTER",
      maxEmployees: 10,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    });
    businessId = new Types.ObjectId(res.businessId);
    const payload = verifyAccessToken((await login({ email: "owner@overtime.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = { userId: new Types.ObjectId(payload.sub), businessId, roleId: new Types.ObjectId(payload.roleId), permissions: payload.permissions, branchIds: [], warehouseIds: [], products: payload.products } as AuthContext;

    settingId = (await OvertimeSetting.create({ businessId, name: "Double OT", rateMultiplier: "2" }))._id;
    const base = { businessId, dateOfJoining: new Date("2020-01-01"), employmentStatus: "CONFIRMED", basic: "30000", hra: "0", conveyance: "0", specialAllowance: "0", otherAllowance: "0" };
    emp.a = (await Employee.create({ ...base, employeeCode: "OT-A", name: "Overtime Person", otApplicable: true, otSettingId: settingId }))._id;
    emp.b = (await Employee.create({ ...base, employeeCode: "OT-B", name: "No Overtime Flag" }))._id;
    emp.c = (await Employee.create({ ...base, employeeCode: "OT-C", name: "No Setting Yet", otApplicable: true }))._id;

    await attend(emp.a, "2031-03-03", 630); // Monday: 90 past a 9-hour shift
    await attend(emp.a, "2031-03-04", 480); // Tuesday: an hour short
    await attend(emp.a, "2031-03-02", 300); // Sunday, a weekly off
    await attend(emp.b, "2031-03-03", 700); // not OT applicable: never listed
    await attend(emp.c, "2031-03-03", 700);
  });

  it("lists only employees marked OT applicable, and says who has no setting", async () => {
    const { overtimeCalculation } = await import("@/lib/hr/overtime");
    const r = await overtimeCalculation(ctx, { year: YEAR, month: MONTH });
    expect(r.rows.map((x) => x.employeeCode).sort()).toEqual(["OT-A", "OT-C"]);
    const c = r.rows.find((x) => x.employeeCode === "OT-C")!;
    expect(c.status).toBe("NO_SETTING");
    expect(c.amount).toBe("0.00");
  });

  it("works out a month under the daily method", async () => {
    const row = (await mine())!;
    expect(row.status).toBe("PAYABLE");
    expect(row.overtimeMinutes).toBe(90); // the weekly off is not counted
    expect(row.overtimeHours).toBe("1:30");
    expect(row.setting).toBe("Double OT");
    expect(row.hourlyRate).toBe(hourly.toDecimalPlaces(2).toFixed(2));
    expect(row.amount).toBe(overtimePay(90, hourly, new Decimal(2)).toFixed(2)); // 322.58
    expect(row.amount).toBe("322.58");
    expect(row.byDay[2]).toBe(90); // 3 March
    expect(row.byDay[1]).toBe(0); // the Sunday
  });

  it("follows the OT setting: weekly off, minimum, holidays", async () => {
    await configure({ weeklyOffAsOt: true });
    expect((await mine())!.overtimeMinutes).toBe(390);

    await configure({ weeklyOffAsOt: false, minMinutes: 120 });
    const none = (await mine())!;
    expect(none.overtimeMinutes).toBe(0); // 90 doesn't reach 120
    expect(none.status).toBe("NO_OVERTIME");
    expect(none.amount).toBe("0.00");

    await configure({ minMinutes: 0 });
    expect((await mine())!.overtimeMinutes).toBe(90);
  });

  it("follows the method chosen in Attendance Settings", async () => {
    await method("SUMMARY");
    // +90 on the 3rd, -60 on the 4th: 30 minutes over for the month.
    expect((await mine())!.overtimeMinutes).toBe(30);
    await method("DAILY");
    expect((await mine())!.overtimeMinutes).toBe(90);
  });

  it("ignores an inactive OT setting", async () => {
    await configure({ status: "INACTIVE" });
    expect((await mine())!.status).toBe("NO_SETTING");
    await configure({ status: "ACTIVE" });
    expect((await mine())!.status).toBe("PAYABLE");
  });

  it("posts the overtime into payroll variable pay and it reaches the payslip", async () => {
    const { postOvertime } = await import("@/lib/hr/overtime");
    const { PayrollVariable, PayComponent } = await import("@/models/hr");
    const { createRun, getRun } = await import("@/lib/hr/payroll");

    const posted = await postOvertime(ctx, { year: YEAR, month: MONTH });
    expect(posted).toMatchObject({ added: 1, removed: 0, amount: "322.58" });
    const component = await PayComponent.findOne({ businessId, code: "OT" }).lean<{ _id: Types.ObjectId }>();
    const stored = await PayrollVariable.findOne({ businessId, year: YEAR, month: MONTH, employeeId: emp.a, componentId: component!._id }).lean<{ amount: unknown; note: string }>();
    expect(String(stored!.amount)).toBe("322.58");
    expect(stored!.note).toContain("1:30");

    // The calculation now shows it as already in payroll.
    expect((await mine())!.posted).toBe("322.58");

    // A payroll draft pays it as an earning.
    const run = await createRun(ctx, { month: MONTH, year: YEAR, notes: "" });
    const view = await getRun(ctx, run.id);
    const slip = view.payslips.find((s) => s.employeeId === String(emp.a))!;
    expect(slip.earnings.find((l) => l.code === "OT")?.amount).toBe("322.58");
  });

  it("replaces what it posted before, and leaves everyone else's overtime alone", async () => {
    const { postOvertime } = await import("@/lib/hr/overtime");
    const { PayrollVariable, PayComponent, PayrollRun } = await import("@/models/hr");
    const component = await PayComponent.findOne({ businessId, code: "OT" }).lean<{ _id: Types.ObjectId }>();
    // Someone not OT applicable has overtime typed on the Variable Pay grid.
    await PayrollVariable.create({ businessId, year: YEAR, month: MONTH, employeeId: emp.b, componentId: component!._id, amount: "500" });

    // The draft payroll made above locks nothing yet; cancel it so the month can change.
    await PayrollRun.deleteMany({ businessId, year: YEAR, month: MONTH });

    await configure({ weeklyOffAsOt: true });
    const again = await postOvertime(ctx, { year: YEAR, month: MONTH });
    expect(again).toMatchObject({ added: 1, amount: expect.any(String) });
    const a = await PayrollVariable.findOne({ businessId, year: YEAR, month: MONTH, employeeId: emp.a, componentId: component!._id }).lean<{ amount: unknown }>();
    expect(String(a!.amount)).toBe(overtimePay(390, hourly, new Decimal(2)).toFixed(2)); // replaced, not added to
    expect(await PayrollVariable.countDocuments({ businessId, year: YEAR, month: MONTH, employeeId: emp.a, componentId: component!._id })).toBe(1);
    const b = await PayrollVariable.findOne({ businessId, year: YEAR, month: MONTH, employeeId: emp.b, componentId: component!._id }).lean<{ amount: unknown }>();
    expect(Number(String(b!.amount))).toBe(500); // untouched

    // When the overtime goes away, so does the posted line.
    await configure({ weeklyOffAsOt: false, minMinutes: 500 });
    const removed = await postOvertime(ctx, { year: YEAR, month: MONTH });
    expect(removed).toMatchObject({ added: 0, removed: 1 });
    expect(await PayrollVariable.countDocuments({ businessId, year: YEAR, month: MONTH, employeeId: emp.a, componentId: component!._id })).toBe(0);
    await configure({ minMinutes: 0 });
  });

  it("refuses to change the month once its payroll is approved", async () => {
    const { postOvertime } = await import("@/lib/hr/overtime");
    const { PayrollRun } = await import("@/models/hr");
    await PayrollRun.collection.insertOne({ businessId, year: YEAR, month: MONTH, status: "APPROVED", runNumber: "PAY-LOCKED" });
    await expect(postOvertime(ctx, { year: YEAR, month: MONTH })).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });
  });
});
