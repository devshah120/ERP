import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { roundPunch, roundingOf, assertMarkingDatesAllowed, assertHalfDayAllowed, dayStatusFromHours } from "@/lib/hr/attendancePolicy";
import { computeTimes, summarizeMonth } from "@/lib/hr/attendance";
import { periodStartIndex, monthIndex, rulePenalty, type PenaltyRule } from "@/lib/hr/attendancePenalties";
import { addDays, dayKey, toDay } from "@/lib/hr/calendar";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

const shift = { startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 9, weeklyOffs: ["SUNDAY"] } as never;
const noRounding = { allowHalfDay: true, markBackdatedApplicable: true, markPastDaysLimit: 0, roundBeforeIn: 0, roundAfterIn: 0, roundBeforeOut: 0, roundAfterOut: 0 };

describe("Attendance Settings: the rules on their own", () => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

  it("snaps a punch near the shift start or end, including across midnight", () => {
    expect(roundPunch(m("09:25"), m("09:30"), 10, 0)).toBe(m("09:30")); // early, inside the window
    expect(roundPunch(m("09:15"), m("09:30"), 10, 0)).toBe(m("09:15")); // too early to round
    expect(roundPunch(m("09:38"), m("09:30"), 0, 10)).toBe(m("09:30")); // late, inside the window
    expect(roundPunch(m("09:45"), m("09:30"), 0, 10)).toBe(m("09:45"));
    expect(roundPunch(m("09:30"), m("09:30"), 5, 5)).toBe(m("09:30"));
    // a night shift ending 06:00: punching out at 05:55 or 06:04 both count as 06:00
    expect(roundPunch(m("05:55"), m("06:00"), 10, 0)).toBe(m("06:00"));
    expect(roundPunch(m("06:04"), m("06:00"), 0, 10)).toBe(m("06:00"));
    // a shift starting 00:10: punching in at 23:58 (the day before) is within 15 minutes before
    expect(roundPunch(m("23:58"), m("00:10"), 15, 0)).toBe(m("00:10"));
  });

  it("changes late and worked minutes only when rounding is set", () => {
    const raw = computeTimes(shift, "09:50", "18:25");
    expect(raw.lateMinutes).toBe(5); // 20 minutes after 09:30, less the 15-minute grace
    expect(raw.workedMinutes).toBe(515);

    const rounded = computeTimes(shift, "09:50", "18:25", { beforeIn: 0, afterIn: 25, beforeOut: 10, afterOut: 0 });
    expect(rounded.lateMinutes).toBe(0); // 09:50 counts as 09:30
    expect(rounded.workedMinutes).toBe(540); // 09:30 to 18:30

    expect(roundingOf(noRounding)).toBeUndefined();
    expect(roundingOf({ ...noRounding, roundAfterOut: 5 })).toEqual({ beforeIn: 0, afterIn: 0, beforeOut: 0, afterOut: 5 });
  });

  it("refuses half days and old dates only when the settings say so", () => {
    expect(() => assertHalfDayAllowed({ allowHalfDay: true }, ["HALF_DAY"])).not.toThrow();
    expect(() => assertHalfDayAllowed({ allowHalfDay: false }, ["PRESENT", "ABSENT"])).not.toThrow();
    expect(() => assertHalfDayAllowed({ allowHalfDay: false }, ["PRESENT", "HALF_DAY"])).toThrowError(/Half days are not allowed/);
    expect(dayStatusFromHours({ allowHalfDay: false }, "HALF_DAY")).toBe("ABSENT");
    expect(dayStatusFromHours({ allowHalfDay: false }, "PRESENT")).toBe("PRESENT");
    expect(dayStatusFromHours({ allowHalfDay: true }, "HALF_DAY")).toBe("HALF_DAY");

    const today = toDay("2026-12-10");
    const old = toDay("2026-11-01");
    expect(() => assertMarkingDatesAllowed({ markBackdatedApplicable: true, markPastDaysLimit: 0 }, [old], today)).not.toThrow();
    expect(() => assertMarkingDatesAllowed({ markBackdatedApplicable: false, markPastDaysLimit: 0 }, [today], today)).not.toThrow();
    expect(() => assertMarkingDatesAllowed({ markBackdatedApplicable: false, markPastDaysLimit: 0 }, [addDays(today, -1)], today)).toThrowError(/not allowed/);
    expect(() => assertMarkingDatesAllowed({ markBackdatedApplicable: true, markPastDaysLimit: 3 }, [addDays(today, -3)], today)).not.toThrow();
    expect(() => assertMarkingDatesAllowed({ markBackdatedApplicable: true, markPastDaysLimit: 3 }, [addDays(today, -4)], today)).toThrowError(/last 3 day/);
  });
});

