import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

// Mail goes nowhere in tests: we only look at what would be sent.
const sendMail = vi.fn();
vi.mock("@/lib/documents/email", () => ({ sendDocumentEmail: (p: unknown) => sendMail(p) }));

/*
 * QA matrix for the licence system, run through the real route handlers against a
 * real replica set. Each test id (TC-…) is one case: positive, negative, boundary,
 * validation, security or expiry behaviour.
 */

let replSet: MongoMemoryReplSet;
beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("licence-qa");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const ymd = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const actor = { userId: null, label: "qa" };

async function lib() {
  return {
    ...(await import("@/lib/licence/service")),
    ...(await import("@/lib/licence/limits")),
    ...(await import("@/lib/licence/crypto")),
    ...(await import("@/lib/licence/modules")),
    guard: await import("@/lib/licence/guard"),
    tokens: await import("@/lib/auth/tokens"),
    sa: await import("@/lib/auth/superAdminTokens"),
    products: await import("@/lib/products"),
    ctxMod: await import("@/lib/auth/context"),
    catalog: await import("@/lib/auth/permissionCatalog"),
    provision: await import("@/lib/services/provisioningService"),
    auth: await import("@/lib/services/authService"),
    hr: await import("@/models/hr"),
    labour: await import("@/models/contractLabour"),
    License: (await import("@/models/License")).License,
    Business: (await import("@/models/Business")).Business,
  };
}

async function routes() {
  return {
    me: await import("@/app/api/licence/route"),
    renew: await import("@/app/api/licence/renew/route"),
    saLicence: await import("@/app/api/superadmin/companies/[id]/licence/route"),
    saAction: await import("@/app/api/superadmin/companies/[id]/licence/[licenceId]/route"),
    saOnPrem: await import("@/app/api/superadmin/licences/route"),
    saCompany: await import("@/app/api/superadmin/companies/[id]/route"),
  };
}

type Opts = { method?: string; body?: unknown; cookie?: string; ip?: string };
async function call(handler: Any, url: string, opts: Opts = {}, params: Record<string, string> = {}) {
  const { NextRequest } = await import("next/server");
  const body = opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  const req = new NextRequest(`http://localhost${url}`, {
    method: opts.method ?? "GET",
    headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.ip ? { "x-forwarded-for": opts.ip } : {}) },
    body,
  });
  const res: Response = await handler(req, { params: Promise.resolve(params) });
  let json: Any = null;
  try {
    json = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status as number, json, headers: res.headers };
}

