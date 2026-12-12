import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

/*
 * Licences against a real replica set: issuing a signed key, activating it for
 * the right company only, encrypted storage, modules in the sign-in token and in
 * permission checks, the three seat limits (employees, contractors, contract
 * workers), renewal, replacement, revoking and expired keys.
 */

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("licence-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ctx = any;

describe("Licences (real replica set)", () => {
  let a: Types.ObjectId;
  let b: Types.ObjectId;
  let aCtx: Ctx;
  let keyA = "";
  let licenceA = "";

  const ymd = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
  const svc = async () => ({ ...(await import("@/lib/licence/service")), ...(await import("@/lib/licence/limits")), ...(await import("@/lib/licence/crypto")) });
  const ownerCtx = (businessId: Types.ObjectId, modules?: string[]): Ctx => ({
    userId: new Types.ObjectId(),
    businessId,
    roleId: new Types.ObjectId(),
    permissions: ["*"],
    branchIds: [],
    warehouseIds: [],
    products: ["HRMS"],
    ...(modules ? { modules } : {}),
  });
  const actor = { userId: null, label: "test" };

  it("sets up two workspaces", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const make = async (name: string, email: string) =>
      new Types.ObjectId(
        (
          await provisionWorkspace({
            legalName: name,
            ownerName: "Owner",
            email,
            password: "Str0ng!Passw0rd",
            country: "India",
            currency: "INR",
            timeZone: "Asia/Kolkata",
            financialYearStartMonth: 4,
            products: ["HRMS"],
            plan: "STARTER",
            maxEmployees: 50,
            subscriptionEndsAt: null,
          })
        ).businessId
      );
    a = await make("Licence A Pvt Ltd", "owner@licence-a.test");
    b = await make("Licence B Pvt Ltd", "owner@licence-b.test");
    aCtx = ownerCtx(a);
  });

  it("reads a workspace with no licence as a legacy licence: every module, the old employee limit", async () => {
    const { effectiveLicence } = await svc();
    const lic = await effectiveLicence(a);
    expect(lic.source).toBe("LEGACY");
    expect(lic.modules).toContain("PAYROLL");
    expect(lic.limits).toEqual({ employees: 50, contractors: null, contractWorkers: null });
    expect(lic.expired).toBe(false);
  });

  it("issues a signed key, stores it encrypted and keeps the company's data apart from the licence", async () => {
    const { issueLicence, licenceRecords } = await svc();
    const issued = await issueLicence({
      businessId: String(a),
      deployment: "HOSTED",
      type: "NEW",
      plan: "GROWTH",
      products: ["HRMS"],
      modules: ["PAYROLL", "CONTRACT_LABOUR"],
      limits: { employees: 3, contractors: 1, contractWorkers: 2 },
      validTo: ymd(365),
      notes: "first year",
    });
    keyA = issued.key;
    licenceA = issued.licenceId;
    expect(issued.record.modules).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL", "CONTRACT_LABOUR"]);

    // Nothing readable is stored: only the workspace id sits outside the encrypted block.
    const { License } = await import("@/models/License");
    const raw = await License.findOne({ businessId: a }).lean<Ctx>();
    expect(Object.keys(raw).sort()).toEqual(["__v", "_id", "businessId", "createdAt", "enc", "updatedAt"]);
    const asText = JSON.stringify(raw) + Buffer.from(raw.enc, "base64url").toString("utf8");
    for (const secret of ["owner@licence-a.test", "PAYROLL", "NXL1", "first year", "GROWTH"]) expect(asText).not.toContain(secret);

    const records = await licenceRecords(a);
    expect(records).toHaveLength(1);
    expect(records[0].record.status).toBe("ISSUED");
  });

  it("refuses a key for another company, a garbled key and an expired key", async () => {
    const { activateLicence, issueLicence } = await svc();
    await expect(activateLicence(b, keyA, actor)).rejects.toMatchObject({ code: "LICENCE_COMPANY_MISMATCH" });
    await expect(activateLicence(a, keyA.slice(0, -12), actor)).rejects.toMatchObject({ code: "LICENCE_INVALID" });
    await expect(activateLicence(a, "not a key", actor)).rejects.toMatchObject({ code: "LICENCE_INVALID" });

    const old = await issueLicence({ businessId: String(a), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: null, contractors: null, contractWorkers: null }, validFrom: "2020-01-01", validTo: "2020-12-31", notes: "" });
    await expect(activateLicence(a, old.key, actor)).rejects.toMatchObject({ code: "LICENCE_KEY_EXPIRED" });
  });

  it("activates the key: modules and limits apply, the workspace's own fields follow, and a second entry changes nothing", async () => {
    const { activateLicence, effectiveLicence, expiryInstant } = await svc();
    const res = await activateLicence(a, keyA, actor);
    expect(res.alreadyActive).toBe(false);

    const lic = await effectiveLicence(a);
    expect(lic.source).toBe("KEY");
    expect(lic.licenceId).toBe(licenceA);
    expect(lic.modules).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL", "CONTRACT_LABOUR"]);
    expect(lic.limits).toEqual({ employees: 3, contractors: 1, contractWorkers: 2 });

    const { Business } = await import("@/models/Business");
    const biz = await Business.findById(a).lean<Ctx>();
    expect(biz.maxEmployees).toBe(3);
    expect(biz.plan).toBe("GROWTH");
    expect(new Date(biz.subscriptionEndsAt).getTime()).toBe(expiryInstant(lic.validTo!).getTime());

    expect((await activateLicence(a, keyA, actor)).alreadyActive).toBe(true);
    const { License } = await import("@/models/License");
    expect(await License.countDocuments({ businessId: a })).toBe(2); // the expired attempt's issued row and this one

    // The other company is untouched.
    expect((await effectiveLicence(b)).source).toBe("LEGACY");
  });

  it("puts the licensed modules in the sign-in token and refuses an unlicensed screen, even to the owner", async () => {
    const { login } = await import("@/lib/services/authService");
    const { verifyAccessToken } = await import("@/lib/auth/tokens");
    const { contextFromPayload, requirePermission, hasPermission } = await import("@/lib/auth/context");

    const res = await login({ email: "owner@licence-a.test", password: "Str0ng!Passw0rd" }, {});
    const ctx = contextFromPayload(verifyAccessToken(res.accessToken));
    expect(ctx.modules).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL", "CONTRACT_LABOUR"]);
    expect(() => requirePermission(ctx, "hr-payroll.view")).not.toThrow();
    expect(() => requirePermission(ctx, "hr-job-openings.view")).toThrowError(/does not include/);
    expect(hasPermission(ctx, "hr-letters.view")).toBe(false);
    expect(hasPermission(ctx, "hr-employees.view")).toBe(true);

    // Another company keeps everything.
    const other = await login({ email: "owner@licence-b.test", password: "Str0ng!Passw0rd" }, {});
    expect(contextFromPayload(verifyAccessToken(other.accessToken)).modules).toContain("TALENT");
  });

  it("limits active employees, contractors and contract workers separately", async () => {
    const { assertWithinLimit, usageFor } = await svc();
    const { Employee } = await import("@/models/hr");
    const { getResource } = await import("@/lib/resources/registry");
    const { createResourceRecord, updateResourceRecord } = await import("@/lib/resources/handlers");

    // Employees: 3 allowed; someone who left frees a seat.
    for (const n of [1, 2, 3]) await Employee.create({ businessId: a, name: `Emp ${n}`, employeeCode: `E${n}`, dateOfJoining: new Date("2025-01-01") });
    await expect(assertWithinLimit(a, "employees", 1)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
    await Employee.updateOne({ businessId: a, employeeCode: "E3" }, { $set: { employmentStatus: "RESIGNED" } });
    await expect(assertWithinLimit(a, "employees", 1)).resolves.toBeUndefined();
    await expect(assertWithinLimit(a, "employees", 2)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });

    // Contractors: 1 allowed.
    const contractors = getResource("hr-contractors")!;
    const workers = getResource("hr-contract-workers")!;
    await createResourceRecord(contractors, aCtx, { name: "First Contractor" });
    await expect(createResourceRecord(contractors, aCtx, { name: "Second Contractor" })).rejects.toMatchObject({ code: "CONTRACTOR_LIMIT_REACHED" });

    // Workers: 2 allowed, counted on their own.
    const { Contractor } = await import("@/models/contractLabour");
    const cid = String((await Contractor.findOne({ businessId: a, name: "First Contractor" }).lean<Ctx>())._id);
    for (const [n, phone] of [["One", "9876500001"], ["Two", "9876500002"]]) {
      await createResourceRecord(workers, aCtx, { name: `Worker ${n}`, phone, contractorIds: [cid] });
    }
    await expect(createResourceRecord(workers, aCtx, { name: "Worker Three", phone: "9876500003", contractorIds: [cid] })).rejects.toMatchObject({ code: "CONTRACT_WORKER_LIMIT_REACHED" });

    expect(await usageFor(a)).toEqual({ employees: 2, contractors: 1, contractWorkers: 2 });

    // Switching an inactive worker back on counts too.
    const { ContractWorker } = await import("@/models/contractLabour");
    const w = await ContractWorker.findOne({ businessId: a, name: "Worker Two" }).lean<Ctx>();
    await ContractWorker.updateOne({ _id: w._id }, { $set: { status: "INACTIVE" } });
    await createResourceRecord(workers, aCtx, { name: "Worker Three", phone: "9876500003", contractorIds: [cid] });
    await expect(updateResourceRecord(workers, aCtx, String(w._id), { status: "ACTIVE" })).rejects.toMatchObject({ code: "CONTRACT_WORKER_LIMIT_REACHED" });

    // An employee moved back from resigned onto the rolls takes a seat too.
    await Employee.create({ businessId: a, name: "Emp 4", employeeCode: "E4", dateOfJoining: new Date("2025-01-01") });
    const left = await Employee.findOne({ businessId: a, employeeCode: "E3" }).lean<Ctx>();
    await expect(updateResourceRecord(getResource("hr-employees")!, aCtx, String(left._id), { employmentStatus: "CONFIRMED" })).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
  });

  it("renews from the day after the old licence ends, replaces it, and refuses an older key", async () => {
    const { issueLicence, activateLicence, effectiveLicence, licenceRecords } = await svc();
    const before = await effectiveLicence(a);

    const renewal = await issueLicence({
      businessId: String(a), deployment: "HOSTED", type: "RENEWAL", plan: "GROWTH", products: ["HRMS"], modules: ["PAYROLL", "CONTRACT_LABOUR", "TALENT"],
      limits: { employees: 10, contractors: 5, contractWorkers: 20 }, validTo: ymd(365 * 2), notes: "",
    });
    const next = new Date(`${before.validTo}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    expect(renewal.record.validFrom).toBe(next.toISOString().slice(0, 10));

    // A key that ends sooner than what the company already has is refused.
    const shorter = await issueLicence({ businessId: String(a), deployment: "HOSTED", type: "RENEWAL", plan: "GROWTH", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: null, contractors: null, contractWorkers: null }, validFrom: ymd(-5), validTo: ymd(30), notes: "" });
    await expect(activateLicence(a, shorter.key, actor)).rejects.toMatchObject({ code: "LICENCE_OLDER" });

    await activateLicence(a, renewal.key, actor);
    const lic = await effectiveLicence(a);
    expect(lic.licenceId).toBe(renewal.licenceId);
    expect(lic.modules).toContain("TALENT");
    expect(lic.limits.employees).toBe(10);

    const statuses = (await licenceRecords(a)).map((r) => [r.record.id, r.record.status]);
    expect(statuses.find(([id]) => id === licenceA)![1]).toBe("SUPERSEDED");
    // The replaced key can't be entered again.
    await expect(activateLicence(a, keyA, actor)).rejects.toMatchObject({ code: "LICENCE_SUPERSEDED" });
  });

  it("revokes the active licence: access ends and the key can't come back", async () => {
    const { effectiveLicence, revokeLicence, activateLicence, licenceRecords } = await svc();
    const active = (await effectiveLicence(a)).licenceId!;
    const key = (await licenceRecords(a)).find((r) => r.record.id === active)!.record.key;
    await revokeLicence(a, active, "Payment bounced", actor);

    const { Business } = await import("@/models/Business");
    expect(new Date((await Business.findById(a).lean<Ctx>()).subscriptionEndsAt).getTime()).toBeLessThan(Date.now());
    expect((await effectiveLicence(a)).expired).toBe(true);
    await expect(activateLicence(a, key, actor)).rejects.toMatchObject({ code: "LICENCE_REVOKED" });

    // Signing in is refused while the licence is revoked.
    const { login } = await import("@/lib/services/authService");
    await expect(login({ email: "owner@licence-a.test", password: "Str0ng!Passw0rd" }, {})).rejects.toMatchObject({ code: "LICENCE_EXPIRED" });
  });

  it("issues an on-premise key with no workspace, which a company then activates", async () => {
    const { issueLicence, activateLicence, effectiveLicence } = await svc();
    const onPrem = await issueLicence({
      companyName: "Licence B Pvt Ltd", companyEmail: "OWNER@licence-b.test", deployment: "ONPREM", type: "NEW", plan: "ENTERPRISE", products: ["HRMS"],
      modules: ["LEAVE"], limits: { employees: 100, contractors: null, contractWorkers: null }, validTo: ymd(365), notes: "",
    });
    const { License } = await import("@/models/License");
    expect(await License.countDocuments({ businessId: null })).toBe(1);

    await activateLicence(b, onPrem.key, actor);
    const lic = await effectiveLicence(b);
    expect(lic.source).toBe("KEY");
    expect(lic.modules).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE"]);
    expect(lic.limits.contractors).toBeNull(); // not licensed, so no limit is stored
  });

  it("finds the key's expiry for the every-call check, and renews from the public screen by the key alone", async () => {
    const { keyExpiry, issueLicence, renewWithKey, effectiveLicence, clearLicenceCache } = await svc();
    clearLicenceCache(b);
    const exp = await keyExpiry(b);
    expect(exp).not.toBeNull();
    expect(exp!).toBeGreaterThan(Date.now());
    // A workspace with no key is not held to the licence guard.
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const c = new Types.ObjectId((await provisionWorkspace({ legalName: "Plain Co", ownerName: "O", email: "owner@plain.test", password: "Str0ng!Passw0rd", country: "India", currency: "INR", timeZone: "Asia/Kolkata", financialYearStartMonth: 4, products: ["HRMS"], plan: "STARTER", maxEmployees: 5, subscriptionEndsAt: null })).businessId);
    expect(await keyExpiry(c)).toBeNull();

    const renewal = await issueLicence({ businessId: String(b), deployment: "HOSTED", type: "RENEWAL", plan: "ENTERPRISE", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 100, contractors: null, contractWorkers: null }, validTo: ymd(800), notes: "" });
    const res = await renewWithKey(renewal.key);
    expect(res.company).toBe("Licence B Pvt Ltd");
    expect((await effectiveLicence(b)).validTo).toBe(ymd(800));
    await expect(renewWithKey("not a key at all, just text that is long enough")).rejects.toMatchObject({ code: "LICENCE_INVALID" });
  });

  it("an expired key stops every API call, signs the user out, refuses sign-in, and a renewal opens it again with the data intact", async () => {
    const { activateLicence, issueLicence, clearLicenceCache } = await svc();
    const { assertLicenceLive } = await import("@/lib/licence/guard");
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { withApiHandler } = await import("@/lib/http/withApiHandler");
    const { NextRequest } = await import("next/server");
    const { vi } = await import("vitest");
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { login } = await import("@/lib/services/authService");
    const { Employee } = await import("@/models/hr");

    const d = new Types.ObjectId((await provisionWorkspace({ legalName: "Expiry Co", ownerName: "O", email: "owner@expiry.test", password: "Str0ng!Passw0rd", country: "India", currency: "INR", timeZone: "Asia/Kolkata", financialYearStartMonth: 4, products: ["HRMS"], plan: "STARTER", maxEmployees: 5, subscriptionEndsAt: null })).businessId);
    await Employee.create({ businessId: d, name: "Kept Person", employeeCode: "K1", dateOfJoining: new Date("2025-01-01") });
    const first = await issueLicence({ businessId: String(d), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(30), notes: "" });
    await activateLicence(d, first.key, actor);

    // A fresh token each time (the clock moves later, and a 15-minute token would simply have lapsed).
    const call = (path: string) => {
      const token = signAccessToken({ sub: String(new Types.ObjectId()), businessId: String(d), roleId: String(new Types.ObjectId()), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] });
      return new NextRequest(`http://localhost${path}`, { headers: { cookie: `erp_access_token=${token}` } });
    };

    clearLicenceCache();
    await expect(assertLicenceLive(call("/api/hr/leaves"))).resolves.toBeUndefined();

    // Sixty days on: expired.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 60 * 86_400_000);
      clearLicenceCache();
      await expect(assertLicenceLive(call("/api/hr/leaves"))).rejects.toMatchObject({ code: "LICENCE_EXPIRED" });
      // Renewing and signing in stay open.
      await expect(assertLicenceLive(call("/api/licence/renew"))).resolves.toBeUndefined();
      await expect(assertLicenceLive(call("/api/auth/login"))).resolves.toBeUndefined();

      // The wrapper answers 403 and clears the cookies.
      const handler = withApiHandler(async () => new Response("never reached"));
      const res = await handler(call("/api/hr/leaves"), { params: Promise.resolve({}) });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("LICENCE_EXPIRED");
      expect(res.headers.get("set-cookie") ?? "").toContain("erp_access_token=;");

      // Nobody can sign in.
      await expect(login({ email: "owner@expiry.test", password: "Str0ng!Passw0rd" }, {})).rejects.toMatchObject({ code: "LICENCE_EXPIRED" });

      // A renewal from the day after the old end date opens it again.
      const renewal = await issueLicence({ businessId: String(d), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(60 + 365), notes: "" });
      await activateLicence(d, renewal.key, actor);
      clearLicenceCache();
      await expect(assertLicenceLive(call("/api/hr/leaves"))).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(await Employee.countDocuments({ businessId: d, employeeCode: "K1" })).toBe(1);
  });
});
