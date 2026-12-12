import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

/*
 * Free trials against a real replica set: one-step creation with the agreed
 * defaults, module-wise or all modules, the three seat limits, extension (at most
 * twice), expiry, conversion to a paid key, and every refusal.
 */

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("licence-trial-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

const actor = { userId: null, label: "Super Admin" };
const ymd = (offsetDays: number) => new Date(Date.now() + 5.5 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
const lib = async () => ({
  ...(await import("@/lib/licence/service")),
  ...(await import("@/lib/licence/limits")),
  ...(await import("@/lib/licence/trial")),
});
const base = (n: number, over: Record<string, unknown> = {}) => ({
  legalName: `Trial Co ${n} Pvt Ltd`,
  ownerName: "Trial Owner",
  email: `owner@trial-co-${n}.test`,
  password: "Str0ng!Passw0rd",
  products: ["HRMS"],
  ...over,
});

describe("Free trials (real replica set)", () => {
  it("TR-01 creates the workspace and a 7-day trial with the agreed default limits, all modules", async () => {
    const { startTrial, startTrialSchema, effectiveLicence, trialState, TRIAL_DEFAULTS } = await lib();
    expect(TRIAL_DEFAULTS).toMatchObject({ days: 7, employees: 20, contractors: 2, contractWorkers: 10, maxExtensions: 2 });
    const r = await startTrial(startTrialSchema.parse(base(1)), actor);
    expect(r.validFrom).toBe(ymd(0));
    expect(r.validTo).toBe(ymd(6)); // seven days, today included
    const lic = await effectiveLicence(r.businessId);
    expect(lic.source).toBe("KEY");
    expect(lic.type).toBe("TRIAL");
    expect(lic.plan).toBe("TRIAL");
    expect(lic.limits).toEqual({ employees: 20, contractors: 2, contractWorkers: 10 });
    expect(lic.modules).toContain("PAYROLL");
    expect(lic.modules).toContain("CONTRACT_LABOUR");
    expect(lic.expired).toBe(false);
    expect(await trialState(r.businessId)).toMatchObject({ isTrial: true, extensionsUsed: 0, extensionsLeft: 2 });
    const { Business } = await import("@/models/Business");
    const b = await Business.findById(r.businessId).lean<{ plan: string }>();
    expect(b?.plan).toBe("TRIAL");
  });

  it("TR-02 module-wise trial gets only the chosen modules plus what they depend on", async () => {
    const { startTrial, startTrialSchema, effectiveLicence } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(2, { moduleWise: true, modules: ["LEAVE"], days: 14 })), actor);
    const lic = await effectiveLicence(r.businessId);
    expect(lic.modules).toContain("LEAVE");
    expect(lic.modules).toContain("CORE_HR");
    expect(lic.modules).not.toContain("PAYROLL");
    expect(lic.validTo).toBe(ymd(13));
  });

  it("TR-03 custom limits and a custom end date are honoured", async () => {
    const { startTrial, startTrialSchema, effectiveLicence } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(3, { limits: { employees: 3, contractors: 1, contractWorkers: 4 }, validTo: ymd(20) })), actor);
    const lic = await effectiveLicence(r.businessId);
    expect(lic.limits).toEqual({ employees: 3, contractors: 1, contractWorkers: 4 });
    expect(lic.validTo).toBe(ymd(20));
  });

  it("TR-04 the employee limit of the trial is enforced", async () => {
    const { startTrial, startTrialSchema, assertWithinLimit } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(4, { limits: { employees: 2, contractors: 1, contractWorkers: 1 } })), actor);
    const id = new Types.ObjectId(r.businessId);
    await expect(assertWithinLimit(id, "employees", 2)).resolves.toBeUndefined();
    await expect(assertWithinLimit(id, "employees", 3)).rejects.toMatchObject({ code: expect.stringMatching(/LIMIT/) });
  });

  it("TR-05 invalid input is refused before any workspace exists", async () => {
    const { startTrialSchema } = await lib();
    const bad = (over: Record<string, unknown>) => startTrialSchema.safeParse(base(5, over)).success;
    expect(bad({})).toBe(true);
    expect(bad({ password: "weak" })).toBe(false);
    expect(bad({ email: "not-an-email" })).toBe(false);
    expect(bad({ legalName: "A" })).toBe(false);
    expect(bad({ products: [] })).toBe(false);
    expect(bad({ days: 1 })).toBe(false);
    expect(bad({ days: 61 })).toBe(false);
    expect(bad({ moduleWise: true, modules: [] })).toBe(false);
    expect(bad({ limits: { employees: -1, contractors: null, contractWorkers: null } })).toBe(false);
    expect(bad({ limits: { employees: 1.5, contractors: null, contractWorkers: null } })).toBe(false);
    expect(bad({ validTo: "13-12-2030" })).toBe(false);
    expect(bad({ limits: { employees: null, contractors: 1, contractWorkers: 1 } })).toBe(false); // a trial always has limits
    const { extendTrialSchema } = await lib();
    expect(extendTrialSchema.safeParse({ days: 7, limits: { employees: null, contractors: 1, contractWorkers: 1 } }).success).toBe(false);
  });

  it("TR-06 a trial can't end today or in the past, or run longer than 60 days", async () => {
    const { startTrial, startTrialSchema } = await lib();
    const { Business } = await import("@/models/Business");
    await expect(startTrial(startTrialSchema.parse(base(6, { validTo: ymd(0) })), actor)).rejects.toMatchObject({ code: "TRIAL_DATES" });
    await expect(startTrial(startTrialSchema.parse(base(6, { validTo: ymd(-3) })), actor)).rejects.toMatchObject({ code: "TRIAL_DATES" });
    await expect(startTrial(startTrialSchema.parse(base(6, { validTo: ymd(90) })), actor)).rejects.toMatchObject({ code: "TRIAL_TOO_LONG" });
    expect(await Business.exists({ email: "owner@trial-co-6.test" })).toBeNull();
  });

  it("TR-07 one trial per company email", async () => {
    const { startTrial, startTrialSchema } = await lib();
    await startTrial(startTrialSchema.parse(base(7)), actor);
    await expect(startTrial(startTrialSchema.parse(base(7, { legalName: "Another Name Pvt Ltd" })), actor)).rejects.toMatchObject({ code: "TRIAL_ALREADY_EXISTS" });
  });

  it("TR-08 a trial can be extended twice, never a third time", async () => {
    const { startTrial, startTrialSchema, extendTrial, extendTrialSchema, effectiveLicence, trialState } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(8)), actor);
    const id = new Types.ObjectId(r.businessId);
    const e1 = await extendTrial(id, extendTrialSchema.parse({ days: 7 }), actor);
    expect(e1.validFrom).toBe(ymd(7)); // the day after the first trial ends
    expect(e1.validTo).toBe(ymd(13));
    expect(e1.extensionsLeft).toBe(1);
    const e2 = await extendTrial(id, extendTrialSchema.parse({ days: 3, limits: { employees: 30, contractors: 3, contractWorkers: 12 } }), actor);
    expect(e2.extensionsLeft).toBe(0);
    const lic = await effectiveLicence(id);
    expect(lic.validTo).toBe(ymd(16));
    expect(lic.limits).toEqual({ employees: 30, contractors: 3, contractWorkers: 12 });
    expect(await trialState(id)).toMatchObject({ isTrial: true, extensionsUsed: 2, extensionsLeft: 0 });
    await expect(extendTrial(id, extendTrialSchema.parse({ days: 5 }), actor)).rejects.toMatchObject({ code: "TRIAL_EXTENSION_LIMIT" });
  });

  it("TR-09 extension limits: at most 30 days, must move the end date forward", async () => {
    const { startTrial, startTrialSchema, extendTrial, extendTrialSchema } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(9)), actor);
    const id = new Types.ObjectId(r.businessId);
    expect(extendTrialSchema.safeParse({ days: 31 }).success).toBe(false);
    expect(extendTrialSchema.safeParse({ days: 1 }).success).toBe(false);
    await expect(extendTrial(id, extendTrialSchema.parse({ validTo: ymd(3) }), actor)).rejects.toMatchObject({ code: "TRIAL_DATES" });
    await expect(extendTrial(id, extendTrialSchema.parse({ validTo: ymd(60) }), actor)).rejects.toMatchObject({ code: "TRIAL_TOO_LONG" });
    // nothing was used up by the refused attempts
    const ok = await extendTrial(id, extendTrialSchema.parse({ days: 5 }), actor);
    expect(ok.extensionsLeft).toBe(1);
  });

  it("TR-10 a company that is not on a trial can't be 'extended'", async () => {
    const { extendTrial, extendTrialSchema } = await lib();
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const p = await provisionWorkspace({
      legalName: "Plain Co Pvt Ltd", ownerName: "Owner", email: "owner@plain-co.test", password: "Str0ng!Passw0rd", country: "India", currency: "INR",
      timeZone: "Asia/Kolkata", financialYearStartMonth: 4, products: ["HRMS"], plan: "STARTER", maxEmployees: 5, subscriptionEndsAt: null,
    });
    await expect(extendTrial(new Types.ObjectId(p.businessId), extendTrialSchema.parse({ days: 7 }), actor)).rejects.toMatchObject({ code: "NOT_A_TRIAL" });
  });

  it("TR-11 the ordinary key generator can't issue a TRIAL key", async () => {
    const { issueLicenceSchema } = await lib();
    const r = issueLicenceSchema.safeParse({ companyName: "X Co", companyEmail: "x@x.test", type: "TRIAL", products: ["HRMS"], modules: ["CORE_HR"], validTo: ymd(30) });
    expect(r.success).toBe(false);
    expect(issueLicenceSchema.safeParse({ companyName: "X Co", companyEmail: "x@x.test", type: "NEW", products: ["HRMS"], modules: ["CORE_HR"], validTo: ymd(30) }).success).toBe(true);
  });

  it("TR-12 an expired trial locks the workspace; extending it then restarts from today", async () => {
    const { startTrial, startTrialSchema, extendTrial, extendTrialSchema, effectiveLicence, keyExpiry, clearLicenceCache } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(12, { days: 2 })), actor);
    const id = new Types.ObjectId(r.businessId);
    expect(await keyExpiry(id)).toBeGreaterThan(Date.now());

    const fiveDaysOn = ymd(5);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 5 * 86_400_000);
    clearLicenceCache();
    const lic = await effectiveLicence(id);
    expect(lic.expired).toBe(true);
    expect(lic.type).toBe("TRIAL");
    expect((await keyExpiry(id)) ?? 0).toBeLessThan(Date.now());

    const e = await extendTrial(id, extendTrialSchema.parse({ days: 4 }), actor);
    expect(e.validFrom).toBe(fiveDaysOn);
    clearLicenceCache();
    expect((await effectiveLicence(id)).expired).toBe(false);
  });

  it("TR-13 a paid key converts the trial: same data, trial rules gone, no more extensions", async () => {
    const { startTrial, startTrialSchema, issueLicence, activateLicence, effectiveLicence, trialState, extendTrial, extendTrialSchema } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(13)), actor);
    const id = new Types.ObjectId(r.businessId);
    const paid = await issueLicence(
      {
        businessId: r.businessId, deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL"],
        limits: { employees: 200, contractors: null, contractWorkers: null }, validFrom: ymd(0), validTo: ymd(364), notes: "",
      },
      "Super Admin",
    );
    await activateLicence(id, paid.key, actor);
    const lic = await effectiveLicence(id);
    expect(lic.type).toBe("NEW");
    expect(lic.limits.employees).toBe(200);
    expect(lic.validTo).toBe(ymd(364));
    expect((await trialState(id)).isTrial).toBe(false);
    await expect(extendTrial(id, extendTrialSchema.parse({ days: 7 }), actor)).rejects.toMatchObject({ code: "NOT_A_TRIAL" });
    const { Business } = await import("@/models/Business");
    expect((await Business.findById(id).lean<{ plan: string }>())?.plan).toBe("STARTER");
  });

  it("TR-14 an ERP-only trial is allowed and carries no HR modules or seat limits", async () => {
    const { startTrial, startTrialSchema, effectiveLicence } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(14, { products: ["ERP"] })), actor);
    const lic = await effectiveLicence(r.businessId);
    expect(lic.products).toEqual(["ERP"]);
    expect(lic.modules).toEqual([]);
    expect(lic.type).toBe("TRIAL");
  });

  it("TR-15 a withdrawn trial can't be extended and the key can't be re-entered", async () => {
    const { startTrial, startTrialSchema, revokeLicence, extendTrial, extendTrialSchema, activateLicence } = await lib();
    const r = await startTrial(startTrialSchema.parse(base(15)), actor);
    const id = new Types.ObjectId(r.businessId);
    await revokeLicence(id, r.licenceId, "test", actor);
    await expect(extendTrial(id, extendTrialSchema.parse({ days: 7 }), actor)).rejects.toMatchObject({ code: "NOT_A_TRIAL" });
    await expect(activateLicence(id, r.key, actor)).rejects.toMatchObject({ code: "LICENCE_REVOKED" });
  });
});
