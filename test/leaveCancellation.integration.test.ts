import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { assertLeaveCancellable } from "@/lib/hr/attendancePolicy";
import { addDays, dayKey, toDay, todayIn } from "@/lib/hr/calendar";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

const TYPE_A = "a".repeat(24);
const TYPE_B = "b".repeat(24);
const open = { leaveCancelAllowed: true, leaveCancelTypes: [] as string[], leaveCancelPastDaysLimit: 0 };

describe("Leave cancellation: the rules on their own", () => {
  const today = toDay("2026-12-10");
  const leave = (typeId: string, from: string) => ({ leaveTypeId: new Types.ObjectId(typeId), fromDate: toDay(from) });

  it("allows everything by default", () => {
    expect(() => assertLeaveCancellable(open, leave(TYPE_A, "2020-01-01"), today)).not.toThrow();
  });

  it("refuses all cancellation when it is switched off", () => {
    expect(() => assertLeaveCancellable({ ...open, leaveCancelAllowed: false }, leave(TYPE_A, "2026-12-11"), today)).toThrowError(/turned off/);
  });

  it("limits cancellation to the chosen leave types; an empty list means all", () => {
    const only = { ...open, leaveCancelTypes: [TYPE_A] };
    expect(() => assertLeaveCancellable(only, leave(TYPE_A, "2026-12-11"), today)).not.toThrow();
    expect(() => assertLeaveCancellable(only, leave(TYPE_B, "2026-12-11"), today)).toThrowError(/leave type/);
  });

  it("limits how far back a leave that started can be cancelled", () => {
    const limited = { ...open, leaveCancelPastDaysLimit: 7 };
    expect(() => assertLeaveCancellable(limited, leave(TYPE_A, "2026-12-03"), today)).not.toThrow(); // exactly 7 days back
    expect(() => assertLeaveCancellable(limited, leave(TYPE_A, "2026-12-02"), today)).toThrowError(/7 day/);
    expect(() => assertLeaveCancellable(limited, leave(TYPE_A, "2026-12-20"), today)).not.toThrow(); // a leave still ahead
  });
});

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("leave-cancel-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

describe("Leave cancellation: applied when approved leave is cancelled", () => {
  let businessId: Types.ObjectId;
  let ctx: AuthContext;
  let empId: Types.ObjectId;
  let typeA: Types.ObjectId;
  let typeB: Types.ObjectId;
  let today: Date;
  let seq = 0;

  const configure = async (changes: Record<string, unknown>) => {
    const { getSettings, updateSettings } = await import("@/lib/settings/service");
    const current = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    await updateSettings(businessId, ctx.userId, "attendance-regularization", { ...current, ...changes });
  };

  /** An approved two-day leave starting `startOffset` days from today, with its two attendance rows. */
  const approvedLeave = async (typeId: Types.ObjectId, startOffset: number) => {
    const { LeaveApplication, Attendance } = await import("@/models/hr");
    const from = addDays(today, startOffset);
    const to = addDays(from, 1);
    seq += 1;
    const app = await LeaveApplication.create({ businessId, leaveNumber: `LV-T-${seq}`, employeeId: empId, leaveTypeId: typeId, fromDate: from, toDate: to, days: 2, status: "APPROVED" });
    for (const date of [from, to]) {
      await Attendance.create({ businessId, employeeId: empId, date, status: "LEAVE", leaveApplicationId: app._id, leaveIsPaid: true, source: "LEAVE" });
    }
    return { app, from, to };
  };
  const cancel = async (id: unknown) => {
    const { cancelLeave } = await import("@/lib/hr/leave");
    const r = await cancelLeave(ctx, String(id), { self: false, note: "test" });
    // These flows run without approval schemes, so nothing is held for approval.
    if ("pendingApproval" in r) throw new Error("Unexpectedly held for approval");
    return r;
  };
  const rowsOf = async (from: Date, to: Date) => {
    const { Attendance } = await import("@/models/hr");
    return Attendance.find({ businessId, employeeId: empId, date: { $in: [from, to] } }).sort({ date: 1 }).lean<Record<string, unknown>[]>();
  };

  it("sets up a workspace, an employee and two leave types", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { Employee, LeaveType } = await import("@/models/hr");

    const res = await provisionWorkspace({
      legalName: "Leave Cancel Ltd",
      ownerName: "Owner",
      email: "owner@leavecancel.test",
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
    const payload = verifyAccessToken((await login({ email: "owner@leavecancel.test", password: "Str0ng!Passw0rd" } as never, {})).accessToken);
    ctx = { userId: new Types.ObjectId(payload.sub), businessId, roleId: new Types.ObjectId(payload.roleId), permissions: payload.permissions, branchIds: [], warehouseIds: [], products: payload.products } as AuthContext;
    empId = (await Employee.create({ businessId, employeeCode: "LC-1", name: "Leave Taker", dateOfJoining: new Date("2020-01-01") }))._id;
    typeA = (await LeaveType.create({ businessId, code: "LCA", name: "Type A", annualQuota: 10 }))._id;
    typeB = (await LeaveType.create({ businessId, code: "LCB", name: "Type B", annualQuota: 10 }))._id;
    today = todayIn("Asia/Kolkata");
  });

  it("with the default settings, cancelling clears the leave days exactly as before", async () => {
    const { app, from, to } = await approvedLeave(typeA, 3);
    expect((await cancel(app._id)).status).toBe("CANCELLED");
    expect(await rowsOf(from, to)).toHaveLength(0); // blank
  });

  it("marks the freed days Present or Absent when the settings say so", async () => {
    await configure({ leaveCancelDayStatus: "ABSENT" });
    const a = await approvedLeave(typeA, 10);
    await cancel(a.app._id);
    const absent = await rowsOf(a.from, a.to);
    expect(absent.map((r) => r.status)).toEqual(["ABSENT", "ABSENT"]);
    expect(absent.every((r) => r.leaveApplicationId === null && r.leaveIsPaid === true)).toBe(true);

    await configure({ leaveCancelDayStatus: "PRESENT" });
    const b = await approvedLeave(typeA, 20);
    await cancel(b.app._id);
    expect((await rowsOf(b.from, b.to)).map((r) => r.status)).toEqual(["PRESENT", "PRESENT"]);

    await configure({ leaveCancelDayStatus: "NULL" });
  });

  it("refuses cancellation when it is off, but never stops withdrawing a pending request", async () => {
    const { LeaveApplication } = await import("@/models/hr");
    await configure({ leaveCancelAllowed: false });
    const { app, from, to } = await approvedLeave(typeA, 30);
    await expect(cancel(app._id)).rejects.toMatchObject({ code: "LEAVE_CANCEL_OFF" });
    expect((await LeaveApplication.findById(app._id).lean<{ status: string }>())!.status).toBe("APPROVED");
    expect(await rowsOf(from, to)).toHaveLength(2); // nothing cleared

    seq += 1;
    const pending = await LeaveApplication.create({ businessId, leaveNumber: `LV-T-${seq}`, employeeId: empId, leaveTypeId: typeA, fromDate: addDays(today, 40), toDate: addDays(today, 41), days: 2, status: "PENDING" });
    expect((await cancel(pending._id)).status).toBe("CANCELLED");

    await configure({ leaveCancelAllowed: true });
    expect((await cancel(app._id)).status).toBe("CANCELLED");
  });

  it("limits cancellation to the chosen leave types", async () => {
    await configure({ leaveCancelTypes: [String(typeA)] });
    const ok = await approvedLeave(typeA, 50);
    expect((await cancel(ok.app._id)).status).toBe("CANCELLED");
    const blocked = await approvedLeave(typeB, 52);
    await expect(cancel(blocked.app._id)).rejects.toMatchObject({ code: "LEAVE_CANCEL_TYPE" });
    await configure({ leaveCancelTypes: [] });
    expect((await cancel(blocked.app._id)).status).toBe("CANCELLED");
  });

  it("limits how far back a started leave can be cancelled", async () => {
    await configure({ leaveCancelPastDaysLimit: 7 });
    const old = await approvedLeave(typeA, -20);
    await expect(cancel(old.app._id)).rejects.toMatchObject({ code: "LEAVE_CANCEL_PAST_LIMIT" });
    const recent = await approvedLeave(typeA, -3);
    expect((await cancel(recent.app._id)).status).toBe("CANCELLED");
    await configure({ leaveCancelPastDaysLimit: 0 });
    expect((await cancel(old.app._id)).status).toBe("CANCELLED");
    expect(dayKey(old.from)).toBe(dayKey(addDays(today, -20)));
  });

  it("saves the settings and reads them back with the others intact", async () => {
    const { getSettings } = await import("@/lib/settings/service");
    await configure({ leaveCancelTypes: [String(typeA), String(typeB)], leaveCancelPastDaysLimit: 5, leaveCancelDayStatus: "PRESENT" });
    const s = await getSettings<Record<string, unknown>>(businessId, "attendance-regularization");
    expect(s).toMatchObject({ leaveCancelAllowed: true, leaveCancelPastDaysLimit: 5, leaveCancelDayStatus: "PRESENT", allowHalfDay: true, applicable: true });
    expect(s.leaveCancelTypes).toEqual([String(typeA), String(typeB)]);
  });
});