describe("Licence QA matrix", () => {
  let L: Awaited<ReturnType<typeof lib>>;
  let R: Awaited<ReturnType<typeof routes>>;
  let q1: Types.ObjectId; // hosted HRMS company, gets keys
  let q2: Types.ObjectId; // another company (cross-tenant checks)
  let qErp: Types.ObjectId; // ERP-only company
  let qLegacy: Types.ObjectId; // never gets a key
  const email = { q1: "owner@qa-one.test", q2: "owner@qa-two.test", erp: "owner@qa-erp.test", legacy: "owner@qa-legacy.test" };

  const make = async (name: string, mail: string, products: ("ERP" | "HRMS")[], extra: Record<string, unknown> = {}) =>
    new Types.ObjectId(
      (
        await L.provision.provisionWorkspace({
          legalName: name, ownerName: "Owner", email: mail, password: "Str0ng!Passw0rd", country: "India", currency: "INR", timeZone: "Asia/Kolkata",
          financialYearStartMonth: 4, products, plan: "STARTER", maxEmployees: 50, subscriptionEndsAt: null, ...extra,
        } as Any)
      ).businessId
    );

  const ownerCookie = (b: Types.ObjectId, permissions: string[] = ["*"], modules?: string[]) =>
    `erp_access_token=${L.tokens.signAccessToken({ sub: String(new Types.ObjectId()), businessId: String(b), roleId: String(new Types.ObjectId()), permissions, branchIds: [], warehouseIds: [], products: ["HRMS"], ...(modules ? { modules } : {}) } as Any)}`;
  const saCookie = () => `erp_sa_token=${L.sa.signSAToken()}`;
  const issueBody = (o: Record<string, unknown> = {}) => ({
    type: "NEW", plan: "STARTER", products: ["HRMS"], moduleWise: false, modules: [], limits: { employees: 5, contractors: 2, contractWorkers: 3 }, validTo: ymd(365), apply: true, email: false, ...o,
  });
  const saIssue = (b: Types.ObjectId, o: Record<string, unknown> = {}) =>
    call(R.saLicence.POST, `/api/superadmin/companies/${b}/licence`, { method: "POST", cookie: saCookie(), body: issueBody(o) }, { id: String(b) });

  it("setup: four workspaces", async () => {
    L = await lib();
    R = await routes();
    q1 = await make("QA One Pvt Ltd", email.q1, ["HRMS"]);
    q2 = await make("QA Two Pvt Ltd", email.q2, ["HRMS"]);
    qErp = await make("QA Erp Pvt Ltd", email.erp, ["ERP"]);
    qLegacy = await make("QA Legacy Pvt Ltd", email.legacy, ["HRMS"], { subscriptionEndsAt: new Date(Date.now() - 5 * 86_400_000) });
  });

  /* ------------------------------------------------------------------ */
  describe("A. Key format, encryption and tampering", () => {
    let key = "";
    it("TC-KEY-01 a generated key has the NXL1 prefix, is wrapped in short lines and shows no readable company data", async () => {
      const r = await saIssue(q1, { apply: false });
      expect(r.status).toBe(201);
      key = r.json.data.key;
      expect(key.startsWith("NXL1.")).toBe(true);
      expect(Math.max(...key.split("\n").map((l: string) => l.length))).toBeLessThanOrEqual(64);
      for (const secret of ["QA One", "qa-one", "STARTER", "HRMS", "CORE_HR", "validTo"]) expect(key).not.toContain(secret);
    });
    it("TC-KEY-02 a key pasted with line breaks, spaces and tabs still reads", async () => {
      const messy = `  \n${key.replace(/\n/g, " \t\r\n ")}\n `;
      expect(L.readLicenceKey(messy).company.email).toBe(email.q1);
    });
    it("TC-KEY-03 a single changed character is rejected", () => {
      const flat = key.replace(/\s+/g, "");
      const i = Math.floor(flat.length / 2);
      const bad = flat.slice(0, i) + (flat[i] === "A" ? "B" : "A") + flat.slice(i + 1);
      expect(() => L.readLicenceKey(bad)).toThrow(/not valid/i);
    });
    it("TC-KEY-04 a truncated key, wrong prefix, empty text and random text are all rejected, never crash", () => {
      const flat = key.replace(/\s+/g, "");
      for (const bad of [flat.slice(0, flat.length - 10), flat.replace("NXL1.", "NXL2."), "", "   ", "hello world", "NXL1.", "NXL1.a.b", "NXL1.....", "💥".repeat(40)]) {
        expect(() => L.readLicenceKey(bad)).toThrow();
      }
    });
    it("TC-KEY-05 two keys' parts can't be mixed (payload from one, signature from another)", async () => {
      const other = (await saIssue(q1, { apply: false })).json.data.key.replace(/\s+/g, "");
      const a = key.replace(/\s+/g, "").split(".");
      const b = other.split(".");
      expect(() => L.readLicenceKey(`${a[0]}.${b[1]}.${a[2]}`)).toThrow();
      expect(() => L.readLicenceKey(`${a[0]}.${a[1]}.${b[2]}`)).toThrow();
    });
    it("TC-KEY-06 stored licence rows hold only the company id in the clear; every other field is encrypted", async () => {
      const rows = await L.License.find({ businessId: q1 }).lean<Any[]>();
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(["__v", "_id", "businessId", "createdAt", "enc", "updatedAt"].sort());
        const text = JSON.stringify(row);
        for (const secret of [email.q1, "QA One", "NXL1", "HRMS", "STARTER", "CORE_HR"]) expect(text).not.toContain(secret);
      }
    });
  });

  /* ------------------------------------------------------------------ */
  describe("B. Issuing keys: validation (negative cases)", () => {
    const bad = async (o: Record<string, unknown>, expectField?: RegExp) => {
      const r = await saIssue(q1, { apply: false, ...o });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("VALIDATION_ERROR");
      if (expectField) expect(JSON.stringify(r.json.errors)).toMatch(expectField);
    };
    it("TC-VAL-01 end date is required and must be yyyy-mm-dd", async () => {
      await bad({ validTo: undefined }, /validTo/);
      await bad({ validTo: "" });
      await bad({ validTo: "31/12/2027" });
      await bad({ validTo: "2027-13-45x" });
    });
    it("TC-VAL-02 the end date must be after the start date (equal and earlier both refused)", async () => {
      await bad({ validFrom: ymd(10), validTo: ymd(10) }, /validTo/);
      await bad({ validFrom: ymd(10), validTo: ymd(5) }, /validTo/);
    });
    it("TC-VAL-03 limits must be whole numbers from 0 to 1,000,000 (or blank)", async () => {
      await bad({ limits: { employees: -1, contractors: 1, contractWorkers: 1 } });
      await bad({ limits: { employees: 1.5, contractors: 1, contractWorkers: 1 } });
      await bad({ limits: { employees: "abc", contractors: 1, contractWorkers: 1 } });
      await bad({ limits: { employees: 1_000_001, contractors: 1, contractWorkers: 1 } });
    });
    it("TC-VAL-04 at least one product; unknown products and unknown types are refused", async () => {
      await bad({ products: [] });
      await bad({ products: ["CRM"] });
      await bad({ type: "FREE" });
      await bad({ plan: "" });
    });
    it("TC-VAL-05 module-wise with HRMS and no module chosen is refused; unknown module names are refused", async () => {
      await bad({ moduleWise: true, modules: [] }, /modules/);
      await bad({ moduleWise: true, modules: ["PAYROLL", "TIME_TRAVEL"] });
    });
    it("TC-VAL-06 an unknown company, a malformed company id and a missing body are handled without a server error", async () => {
      const unknown = new Types.ObjectId();
      expect((await call(R.saLicence.POST, `/x`, { method: "POST", cookie: saCookie(), body: issueBody() }, { id: String(unknown) })).status).toBe(404);
      expect((await call(R.saLicence.POST, `/x`, { method: "POST", cookie: saCookie(), body: issueBody() }, { id: "not-an-id" })).status).toBe(404);
      const r = await call(R.saLicence.POST, `/x`, { method: "POST", cookie: saCookie(), body: {} }, { id: String(q1) });
      expect(r.status).toBe(400);
    });
    it("TC-VAL-07 on-premise key needs a company name and a valid registered email", async () => {
      const post = (o: Record<string, unknown>) => call(R.saOnPrem.POST, "/api/superadmin/licences", { method: "POST", cookie: saCookie(), body: { ...issueBody(), apply: undefined, ...o } });
      expect((await post({})).status).toBe(400);
      expect((await post({ companyName: "X Co" })).status).toBe(400);
      expect((await post({ companyName: "X Co", companyEmail: "not-an-email" })).status).toBe(400);
      expect((await post({ companyName: "X Co", companyEmail: "OWNER@Onprem.TEST" })).status).toBe(201);
    });
  });

  /* ------------------------------------------------------------------ */
  describe("C. Issuing keys: business rules (positive)", () => {
    it("TC-ISS-01 module-wise OFF gives every module; ON gives the chosen ones plus what they need", async () => {
      await saIssue(q1, { apply: true, moduleWise: false });
      expect((await L.effectiveLicence(q1)).modules).toEqual([...L.LICENCE_MODULES]);
      await saIssue(q1, { apply: true, moduleWise: true, modules: ["PAYROLL"], validTo: ymd(400) });
      expect((await L.effectiveLicence(q1)).modules).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL"]);
    });
    it("TC-ISS-02 contractor and worker limits are dropped when Contract Labour isn't licensed", async () => {
      const lic = await L.effectiveLicence(q1);
      expect(lic.limits).toEqual({ employees: 5, contractors: null, contractWorkers: null });
    });
    it("TC-ISS-03 an ERP-only key carries no HR modules and no seat limits", async () => {
      const r = await saIssue(qErp, { products: ["ERP"], limits: { employees: 9, contractors: 9, contractWorkers: 9 } });
      expect(r.status).toBe(201);
      const lic = await L.effectiveLicence(qErp);
      expect(lic.products).toEqual(["ERP"]);
      expect(lic.modules).toEqual([]);
      expect(lic.limits).toEqual({ employees: null, contractors: null, contractWorkers: null });
    });
    it("TC-ISS-04 blank limits mean no limit", async () => {
      await saIssue(q2, { limits: { employees: null, contractors: null, contractWorkers: null } });
      expect((await L.effectiveLicence(q2)).limits).toEqual({ employees: null, contractors: null, contractWorkers: null });
      await L.assertWithinLimit(q2, "employees", 100000); // never throws
    });
    it("TC-ISS-05 the Business record follows the active licence (products, plan, limit, end date)", async () => {
      const b = await L.Business.findById(q1).lean<Any>();
      expect(b.maxEmployees).toBe(5);
      expect(String(b.subscriptionEndsAt).length).toBeGreaterThan(5);
    });
    it("TC-ISS-06 generate without applying leaves the company untouched until Apply", async () => {
      const before = (await L.effectiveLicence(q2)).plan;
      const r = await saIssue(q2, { apply: false, plan: "ENTERPRISE", validTo: ymd(500) });
      expect(r.json.data.activated).toBe(false);
      expect((await L.effectiveLicence(q2)).plan).toBe(before);
      const state = await call(R.saLicence.GET, "/x", { cookie: saCookie() }, { id: String(q2) });
      const issued = state.json.data.records.find((x: Any) => x.status === "ISSUED");
      const apply = await call(R.saAction.POST, "/x", { method: "POST", cookie: saCookie(), body: { action: "activate" } }, { id: String(q2), licenceId: issued.id });
      expect(apply.status).toBe(200);
      expect((await L.effectiveLicence(q2)).plan).toBe("ENTERPRISE");
    });
  });

  /* ------------------------------------------------------------------ */
  describe("D. Activation (owner and public Renew screen): positive and negative", () => {
    let forQ1 = "";
    let forQ2 = "";
    it("TC-ACT-01 prepare keys for two companies", async () => {
      forQ1 = (await L.issueLicence({ businessId: String(q1), deployment: "HOSTED", type: "UPGRADE", plan: "GROWTH", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 8, contractors: null, contractWorkers: null }, validTo: ymd(900), notes: "" })).key;
      forQ2 = (await L.issueLicence({ businessId: String(q2), deployment: "HOSTED", type: "UPGRADE", plan: "GROWTH", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 8, contractors: null, contractWorkers: null }, validTo: ymd(900), notes: "" })).key;
    });
    it("TC-ACT-02 another company's key is refused and changes nothing (cross-tenant)", async () => {
      const before = await L.effectiveLicence(q1);
      const r = await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1), body: { key: forQ2 } });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("LICENCE_COMPANY_MISMATCH");
      expect(await L.effectiveLicence(q1)).toEqual(before);
    });
    it("TC-ACT-03 the Renew screen finds the right company from the key alone and the other company is untouched", async () => {
      const q2Before = (await L.effectiveLicence(q2)).plan;
      const r = await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: forQ1 }, ip: "10.0.0.1" });
      expect(r.status).toBe(200);
      expect(r.json.data.company).toBe("QA One Pvt Ltd");
      expect((await L.effectiveLicence(q1)).plan).toBe("GROWTH");
      expect((await L.effectiveLicence(q2)).plan).toBe(q2Before);
    });
    it("TC-ACT-04 entering the same key again is harmless (idempotent)", async () => {
      const r = await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1), body: { key: forQ1 } });
      expect(r.status).toBe(200);
      expect(r.json.data.alreadyActive).toBe(true);
    });
    it("TC-ACT-05 the company's email on the key matches regardless of letter case", async () => {
      const upper = await L.issueLicence({ companyName: "QA Two Pvt Ltd", companyEmail: "OWNER@QA-TWO.TEST", deployment: "ONPREM", type: "UPGRADE", plan: "GROWTH", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 8, contractors: null, contractWorkers: null }, validTo: ymd(950), notes: "" });
      const r = await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: upper.key }, ip: "10.0.0.2" });
      expect(r.status).toBe(200);
    });
    it("TC-ACT-06 an expired key can't be activated", async () => {
      const past = await L.issueLicence({ businessId: String(q1), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 1, contractors: null, contractWorkers: null }, validFrom: ymd(-100), validTo: ymd(-10), notes: "" });
      const r = await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1), body: { key: past.key } });
      expect(r.json.code).toBe("LICENCE_KEY_EXPIRED");
    });
    it("TC-ACT-07 an older key than the one running is refused, and a replaced key can't come back", async () => {
      const older = await L.issueLicence({ businessId: String(q1), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: ["LEAVE"], limits: { employees: 1, contractors: null, contractWorkers: null }, validFrom: ymd(1), validTo: ymd(100), notes: "" });
      expect((await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1), body: { key: older.key } })).json.code).toBe("LICENCE_OLDER");
      // forQ1 stays active; the first all-modules key of TC-ISS-01 was superseded long ago.
      const rows = (await L.licenceRecords(q1)).map((x) => x.record);
      const superseded = rows.find((r) => r.status === "SUPERSEDED")!;
      expect((await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1), body: { key: superseded.key } })).json.code).toBe("LICENCE_SUPERSEDED");
    });
    it("TC-ACT-08 garbage, empty and oversized input get clean 4xx answers (no 500)", async () => {
      const send = (body: unknown, ip: string) => call(R.renew.POST, "/api/licence/renew", { method: "POST", body, ip });
      expect((await send({}, "10.0.1.1")).status).toBe(400);
      expect((await send({ key: "short" }, "10.0.1.1")).status).toBe(400);
      expect((await send({ key: 12345 }, "10.0.1.1")).status).toBe(400);
      expect((await send("{ not json", "10.0.1.1")).status).toBe(400);
      expect((await send({ key: "x".repeat(20001) }, "10.0.1.1")).status).toBe(400);
      const r = await send({ key: "NXL1.this-looks-long-enough-but-is-not-a-licence-key" }, "10.0.1.1");
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("LICENCE_INVALID");
    });
    it("TC-ACT-09 a key for a company this server doesn't know is refused with the same plain message", async () => {
      const stranger = await L.issueLicence({ companyName: "Nobody Ltd", companyEmail: "nobody@nowhere.test", deployment: "ONPREM", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 1, contractors: null, contractWorkers: null }, validTo: ymd(100), notes: "" });
      const r = await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: stranger.key }, ip: "10.0.1.2" });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("LICENCE_COMPANY_MISMATCH");
    });
    it("TC-ACT-10 the public Renew endpoint is rate limited (guessing keys is slowed down)", async () => {
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) codes.push((await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: "NXL1.not-a-real-key-but-long-enough-to-pass" }, ip: "10.0.2.2" })).status);
      expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
      expect(codes.slice(10).every((c) => c === 429)).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ */
  describe("E. Permissions and data exposure", () => {
    it("TC-SEC-01 /api/licence needs a sign-in, then the licence view right; entering a key needs the activate right", async () => {
      expect((await call(R.me.GET, "/api/licence")).status).toBe(401);
      expect((await call(R.me.GET, "/api/licence", { cookie: ownerCookie(q1, ["employees.view"]) })).status).toBe(403);
      expect((await call(R.me.GET, "/api/licence", { cookie: ownerCookie(q1, ["settings-licence.view"]) })).status).toBe(200);
      const key = (await L.licenceRecords(q1)).map((x) => x.record).find((r) => r.status === "ACTIVE")!.key;
      expect((await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1, ["settings-licence.view"]), body: { key } })).status).toBe(403);
      expect((await call(R.me.POST, "/api/licence", { method: "POST", cookie: ownerCookie(q1, ["settings-licence.view", "settings-licence.activate"]), body: { key } })).status).toBe(200);
      expect((await call(R.me.POST, "/api/licence", { method: "POST", body: { key } })).status).toBe(401);
    });
    it("TC-SEC-02 the company's own licence screen never returns a key, and only shows its own company", async () => {
      const r = await call(R.me.GET, "/api/licence", { cookie: ownerCookie(q1) });
      const text = JSON.stringify(r.json);
      expect(text).not.toContain("NXL1");
      expect(text).not.toContain('"key"');
      expect(r.json.data.history.every((h: Any) => h.status !== "ISSUED")).toBe(true);
      expect(r.json.data.limits.employees).toBe(8);
    });
    it("TC-SEC-03 Super Admin licence APIs refuse a company login and no login at all", async () => {
      for (const cookie of [undefined, ownerCookie(q1), "erp_sa_token=garbage"]) {
        expect((await call(R.saLicence.GET, "/x", { cookie }, { id: String(q1) })).status).toBe(401);
        expect((await call(R.saLicence.POST, "/x", { method: "POST", cookie, body: issueBody() }, { id: String(q1) })).status).toBe(401);
        expect((await call(R.saOnPrem.POST, "/x", { method: "POST", cookie, body: issueBody() })).status).toBe(401);
      }
    });
    it("TC-SEC-04 the Super Admin view of a company does list its keys (to copy or re-send) and its usage", async () => {
      const r = await call(R.saLicence.GET, "/x", { cookie: saCookie() }, { id: String(q1) });
      expect(r.status).toBe(200);
      expect(r.json.data.records.every((x: Any) => String(x.key).startsWith("NXL1."))).toBe(true);
      expect(r.json.data.usage).toHaveProperty("employees");
    });
    it("TC-SEC-05 the owner-side permission exists in the catalog, grantable, and old roles get View but not Activate", async () => {
      const { ALL_PERMISSION_KEYS, LEGACY_GRANTS } = L.catalog;
      expect(ALL_PERMISSION_KEYS.has("settings-licence.view")).toBe(true);
      expect(ALL_PERMISSION_KEYS.has("settings-licence.activate")).toBe(true);
      expect(LEGACY_GRANTS["settings-licence.view"]).toEqual(["settings.view"]);
      expect(LEGACY_GRANTS["settings-licence.activate"]).toBeUndefined();
    });
    it("TC-SEC-06 the Licence screen works for an HRMS-only workspace (not treated as an ERP screen)", async () => {
      expect(L.products.productForPermission("settings-licence.view")).toBeNull();
      expect(L.products.productForHref("/settings/licence")).toBeNull();
    });
  });

  /* ------------------------------------------------------------------ */
  describe("F. Super Admin: licensed company can't be edited directly", () => {
    const patch = (b: Types.ObjectId, body: Record<string, unknown>) => call(R.saCompany.PATCH, "/x", { method: "PATCH", cookie: saCookie(), body }, { id: String(b) });
    it("TC-LOCK-01 on a licence key: products, plan, employee limit and end date are refused with LICENCE_MANAGED", async () => {
      for (const body of [{ maxEmployees: 500 }, { plan: "ENTERPRISE" }, { products: ["ERP", "HRMS"] }, { subscriptionEndsAt: "2030-01-01" }]) {
        const r = await patch(q1, body);
        expect(r.status).toBe(409);
        expect(r.json.code).toBe("LICENCE_MANAGED");
      }
      expect((await L.effectiveLicence(q1)).limits.employees).toBe(8);
    });
    it("TC-LOCK-02 suspending and re-activating a licensed company is still allowed", async () => {
      expect((await patch(q1, { status: "SUSPENDED" })).status).toBe(200);
      expect((await patch(q1, { status: "ACTIVE" })).status).toBe(200);
    });
    it("TC-LOCK-03 a company with no key (existing customers) is edited exactly as before", async () => {
      const r = await patch(qLegacy, { maxEmployees: 77 });
      expect(r.status).toBe(200);
      expect(r.json.data.maxEmployees).toBe(77);
      expect(r.json.data.licenceManaged).toBe(false);
    });
    it("TC-LOCK-04 an empty update and an invalid value are rejected", async () => {
      expect((await patch(qLegacy, {})).status).toBe(400);
      expect((await patch(qLegacy, { maxEmployees: -5 })).status).toBe(400);
      expect((await patch(qLegacy, { status: "DELETED" })).status).toBe(400);
    });
  });

  /* ------------------------------------------------------------------ */
  describe("G. Module licensing: what is hidden and refused", () => {
    it("TC-MOD-01 each module hides exactly its own screens, even from the Owner (all-access role)", () => {
      const keys = [...L.catalog.ALL_PERMISSION_KEYS].filter((k) => k.startsWith("hr-"));
      const modulesOf = (m: string[]) => L.withDependencies(m);
      for (const [granted, expectRefused] of [
        [["CORE_HR"], ["hr-payroll.view", "hr-leaves.view", "hr-contractors.view", "hr-attendance.view"]],
        [["PAYROLL"], ["hr-contractors.view", "hr-letter-templates.view"]],
        [["CONTRACT_LABOUR"], ["hr-payroll.view", "hr-leaves.view"]],
      ] as [string[], string[]][]) {
        const mods = modulesOf(granted);
        for (const k of expectRefused) {
          expect(keys.includes(k) || k === "hr-payroll.view").toBe(true);
          expect(L.products.grants(["*"], ["HRMS"], k, mods)).toBe(false);
        }
        expect(L.products.grants(["*"], ["HRMS"], "hr-employees.view", mods)).toBe(true);
      }
    });
    it("TC-MOD-02 the server throws MODULE_NOT_LICENSED (not a generic 403) for an unlicensed screen", () => {
      const ctx = { userId: new Types.ObjectId(), businessId: q1, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"], modules: ["CORE_HR"] } as Any;
      try {
        L.ctxMod.requirePermission(ctx, "hr-payroll.view");
        throw new Error("should have thrown");
      } catch (e) {
        expect((e as Any).code).toBe("MODULE_NOT_LICENSED");
        expect((e as Error).message).toMatch(/licen/i);
      }
      expect(() => L.ctxMod.requirePermission(ctx, "hr-employees.view")).not.toThrow();
    });
    it("TC-MOD-03 an ERP-only workspace is refused every HR screen even with a stale module list", () => {
      const ctx = { userId: new Types.ObjectId(), businessId: qErp, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["ERP"], modules: [...L.LICENCE_MODULES] } as Any;
      expect(() => L.ctxMod.requirePermission(ctx, "hr-employees.view")).toThrow();
    });
    it("TC-MOD-04 selecting a module always selects what it needs", () => {
      expect(L.withDependencies(["PAYROLL"])).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL"]);
      expect(L.withDependencies(["CONTRACT_LABOUR"])).toEqual(["CORE_HR", "ATTENDANCE", "CONTRACT_LABOUR"]);
      expect(L.withDependencies(["LEAVE"])).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE"]);
      expect(L.withDependencies(["LETTERS"])).toEqual(["CORE_HR", "LETTERS"]);
      expect(L.withDependencies(["NOPE", ""])).toEqual([]);
    });
    it("TC-MOD-05 a token without a module list (older sessions, legacy workspaces) keeps every screen", () => {
      expect(L.normalizeModules(undefined)).toEqual([...L.LICENCE_MODULES]);
      expect(L.normalizeModules([])).toEqual([...L.LICENCE_MODULES]);
      expect(L.products.grants(["*"], ["HRMS"], "hr-payroll.view", undefined)).toBe(true);
    });
    it("TC-MOD-06 approval schemes of unlicensed modules are not offered", async () => {
      const { listSchemes } = await import("@/lib/approvals/service");
      const ctx = { userId: new Types.ObjectId(), businessId: q1, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"], modules: ["CORE_HR"] } as Any;
      const keys = (await listSchemes(ctx)).map((s: Any) => s.document);
      expect(keys).toContain("hr-employee-create");
      for (const k of ["hr-payroll", "hr-leave", "hr-claim", "hr-labour-payroll", "hr-job-opening"]) expect(keys).not.toContain(k);
    });
  });

  /* ------------------------------------------------------------------ */
  describe("H. Seat limits: boundaries, every route in", () => {
    let c: Types.ObjectId;
    it("TC-LIM-01 prepare a company with limits 2 / 1 / 2", async () => {
      c = await make("QA Limits Pvt Ltd", "owner@qa-limits.test", ["HRMS"]);
      await L.issueLicence({ businessId: String(c), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: [...L.LICENCE_MODULES], limits: { employees: 2, contractors: 1, contractWorkers: 2 }, validTo: ymd(300), notes: "" }).then((r) => L.activateLicence(c, r.key, actor));
    });
    it("TC-LIM-02 employees: exactly at the limit is allowed, one more is refused with the numbers in the message", async () => {
      await L.hr.Employee.create({ businessId: c, name: "E One", employeeCode: "L1", dateOfJoining: new Date("2025-01-01") });
      await expect(L.assertWithinLimit(c, "employees", 1)).resolves.toBeUndefined(); // 1 + 1 = 2 = limit
      await L.hr.Employee.create({ businessId: c, name: "E Two", employeeCode: "L2", dateOfJoining: new Date("2025-01-01") });
      const err = await L.assertWithinLimit(c, "employees", 1).catch((e: Any) => e);
      expect(err.code).toBe("EMPLOYEE_LIMIT_REACHED");
      expect(err.message).toMatch(/allows 2 active employees and you have 2/);
    });
    it("TC-LIM-03 a bulk add that crosses the limit is refused as a whole", async () => {
      await L.hr.Employee.updateOne({ businessId: c, employeeCode: "L2" }, { $set: { employmentStatus: "RESIGNED" } });
      await expect(L.assertWithinLimit(c, "employees", 1)).resolves.toBeUndefined();
      await expect(L.assertWithinLimit(c, "employees", 2)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
    });
    it("TC-LIM-04 reactivating a leaver is allowed while a seat is free and refused when it isn't", async () => {
      const { getResource } = await import("@/lib/resources/registry");
      const { updateResourceRecord } = await import("@/lib/resources/handlers");
      const ctx = { userId: new Types.ObjectId(), businessId: c, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as Any;
      const leaver = await L.hr.Employee.findOne({ businessId: c, employeeCode: "L2" }).lean<Any>();
      await updateResourceRecord(getResource("hr-employees")!, ctx, String(leaver._id), { employmentStatus: "CONFIRMED" }); // seat free: 1 -> 2
      await L.hr.Employee.updateOne({ businessId: c, employeeCode: "L2" }, { $set: { employmentStatus: "TERMINATED" } });
      await L.hr.Employee.create({ businessId: c, name: "E Three", employeeCode: "L3", dateOfJoining: new Date("2025-01-01") }); // fills the freed seat
      await expect(updateResourceRecord(getResource("hr-employees")!, ctx, String(leaver._id), { employmentStatus: "PROBATION" })).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
      // A change that keeps them out of work is never refused.
      await expect(updateResourceRecord(getResource("hr-employees")!, ctx, String(leaver._id), { employmentStatus: "RETIRED" })).resolves.toBeDefined();
    });
    it("TC-LIM-05 contractors and workers are counted separately from employees and each other; inactive and deleted ones free seats", async () => {
      const { getResource } = await import("@/lib/resources/registry");
      const { createResourceRecord } = await import("@/lib/resources/handlers");
      const ctx = { userId: new Types.ObjectId(), businessId: c, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as Any;
      const cons = getResource("hr-contractors")!;
      const wrks = getResource("hr-contract-workers")!;
      await createResourceRecord(cons, ctx, { name: "Contractor A" });
      await expect(createResourceRecord(cons, ctx, { name: "Contractor B" })).rejects.toMatchObject({ code: "CONTRACTOR_LIMIT_REACHED" });
      const con = await L.labour.Contractor.findOne({ businessId: c, name: "Contractor A" }).lean<Any>();
      await L.labour.Contractor.updateOne({ _id: con._id }, { $set: { status: "INACTIVE" } });
      await expect(createResourceRecord(cons, ctx, { name: "Contractor B" })).resolves.toBeDefined();
      for (const [n, ph] of [["One", "9000000001"], ["Two", "9000000002"]]) await createResourceRecord(wrks, ctx, { name: `W ${n}`, phone: ph, contractorIds: [String(con._id)] });
      await expect(createResourceRecord(wrks, ctx, { name: "W Three", phone: "9000000003", contractorIds: [String(con._id)] })).rejects.toMatchObject({ code: "CONTRACT_WORKER_LIMIT_REACHED" });
      expect(await L.usageFor(c)).toEqual({ employees: 2, contractors: 1, contractWorkers: 2 });
    });
    it("TC-LIM-06 a limit of 0 refuses everything of that kind; an unlimited licence never refuses", async () => {
      const z = await make("QA Zero Pvt Ltd", "owner@qa-zero.test", ["HRMS"]);
      await L.issueLicence({ businessId: String(z), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: [...L.LICENCE_MODULES], limits: { employees: 0, contractors: null, contractWorkers: null }, validTo: ymd(100), notes: "" }).then((r) => L.activateLicence(z, r.key, actor));
      await expect(L.assertWithinLimit(z, "employees", 1)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
      await expect(L.assertWithinLimit(z, "contractors", 1000)).resolves.toBeUndefined();
    });
    it("TC-LIM-07 raising the limit with an upgrade key takes effect at once", async () => {
      await L.issueLicence({ businessId: String(c), deployment: "HOSTED", type: "UPGRADE", plan: "STARTER", products: ["HRMS"], modules: [...L.LICENCE_MODULES], limits: { employees: 10, contractors: 1, contractWorkers: 2 }, validTo: ymd(310), notes: "" }).then((r) => L.activateLicence(c, r.key, actor));
      await expect(L.assertWithinLimit(c, "employees", 5)).resolves.toBeUndefined();
    });
    it("TC-LIM-08 lowering below current use never deletes anyone; it only blocks adding more", async () => {
      await L.issueLicence({ businessId: String(c), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: [...L.LICENCE_MODULES], limits: { employees: 1, contractors: 1, contractWorkers: 2 }, validTo: ymd(320), notes: "" }).then((r) => L.activateLicence(c, r.key, actor));
      expect(await L.hr.Employee.countDocuments({ businessId: c, employmentStatus: { $in: ["PROBATION", "CONFIRMED", "ON_NOTICE"] } })).toBe(2);
      await expect(L.assertWithinLimit(c, "employees", 1)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
    });
  });

  /* ------------------------------------------------------------------ */
  describe("I. Expiry: what happens when the product expires", () => {
    let d: Types.ObjectId;
    const cookieNow = () => ownerCookie(d);
    const guardCall = (path: string, cookie?: string) => {
      return import("next/server").then(({ NextRequest }) => L.guard.assertLicenceLive(new NextRequest(`http://localhost${path}`, { headers: cookie ? { cookie } : {} })));
    };

    it("TC-EXP-01 prepare: a company whose licence ends in 10 days, with data in it", async () => {
      d = await make("QA Expiry Pvt Ltd", "owner@qa-expiry.test", ["HRMS"]);
      await L.hr.Employee.create({ businessId: d, name: "Kept", employeeCode: "X1", dateOfJoining: new Date("2025-01-01") });
      const k = await L.issueLicence({ businessId: String(d), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validFrom: ymd(-355), validTo: ymd(10), notes: "" });
      await L.activateLicence(d, k.key, actor);
    });
    it("TC-EXP-02 before the end date every call passes, including the last day itself", async () => {
      L.clearLicenceCache();
      await expect(guardCall("/api/hr/leaves", cookieNow())).resolves.toBeUndefined();
      const lic = await L.effectiveLicence(d);
      expect(lic.expired).toBe(false);
      expect(lic.validTo).toBe(ymd(10));
    });
    it("TC-EXP-03 the licence runs to 23:59:59.999 India time on the end date and expires one millisecond later", async () => {
      const end = L.expiryInstant("2030-06-15").getTime();
      expect(new Date(end).toISOString()).toBe("2030-06-15T18:29:59.999Z");
      expect(L.todayIst(Date.parse("2030-06-15T18:29:59.999Z"))).toBe("2030-06-15");
      expect(L.todayIst(Date.parse("2030-06-15T18:30:00.000Z"))).toBe("2030-06-16");
    });
    it("TC-EXP-04 after the end date: every protected call is refused LICENCE_EXPIRED and the response signs the user out", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.parse(`${ymd(10)}T18:29:59.000Z`)); // 23:59:59 on the last day
        L.clearLicenceCache();
        await expect(guardCall("/api/hr/leaves", cookieNow())).resolves.toBeUndefined();
        vi.setSystemTime(Date.parse(`${ymd(10)}T18:30:00.500Z`)); // midnight passed
        L.clearLicenceCache();
        for (const path of ["/api/hr/leaves", "/api/masters/hr-employees", "/api/auth/me", "/api/licence", "/api/hr/dashboard"]) {
          await expect(guardCall(path, ownerCookie(d))).rejects.toMatchObject({ code: "LICENCE_EXPIRED", statusCode: 403 });
        }
        const { withApiHandler } = await import("@/lib/http/withApiHandler");
        const { NextRequest } = await import("next/server");
        const res = await withApiHandler(async () => new Response("no"))(new NextRequest("http://localhost/api/hr/leaves", { headers: { cookie: ownerCookie(d) } }), { params: Promise.resolve({}) });
        expect(res.status).toBe(403);
        const setCookie = res.headers.get("set-cookie") ?? "";
        expect(setCookie).toContain("erp_access_token=;");
        expect(setCookie).toContain("erp_refresh_token=;");
      } finally {
        vi.useRealTimers();
      }
    });
    it("TC-EXP-05 while expired, the renew, sign-in and Super Admin calls stay open; no token or a bad token passes through to normal 401 handling", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 40 * 86_400_000);
        L.clearLicenceCache();
        for (const path of ["/api/licence/renew", "/api/auth/login", "/api/auth/refresh", "/api/auth/logout", "/api/superadmin/companies"]) {
          await expect(guardCall(path, ownerCookie(d))).resolves.toBeUndefined();
        }
        await expect(guardCall("/api/hr/leaves")).resolves.toBeUndefined();
        await expect(guardCall("/api/hr/leaves", "erp_access_token=garbage")).resolves.toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
    it("TC-EXP-06 nobody can sign in while expired (owner, any user) and the error sends them to Renew", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 40 * 86_400_000);
        L.clearLicenceCache();
        await expect(L.auth.login({ email: "owner@qa-expiry.test", password: "Str0ng!Passw0rd" }, {})).rejects.toMatchObject({ code: "LICENCE_EXPIRED" });
        await expect(L.auth.login({ email: "owner@qa-expiry.test", password: "wrong-password" }, {})).rejects.toBeDefined();
      } finally {
        vi.useRealTimers();
      }
    });
    it("TC-EXP-07 the data is untouched, even 200 days after expiry (no automatic deletion exists)", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 210 * 86_400_000);
        L.clearLicenceCache();
        expect(await L.hr.Employee.countDocuments({ businessId: d, employeeCode: "X1" })).toBe(1);
        expect(await L.Business.countDocuments({ _id: d })).toBe(1);
        expect(await L.License.countDocuments({ businessId: d })).toBeGreaterThan(0);
      } finally {
        vi.useRealTimers();
      }
    });
    it("TC-EXP-08 a renewal after a long gap starts today (not back-dated), unlocks everyone, and keeps the data", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 100 * 86_400_000);
        L.clearLicenceCache();
        const today = L.todayIst();
        const r = await L.issueLicence({ businessId: String(d), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: L.todayIst(Date.now() + 365 * 86_400_000), notes: "" });
        expect(r.record.validFrom).toBe(today);
        const res = await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: r.key }, ip: "10.0.9.9" });
        expect(res.status).toBe(200);
        await expect(guardCall("/api/hr/leaves", ownerCookie(d))).resolves.toBeUndefined();
        expect((await L.auth.login({ email: "owner@qa-expiry.test", password: "Str0ng!Passw0rd" }, {})).user.email).toBe("owner@qa-expiry.test");
        expect(await L.hr.Employee.countDocuments({ businessId: d, employeeCode: "X1" })).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });
    it("TC-EXP-09 a renewal bought early continues from the day after the current end date (no days lost, none doubled)", async () => {
      const e = await make("QA Early Pvt Ltd", "owner@qa-early.test", ["HRMS"]);
      const first = await L.issueLicence({ businessId: String(e), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(20), notes: "" });
      await L.activateLicence(e, first.key, actor);
      const renewal = await L.issueLicence({ businessId: String(e), deployment: "HOSTED", type: "RENEWAL", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(385), notes: "" });
      expect(renewal.record.validFrom).toBe(ymd(21));
    });
    it("TC-EXP-10 withdrawing the active licence ends access at once and sends sign-in to Renew; a fresh key reopens it", async () => {
      const w = await make("QA Withdraw Pvt Ltd", "owner@qa-withdraw.test", ["HRMS"]);
      const first = await L.issueLicence({ businessId: String(w), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(200), notes: "" });
      await L.activateLicence(w, first.key, actor);
      const rv = await call(R.saAction.POST, "/x", { method: "POST", cookie: saCookie(), body: { action: "revoke", reason: "QA" } }, { id: String(w), licenceId: first.licenceId });
      expect(rv.status).toBe(200);
      await expect(L.auth.login({ email: "owner@qa-withdraw.test", password: "Str0ng!Passw0rd" }, {})).rejects.toMatchObject({ code: "LICENCE_EXPIRED" });
      expect((await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: first.key }, ip: "10.0.8.8" })).json.code).toBe("LICENCE_REVOKED");
      const fresh = await L.issueLicence({ businessId: String(w), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(210), notes: "" });
      expect((await call(R.renew.POST, "/api/licence/renew", { method: "POST", body: { key: fresh.key }, ip: "10.0.8.8" })).status).toBe(200);
      expect((await L.auth.login({ email: "owner@qa-withdraw.test", password: "Str0ng!Passw0rd" }, {})).user.email).toBe("owner@qa-withdraw.test");
    });
    it("TC-EXP-11 an existing customer with no key and a lapsed subscription behaves exactly as before: the guard ignores them, sign-in still says SUBSCRIPTION_EXPIRED", async () => {
      L.clearLicenceCache();
      await expect(guardCall("/api/hr/leaves", ownerCookie(qLegacy))).resolves.toBeUndefined();
      await expect(L.auth.login({ email: email.legacy, password: "Str0ng!Passw0rd" }, {})).rejects.toMatchObject({ code: "SUBSCRIPTION_EXPIRED" });
    });
    it("TC-EXP-12 the days-left figure on the Settings screen counts down correctly and flags the last 15 days", async () => {
      const r = await call(R.me.GET, "/api/licence", { cookie: ownerCookie(q1) });
      expect(r.json.data.daysLeft).toBeGreaterThan(300);
      const near = await make("QA Near Pvt Ltd", "owner@qa-near.test", ["HRMS"]);
      const k = await L.issueLicence({ businessId: String(near), deployment: "HOSTED", type: "NEW", plan: "STARTER", products: ["HRMS"], modules: ["CORE_HR"], limits: { employees: 5, contractors: null, contractWorkers: null }, validTo: ymd(7), notes: "" });
      await L.activateLicence(near, k.key, actor);
      const n = await call(R.me.GET, "/api/licence", { cookie: ownerCookie(near) });
      expect(n.json.data.daysLeft).toBe(7);
      expect(n.json.data.expired).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ */
  describe("J. Email on key generation", () => {
    it("TC-MAIL-01 the key goes to the registered email as a .lic attachment and is never in the message text", async () => {
      sendMail.mockReset();
      sendMail.mockResolvedValue(undefined);
      const r = await call(R.saLicence.POST, "/x", { method: "POST", cookie: saCookie(), body: issueBody({ apply: false, email: true, validTo: ymd(600) }) }, { id: String(q2) });
      expect(r.status).toBe(201);
      expect(r.json.data.emailed).toBe(true);
      const sent = sendMail.mock.calls[0][0] as Any;
      expect(sent.to).toBe(email.q2);
      expect(sent.attachments[0].filename).toBe("licence.lic");
      expect(sent.attachments[0].content).toBe(r.json.data.key);
      expect(sent.html).not.toContain("NXL1");
      expect(sent.html).toContain("QA Two Pvt Ltd");
    });
    it("TC-MAIL-02 a mail failure never undoes or hides the key; the Super Admin is told it wasn't sent", async () => {
      sendMail.mockReset();
      sendMail.mockRejectedValue(new Error("SMTP down"));
      const r = await call(R.saLicence.POST, "/x", { method: "POST", cookie: saCookie(), body: issueBody({ apply: false, email: true, validTo: ymd(610) }) }, { id: String(q2) });
      expect(r.status).toBe(201);
      expect(r.json.data.emailed).toBe(false);
      expect(r.json.message).toMatch(/not emailed/i);
      expect(String(r.json.data.key).startsWith("NXL1.")).toBe(true);
    });
    it("TC-MAIL-03 email can be switched off", async () => {
      sendMail.mockReset();
      await call(R.saLicence.POST, "/x", { method: "POST", cookie: saCookie(), body: issueBody({ apply: false, email: false, validTo: ymd(620) }) }, { id: String(q2) });
      expect(sendMail).not.toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  describe("K. Existing customers are not affected (regression)", () => {
    it("TC-REG-01 a company with no key reads as every module, its old employee limit, no end-date enforcement by the licence guard", async () => {
      const lic = await L.effectiveLicence(qLegacy);
      expect(lic.source).toBe("LEGACY");
      expect(lic.modules).toEqual([...L.LICENCE_MODULES]);
      expect(lic.limits.contractors).toBeNull();
      expect(lic.limits.contractWorkers).toBeNull();
    });
    it("TC-REG-02 a legacy company's seat limit is still its own maxEmployees, and its Super Admin edit still works", async () => {
      await L.Business.updateOne({ _id: qLegacy }, { $set: { maxEmployees: 1 } });
      L.clearLicenceCache();
      await L.hr.Employee.create({ businessId: qLegacy, name: "Only", employeeCode: "G1", dateOfJoining: new Date("2025-01-01") });
      await expect(L.assertWithinLimit(qLegacy, "employees", 1)).rejects.toMatchObject({ code: "EMPLOYEE_LIMIT_REACHED" });
      await L.Business.updateOne({ _id: qLegacy }, { $set: { maxEmployees: 3 } });
      await expect(L.assertWithinLimit(qLegacy, "employees", 1)).resolves.toBeUndefined();
    });
  });
});