const rule = (over: Partial<PenaltyRule> = {}): PenaltyRule => ({
  activate: true,
  threshold1: 0,
  occurrences: 3,
  periodMonths: 3,
  periodStartMonth: 1,
  penalty: "HALF_ABSENT",
  toleranceActivate: false,
  threshold2: 0,
  tolerancePenalty: "HALF_ABSENT",
  ...over,
});
const day = (key: string, minutes = 10) => ({ key, minutes });

describe("Late coming and early leaving: the rules on their own", () => {
  it("finds the period a month belongs to", () => {
    const start = (y: number, m: number, months: number, from: number) => periodStartIndex(monthIndex(y, m), months, from);
    // Quarters from January: Jan, Feb and Mar all start in Jan; Apr starts the next.
    expect(start(2027, 2, 3, 1)).toBe(monthIndex(2027, 1));
    expect(start(2027, 3, 3, 1)).toBe(monthIndex(2027, 1));
    expect(start(2027, 4, 3, 1)).toBe(monthIndex(2027, 4));
    // A financial year (12 months from April): March 2027 is in the year that began April 2026.
    expect(start(2027, 3, 12, 4)).toBe(monthIndex(2026, 4));
    expect(start(2027, 4, 12, 4)).toBe(monthIndex(2027, 4));
    // Every month its own period.
    expect(start(2027, 9, 1, 1)).toBe(monthIndex(2027, 9));
  });

  it("charges one penalty for every N days in the period, in the month the Nth day falls", () => {
    const days = [day("2027-01-05"), day("2027-01-12"), day("2027-02-03"), day("2027-02-20"), day("2027-03-01"), day("2027-03-09")];
    const r = rule();
    expect(rulePenalty(r, "2027-01-01", days.slice(0, 2), 2027, 1)).toBe(0); // 2 days so far
    expect(rulePenalty(r, "2027-01-01", days.slice(0, 4), 2027, 2)).toBe(0.5); // the 3rd day is in February
    expect(rulePenalty(r, "2027-01-01", days, 2027, 3)).toBe(0.5); // the 6th day is in March: a second penalty
    expect(rulePenalty(rule({ penalty: "ABSENT" }), "2027-01-01", days.slice(0, 4), 2027, 2)).toBe(1);
    // A month with no new penalty costs nothing even though the count is still above N.
    expect(rulePenalty(r, "2027-01-01", [...days, day("2027-03-20")], 2027, 3)).toBe(0.5);
  });

  it("counts only days past Threshold 1, and only from the start date", () => {
    const days = [day("2027-01-05", 5), day("2027-01-12", 10), day("2027-01-20", 11), day("2027-01-25", 30)];
    expect(rulePenalty(rule({ occurrences: 2, threshold1: 10 }), "2027-01-01", days, 2027, 1)).toBe(0.5); // 11 and 30 count; 5 and 10 do not
    expect(rulePenalty(rule({ occurrences: 2 }), "2027-01-15", days, 2027, 1)).toBe(0.5); // only the 20th and 25th are on or after the 15th
    expect(rulePenalty(rule({ occurrences: 3 }), "2027-01-15", days, 2027, 1)).toBe(0);
  });

  it("charges a very bad day at once under tolerance, without counting it again", () => {
    const days = [day("2027-01-05", 10), day("2027-01-12", 10), day("2027-01-20", 45)];
    const r = rule({ occurrences: 2, toleranceActivate: true, threshold2: 30, tolerancePenalty: "ABSENT" });
    // The 45-minute day costs a whole day on its own; only two days are left to count, so the counting rule fires once too.
    expect(rulePenalty(r, "2027-01-01", days, 2027, 1)).toBe(1.5);
    // Without that day the counting rule has the same two days.
    expect(rulePenalty(rule({ occurrences: 3, toleranceActivate: true, threshold2: 30, tolerancePenalty: "ABSENT" }), "2027-01-01", days, 2027, 1)).toBe(1);
    // A tolerance-only rule.
    expect(rulePenalty(rule({ activate: false, toleranceActivate: true, threshold2: 30 }), "2027-01-01", days, 2027, 1)).toBe(0.5);
    // Switched off, or a tolerance with no limit set, costs nothing.
    expect(rulePenalty(rule({ activate: false }), "2027-01-01", days, 2027, 1)).toBe(0);
    expect(rulePenalty(rule({ activate: false, toleranceActivate: true, threshold2: 0 }), "2027-01-01", days, 2027, 1)).toBe(0);
  });

  it("works out early minutes from the check-out, including a night shift", () => {
    expect(computeTimes(shift, "09:30", "17:50").earlyMinutes).toBe(40);
    expect(computeTimes(shift, "09:30", "18:30").earlyMinutes).toBe(0);
    expect(computeTimes(shift, "09:30", "19:10").earlyMinutes).toBe(0);
    expect(computeTimes(shift, "09:30", "").earlyMinutes).toBe(0); // not checked out yet
    const night = { startTime: "22:00", endTime: "06:00", graceMinutes: 0, halfDayHours: 4, fullDayHours: 8, weeklyOffs: [] } as never;
    expect(computeTimes(night, "22:00", "05:00").earlyMinutes).toBe(60);
    // Rounding runs first: leaving 5 minutes early within a 10-minute window counts as on time.
    expect(computeTimes(shift, "09:30", "18:25", { beforeIn: 0, afterIn: 0, beforeOut: 10, afterOut: 0 }).earlyMinutes).toBe(0);
  });

  it("adds penalty days to loss of pay, never beyond what the month has left", () => {
    const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2027, 3, i + 1)));
    const cal = { shifts: new Map(), defaultShift: { startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 8, weeklyOffs: [] }, holidays: new Map(), defaultCalendarId: null, calendarHolidays: new Map() } as never;
    const emp = { dateOfJoining: toDay("2020-01-01") };
    const base = summarizeMonth(emp, cal, days, new Map()).summary;
    expect(base.penaltyDays).toBe(0);
    const withPenalty = summarizeMonth(emp, cal, days, new Map(), 1.5).summary;
    expect(withPenalty.penaltyDays).toBe(1.5);
    expect(withPenalty.lopDays).toBe(base.lopDays + 1.5);
    expect(summarizeMonth(emp, cal, days, new Map(), 99).summary.lopDays).toBe(30);
  });
});

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("attendance-settings-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

describe("Attendance Settings: saved, then enforced where attendance is written", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let empId: Types.ObjectId;
  let today: Date;

  const set = async (changes: Record<string, unknown>) => {
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const current = await getSettings(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
  };
  const sheet = async (date: Date, row: Record<string, unknown>) => {
    const { saveDailySheet } = await import("@/lib/hr/attendance");
    return saveDailySheet(ctx, { date: dayKey(date), rows: [{ employeeId: String(empId), status: "PRESENT", checkIn: "", checkOut: "", notes: "", ...row }] } as never);
  };
  const stored = async (date: Date) => {
    const { Attendance } = await import("@/models/hr");
    return Attendance.findOne({ businessId, employeeId: empId, date }).lean<Record<string, unknown>>();
  };

  it("sets up a workspace and an employee", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee } = await import("@/models/hr");
    const { todayIn } = await import("@/lib/hr/calendar");

    const res = await provisionWorkspace({
      legalName: "Rules Check Ltd",
      ownerName: "Owner",
      email: "owner@rules.test",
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
    const payload = verifyAccessToken((await login({ email: "owner@rules.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = {
      userId: new Types.ObjectId(payload.sub),
      businessId,
      roleId: new Types.ObjectId(payload.roleId),
      permissions: payload.permissions,
      branchIds: [],
      warehouseIds: [],
      products: payload.products,
    } as AuthContext;
    const emp = await Employee.create({ businessId, employeeCode: "EMP-R-1", name: "Rule Tester", dateOfJoining: new Date("2020-01-01") });
    empId = emp._id;
    today = todayIn("Asia/Kolkata");
  });

  it("changes nothing with the default settings", async () => {
    // Half days allowed, backdating allowed with no limit, no rounding: as before the settings existed.
    await sheet(addDays(today, -40), { status: "HALF_DAY", checkIn: "09:50", checkOut: "13:50" });
    const row = await stored(addDays(today, -40));
    expect(row!.status).toBe("HALF_DAY");
    expect(row!.lateMinutes).toBe(5); // 09:50 is 20 minutes after 09:30, less the 15-minute grace
  });

  it("saves the new settings and reads them back with the old ones intact", async () => {
    const { getSettings } = await import("@/lib/settings/service");
    await set({ allowHalfDay: false, markBackdatedApplicable: true, markPastDaysLimit: 3, roundAfterIn: 25 });
    const s = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    expect(s).toMatchObject({ allowHalfDay: false, markPastDaysLimit: 3, roundAfterIn: 25, applicable: true, punchApplicable: true });
  });

  it("refuses half days when they are off, but still marks full days", async () => {
    await expect(sheet(today, { status: "HALF_DAY" })).rejects.toMatchObject({ code: "HALF_DAY_NOT_ALLOWED" });
    await sheet(today, { status: "PRESENT" });
    expect((await stored(today))!.status).toBe("PRESENT");
  });

  it("limits how far back HR can mark, and can switch backdating off", async () => {
    await expect(sheet(addDays(today, -4), { status: "PRESENT" })).rejects.toMatchObject({ code: "BACKDATED_ATTENDANCE_NOT_ALLOWED" });
    await sheet(addDays(today, -3), { status: "PRESENT" });

    await set({ markBackdatedApplicable: false });
    await expect(sheet(addDays(today, -1), { status: "PRESENT" })).rejects.toMatchObject({ code: "BACKDATED_ATTENDANCE_NOT_ALLOWED" });
    await sheet(today, { status: "PRESENT" });

    // Back to unlimited.
    await set({ markBackdatedApplicable: true, markPastDaysLimit: 0, allowHalfDay: true });
    await sheet(addDays(today, -60), { status: "PRESENT" });
  });

  it("rounds punch times when attendance is marked", async () => {
    await set({ roundAfterIn: 25, roundBeforeOut: 10 });
    const day = addDays(today, -2);
    await sheet(day, { status: "PRESENT", checkIn: "09:50", checkOut: "18:25" });
    const row = await stored(day);
    expect(row!.lateMinutes).toBe(0); // 09:50 counted as 09:30
    expect(row!.workedMinutes).toBe(540); // 09:30 to 18:30
    // The times as typed are what is stored.
    expect(row!.checkIn).toBe("09:50");
    expect(row!.checkOut).toBe("18:25");
  });

  it("refuses a half-day correction request when half days are off, but not full-day ones", async () => {
    const { assertRegularizationAllowed } = await import("@/lib/hr/regularization");
    const { attendancePolicy } = await import("@/lib/hr/attendancePolicy");
    await set({ allowHalfDay: false });
    const policy = await attendancePolicy(businessId);
    const emp = { _id: empId, shiftId: null, holidayCalendarId: null };
    const ask = { date: addDays(today, -1), checkIn: "", checkOut: "" };
    await expect(assertRegularizationAllowed(businessId, policy, emp, { ...ask, status: "HALF_DAY" }, { today, current: null })).rejects.toMatchObject({ code: "HALF_DAY_NOT_ALLOWED" });
    await expect(assertRegularizationAllowed(businessId, policy, emp, { ...ask, status: "PRESENT" }, { today, current: null })).resolves.toBeUndefined();
  });
  it("saves early minutes when a day is marked with a check-out", async () => {
    const day = addDays(today, -5);
    await sheet(day, { status: "PRESENT", checkIn: "09:30", checkOut: "17:50" });
    expect((await stored(day))!.earlyMinutes).toBe(40);
    await sheet(day, { status: "ABSENT" });
    expect((await stored(day))!.earlyMinutes).toBe(0);
  });

  it("won't turn a late or early rule on half-configured", async () => {
    const { updateSettings, getSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    const save = (changes: Record<string, unknown>) => updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
    const paths = (e: unknown) => ((e as { errors: { path: string[] }[] }).errors ?? []).map((x) => x.path[0]);

    await expect(save({ lateActivate: true, lateOccurrences: 3 })).rejects.toMatchObject({ code: "SETTINGS_INVALID" });
    await expect(save({ lateActivate: true, lateOccurrences: 3 })).rejects.toSatisfy((e) => paths(e).includes("penaltiesFrom"));
    await expect(save({ lateActivate: true, penaltiesFrom: "2031-01-01", lateOccurrences: 0 })).rejects.toSatisfy((e) => paths(e).includes("lateOccurrences"));
    await expect(save({ earlyToleranceActivate: true, penaltiesFrom: "2031-01-01", earlyThreshold2: 0 })).rejects.toSatisfy((e) => paths(e).includes("earlyThreshold2"));
    await expect(save({ latePeriodMonths: 5 })).rejects.toThrow();
    // Off rules need none of it.
    await save({ lateOccurrences: 0, penaltiesFrom: "" });
  });

  it("turns late days into loss of pay in the register, from the start date, month by month", async () => {
    const { monthlyRegister } = await import("@/lib/hr/attendance");
    const { Attendance, Employee } = await import("@/models/hr");
    const { updateSettings, getSettings } = await import("@/lib/settings/service");
    const rules = async (changes: Record<string, unknown>) => {
      const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
      await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
    };
    const lateDay = (key: string, lateMinutes = 10) =>
      Attendance.updateOne({ businessId, employeeId: empId, date: toDay(key) }, { $set: { status: "PRESENT", lateMinutes, earlyMinutes: 0, source: "MANUAL" } }, { upsert: true });
    const mine = async (month: number) => (await monthlyRegister(ctx, 2031, month)).rows.find((r) => r.employeeId === String(empId))!;

    // Three late days in January and February, in a quarter from January: the third (3 Feb) earns a half-absent penalty.
    for (const d of ["2031-01-07", "2031-01-14", "2031-02-04", "2031-02-11", "2031-03-04"]) await lateDay(d);

    // Nothing is on yet.
    expect((await mine(2)).summary.penaltyDays).toBe(0);

    await rules({ lateActivate: true, lateOccurrences: 3, latePeriodMonths: 3, latePeriodStartMonth: 1, latePenalty: "HALF_ABSENT", penaltiesFrom: "2031-01-01" });
    const jan = await mine(1);
    const feb = await mine(2);
    const mar = await mine(3);
    expect(jan.summary.penaltyDays).toBe(0); // 2 days so far
    expect(feb.summary.penaltyDays).toBe(0.5); // the 3rd day is 11 Feb
    expect(mar.summary.penaltyDays).toBe(0); // 4 days: still one penalty in the period
    expect(feb.summary.lopDays).toBe(0.5);
    expect(feb.payableDays).toBe(28 - 0.5);

    // Counting from 1 February leaves 2 late days in the period, so no penalty.
    await rules({ penaltiesFrom: "2031-02-01" });
    expect((await mine(2)).summary.penaltyDays).toBe(0);
    // Counting from 1 March: a month before it isn't touched, and that month has only one.
    await rules({ penaltiesFrom: "2031-03-01" });
    expect((await mine(2)).summary.penaltyDays).toBe(0);

    // A full day for every third late day.
    await rules({ penaltiesFrom: "2031-01-01", latePenalty: "ABSENT" });
    expect((await mine(2)).summary.penaltyDays).toBe(1);

    // Permanent work from home is never penalized.
    await Employee.updateOne({ _id: empId }, { permanentWfh: true });
    expect((await mine(2)).summary.penaltyDays).toBe(0);
    await Employee.updateOne({ _id: empId }, { permanentWfh: false });
    expect((await mine(2)).summary.penaltyDays).toBe(1);

    // Switching the rule off removes it again.
    await rules({ lateActivate: false });
    expect((await mine(2)).summary.penaltyDays).toBe(0);
  });

  it("charges the same penalty into a payroll draft (loss of pay days)", async () => {
    const { monthPenalties } = await import("@/lib/hr/attendancePenalties");
    const { Employee } = await import("@/models/hr");
    const { updateSettings, getSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, lateActivate: true, lateOccurrences: 3, latePeriodMonths: 3, latePeriodStartMonth: 1, latePenalty: "HALF_ABSENT", penaltiesFrom: "2031-01-01" });
    const emp = await Employee.findById(empId).lean<{ _id: Types.ObjectId }>();
    const out = await monthPenalties(businessId, [emp!], 2031, 2);
    expect(out.get(String(empId))).toEqual({ lopDays: 0.5, lateDays: 0.5, earlyDays: 0 });
    expect((await monthPenalties(businessId, [emp!], 2031, 1)).size).toBe(0);
  });

  it("starts each day with a fresh check-in, or lets the next punch close last night's when set", async () => {
    const { punch, myAttendance, withinCloseWindow } = await import("@/lib/hr/attendance");
    const { Employee, Attendance } = await import("@/models/hr");
    const worker = await Employee.create({ businessId, employeeCode: "EMP-R-2", name: "Night Worker", dateOfJoining: new Date("2020-01-01"), userId: ctx.userId });
    const at = (iso: string) => vi.setSystemTime(new Date(iso)); // UTC; the workspace is on IST (+05:30)

    expect(withinCloseWindow("22:00", "06:00", 8)).toBe(true);
    expect(withinCloseWindow("22:00", "06:01", 8)).toBe(false);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 10 June, 22:00: check in, then forget to check out.
      at("2031-06-10T16:30:00Z");
      expect(await punch(ctx)).toMatchObject({ action: "CHECK_IN", date: "2031-06-10" });

      // 11 June, 06:00. By default the date change resets the punch: this is the 11th's check-in.
      at("2031-06-11T00:30:00Z");
      expect((await myAttendance(ctx, 2031, 6)).today).toMatchObject({ date: "2031-06-11", checkIn: "", openFrom: null, missedCheckOut: "2031-06-10" });
      expect(await punch(ctx)).toMatchObject({ action: "CHECK_IN", date: "2031-06-11" });
      await Attendance.deleteOne({ businessId, employeeId: worker._id, date: toDay("2031-06-11") });

      // Switched off, the same punch closes the 10th's check-in: 22:00 to 06:00.
      await set({ punchResetOnDayChange: false, punchCloseWithinHours: 10 });
      expect((await myAttendance(ctx, 2031, 6)).today).toMatchObject({ date: "2031-06-11", checkIn: "22:00", checkOut: "", openFrom: "2031-06-10", missedCheckOut: null });
      expect(await punch(ctx)).toMatchObject({ action: "CHECK_OUT", date: "2031-06-10", workedMinutes: 480 });
      expect((await Attendance.findOne({ businessId, employeeId: worker._id, date: toDay("2031-06-10") }))!.checkOut).toBe("06:00");

      // An open check-in older than the limit doesn't hold the next day up.
      at("2031-06-12T03:30:00Z"); // 12 June, 09:00
      expect(await punch(ctx)).toMatchObject({ action: "CHECK_IN", date: "2031-06-12" });
      at("2031-06-13T14:30:00Z"); // 13 June, 20:00: 35 hours later
      expect(await punch(ctx)).toMatchObject({ action: "CHECK_IN", date: "2031-06-13" });
    } finally {
      vi.useRealTimers();
      await set({ punchResetOnDayChange: true });
    }
  });
});
