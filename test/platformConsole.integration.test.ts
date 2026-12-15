import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";
process.env.SUPERADMIN_EMAIL = "owner@bondbyte.test";
const OWNER_PASSWORD = "Owner-Secret-123!";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  process.env.SUPERADMIN_PASSWORD_HASH = await bcrypt.hash(OWNER_PASSWORD, 4);
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("platform-console-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const meta = { ip: "203.0.113.10", userAgent: "vitest" };

async function req(path: string, token?: string, init: { method?: string; body?: unknown; ip?: string } = {}) {
  const { NextRequest } = await import("next/server");
  const { SA_COOKIE } = await import("@/lib/auth/superAdminTokens");
  const headers: Record<string, string> = { "x-forwarded-for": init.ip ?? meta.ip, "user-agent": "vitest" };
  if (token) headers.cookie = `${SA_COOKIE}=${token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`http://localhost${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

async function ownerToken(): Promise<string> {
  const { signIn } = await import("@/lib/platform/auth");
  const r = await signIn(process.env.SUPERADMIN_EMAIL!, OWNER_PASSWORD, meta);
  if (r.kind !== "session") throw new Error("expected a session");
  return r.token;
}

const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

describe("platform console", () => {
  it("signs the env owner in, stores them as Platform Owner and seeds the system roles", async () => {
    const { PlatformAdmin, PlatformRole, PlatformLoginEvent } = await import("@/models/platform");
    const token = await ownerToken();
    expect(token).toBeTruthy();
    const owner = await PlatformAdmin.findOne({ email: "owner@bondbyte.test" }).lean();
    expect(owner?.isOwner).toBe(true);
    expect(owner?.roleKey).toBe("PLATFORM_OWNER");
    expect(await PlatformRole.countDocuments({ system: true })).toBe(6);
    expect(await PlatformLoginEvent.countDocuments({ event: "LOGIN_SUCCESS" })).toBe(1);
  });

  it("refuses a workspace access token used as a console cookie", async () => {
    const { signAccessToken } = await import("@/lib/auth/tokens");
    const { resolveSession } = await import("@/lib/platform/auth");
    const workspaceToken = signAccessToken({
      sub: new mongoose.Types.ObjectId().toString(),
      businessId: new mongoose.Types.ObjectId().toString(),
      roleId: new mongoose.Types.ObjectId().toString(),
      permissions: ["*"],
      branchIds: [],
      warehouseIds: [],
    } as never);
    await expect(resolveSession(workspaceToken, meta)).rejects.toMatchObject({ statusCode: 401 });
  });

  it("refuses a console token on workspace APIs", async () => {
    const { getAuthContext } = await import("@/lib/auth/context");
    const { ACCESS_TOKEN_COOKIE } = await import("@/lib/auth/cookies");
    const { NextRequest } = await import("next/server");
    const token = await ownerToken();
    const r = new NextRequest("http://localhost/api/anything", { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` } });
    expect(() => getAuthContext(r)).toThrow();
  });

  it("ends a session on logout, so the same token stops working", async () => {
    const { resolveSession } = await import("@/lib/platform/auth");
    const { POST: logout } = await import("@/app/api/superadmin/logout/route");
    const token = await ownerToken();
    await expect(resolveSession(token, meta)).resolves.toMatchObject({ isOwner: true });
    const res = await logout(await req("/api/superadmin/logout", token, { method: "POST" }), params({}));
    expect(res.status).toBe(200);
    await expect(resolveSession(token, meta)).rejects.toMatchObject({ code: "SA_SESSION_EXPIRED" });
  });

  it("enforces role permissions on the server and protects the owner", async () => {
    const { POST: createAdmin, GET: listAdmins } = await import("@/app/api/superadmin/admins/route");
    const { PATCH: patchAdmin } = await import("@/app/api/superadmin/admins/[id]/route");
    const { GET: listOrgs } = await import("@/app/api/superadmin/companies/route");
    const { signIn } = await import("@/lib/platform/auth");
    const { PlatformAdmin } = await import("@/models/platform");
    const owner = await ownerToken();

    const made = await createAdmin(
      await req("/api/superadmin/admins", owner, { method: "POST", body: { email: "analyst@bondbyte.test", name: "Read Only", roleKey: "READ_ONLY", password: "Analyst-Pass-123!" } }),
      params({})
    );
    expect(made.status).toBe(201);

    const first = await signIn("analyst@bondbyte.test", "Analyst-Pass-123!", meta);
    if (first.kind !== "session") throw new Error("expected session");
    // A temporary password: everything except the account screen is refused.
    expect((await listOrgs(await req("/api/superadmin/companies", first.token), params({}))).status).toBe(403);

    const { POST: changePw } = await import("@/app/api/superadmin/me/password/route");
    expect(
      (await changePw(await req("/api/superadmin/me/password", first.token, { method: "POST", body: { currentPassword: "Analyst-Pass-123!", newPassword: "Analyst-Pass-456!" } }), params({}))).status
    ).toBe(200);

    expect((await listOrgs(await req("/api/superadmin/companies", first.token), params({}))).status).toBe(200);
    const denied = await listAdmins(await req("/api/superadmin/admins", first.token), params({}));
    expect(denied.status).toBe(403);
    expect((await denied.json()).code).toBe("SA_FORBIDDEN");

    // A Super Admin can't touch the owner or hand out the owner role.
    await createAdmin(
      await req("/api/superadmin/admins", owner, { method: "POST", body: { email: "sa@bondbyte.test", name: "Second", roleKey: "SUPER_ADMIN", password: "Second-Pass-123!" } }),
      params({})
    );
    await PlatformAdmin.updateOne({ email: "sa@bondbyte.test" }, { $set: { mustChangePassword: false } });
    const sa = await signIn("sa@bondbyte.test", "Second-Pass-123!", meta);
    if (sa.kind !== "session") throw new Error("expected session");
    const ownerRow = await PlatformAdmin.findOne({ isOwner: true }).lean();
    const res = await patchAdmin(await req(`/api/superadmin/admins/${ownerRow!._id}`, sa.token, { method: "PATCH", body: { status: "DISABLED" } }), params({ id: String(ownerRow!._id) }));
    expect(res.status).toBe(403);
    const giveOwner = await createAdmin(
      await req("/api/superadmin/admins", sa.token, { method: "POST", body: { email: "x@bondbyte.test", name: "X Person", roleKey: "PLATFORM_OWNER", password: "Xperson-Pass-123!" } }),
      params({})
    );
    expect(giveOwner.status).toBe(403);
    // roles.manage is owner-only even for a "*" role.
    const { POST: createRole } = await import("@/app/api/superadmin/roles/route");
    expect((await createRole(await req("/api/superadmin/roles", sa.token, { method: "POST", body: { name: "Billing", permissions: ["orgs.view"] } }), params({}))).status).toBe(403);
    expect((await createRole(await req("/api/superadmin/roles", owner, { method: "POST", body: { name: "Billing", permissions: ["orgs.view", "bogus.key", "*"] } }), params({}))).status).toBe(201);
    const { PlatformRole } = await import("@/models/platform");
    expect((await PlatformRole.findOne({ key: "BILLING" }).lean())?.permissions).toEqual(["orgs.view"]);
  });

  it("locks an administrator after repeated wrong passwords", async () => {
    const { signIn } = await import("@/lib/platform/auth");
    for (let i = 0; i < 5; i++) {
      await expect(signIn("analyst@bondbyte.test", "wrong-password", meta)).rejects.toMatchObject({ code: "SA_INVALID_CREDENTIALS" });
    }
    await expect(signIn("analyst@bondbyte.test", "Analyst-Pass-456!", meta)).rejects.toMatchObject({ code: "SA_ACCOUNT_LOCKED", statusCode: 423 });
    const { PlatformAdmin } = await import("@/models/platform");
    await PlatformAdmin.updateOne({ email: "analyst@bondbyte.test" }, { $set: { lockedUntil: null } });
  });

  it("asks for an authenticator code once MFA is on, and refuses a replayed code", async () => {
    const { signIn, completeMfa, resolveSession } = await import("@/lib/platform/auth");
    const { startMfaSetup, confirmMfaSetup } = await import("@/lib/platform/account");
    const { totp } = await import("@/lib/platform/totp");
    const first = await signIn("analyst@bondbyte.test", "Analyst-Pass-456!", meta);
    if (first.kind !== "session") throw new Error("expected session");
    const ctx = await resolveSession(first.token, meta);
    const { secret } = await startMfaSetup(ctx);
    // A code from the previous 30-second step, so the sign-in below can use the current one.
    const { recoveryCodes } = await confirmMfaSetup(ctx, totp(secret, Date.now() - 30_000));
    expect(recoveryCodes).toHaveLength(10);

    const step1 = await signIn("analyst@bondbyte.test", "Analyst-Pass-456!", meta);
    expect(step1.kind).toBe("mfa");
    if (step1.kind !== "mfa") return;
    const code = totp(secret);
    await expect(completeMfa(step1.challenge, "000000", meta)).rejects.toMatchObject({ code: "SA_MFA_INVALID" });
    const done = await completeMfa(step1.challenge, code, meta);
    expect(done.kind).toBe("session");
    await expect(completeMfa(step1.challenge, code, meta)).rejects.toMatchObject({ code: "SA_MFA_INVALID" });
    // A recovery code works once.
    const again = await completeMfa(step1.challenge, recoveryCodes[0], meta);
    expect(again.kind).toBe("session");
    await expect(completeMfa(step1.challenge, recoveryCodes[0], meta)).rejects.toMatchObject({ code: "SA_MFA_INVALID" });

    // While the policy requires two-step verification it can't be turned off; once it doesn't, it can.
    const { disableOwnMfa } = await import("@/lib/platform/account");
    const { saveSecurityPolicy, getSecurityPolicy } = await import("@/lib/platform/settings");
    if (done.kind !== "session") throw new Error("expected session");
    const signedIn = await resolveSession(done.token, meta);
    const policy = await getSecurityPolicy();
    await saveSecurityPolicy({ ...policy, requireMfa: true }, signedIn.adminId);
    await expect(disableOwnMfa(signedIn, "Analyst-Pass-456!", totp(secret))).rejects.toMatchObject({ code: "SA_MFA_REQUIRED" });
    await saveSecurityPolicy({ ...policy, requireMfa: false }, signedIn.adminId);
    await disableOwnMfa(signedIn, "Analyst-Pass-456!", totp(secret));
  });

  it("enforces the IP allowlist and won't save one that locks the saver out", async () => {
    const { PUT } = await import("@/app/api/superadmin/security/policy/route");
    const { GET: listOrgs } = await import("@/app/api/superadmin/companies/route");
    const owner = await ownerToken();
    const base = { sessionIdleMinutes: 120, sessionMaxHours: 8, requireMfa: false, maxFailedAttempts: 5, lockoutMinutes: 15 };
    const bad = await PUT(await req("/api/superadmin/security/policy", owner, { method: "PUT", body: { ...base, ipAllowlist: ["10.0.0.0/8"] } }), params({}));
    expect((await bad.json()).code).toBe("SA_ALLOWLIST_SELF");
    const good = await PUT(await req("/api/superadmin/security/policy", owner, { method: "PUT", body: { ...base, ipAllowlist: ["203.0.113.0/24"] } }), params({}));
    expect(good.status).toBe(200);
    expect((await listOrgs(await req("/api/superadmin/companies", owner, { ip: "198.51.100.7" }), params({}))).status).toBe(403);
    expect((await listOrgs(await req("/api/superadmin/companies", owner), params({}))).status).toBe(200);
    await PUT(await req("/api/superadmin/security/policy", owner, { method: "PUT", body: { ...base, ipAllowlist: [] } }), params({}));
  });

  it("changes an organization's subscription in a transaction and logs before / after", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { PATCH } = await import("@/app/api/superadmin/companies/[id]/route");
    const { GET: list } = await import("@/app/api/superadmin/companies/route");
    const { PlatformAuditLog } = await import("@/models/platform");
    const { Business } = await import("@/models/Business");
    const owner = await ownerToken();
    const { businessId } = await provisionWorkspace({
      legalName: "Shakti Mills",
      ownerName: "Asha Rao",
      email: "asha@shakti.test",
      password: "Shakti-Pass-123!",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products: ["ERP"],
      plan: "STARTER",
      maxEmployees: null,
      subscriptionEndsAt: null,
    });

    const res = await PATCH(
      await req(`/api/superadmin/companies/${businessId}`, owner, { method: "PATCH", body: { subscription: { products: ["ERP", "HRMS"], maxEmployees: 50 } } }),
      params({ id: businessId })
    );
    expect(res.status).toBe(200);
    const b = await Business.findById(businessId).lean();
    expect(b?.products).toEqual(["ERP", "HRMS"]);
    expect(b?.maxEmployees).toBe(50);
    const log = await PlatformAuditLog.findOne({ businessId, action: "subscription.changed" }).lean();
    expect(log?.before).toMatchObject({ products: ["ERP"], maxEmployees: null });
    expect(log?.after).toMatchObject({ products: ["ERP", "HRMS"], maxEmployees: 50 });
    expect(log?.actorEmail).toBe("owner@bondbyte.test");

    // Suspending needs a reason.
    const noReason = await PATCH(await req(`/api/superadmin/companies/${businessId}`, owner, { method: "PATCH", body: { status: { status: "SUSPENDED" } } }), params({ id: businessId }));
    expect((await noReason.json()).code).toBe("SA_REASON_REQUIRED");

    const both = await list(await req("/api/superadmin/companies?product=BOTH", owner), params({}));
    const json = await both.json();
    expect(json.data.total).toBe(1);
    expect(json.data.items[0].ownerName).toBe("Asha Rao");
    expect((await (await list(await req("/api/superadmin/companies?product=ERP", owner), params({}))).json()).data.total).toBe(0);
  });

  it("keeps the administrative log append-only", async () => {
    const { PlatformAuditLog } = await import("@/models/platform");
    const row = await PlatformAuditLog.findOne().lean();
    expect(row).toBeTruthy();
    await expect(PlatformAuditLog.updateOne({ _id: row!._id }, { $set: { action: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(PlatformAuditLog.deleteOne({ _id: row!._id })).rejects.toThrow(/append-only/);
    await expect(PlatformAuditLog.deleteMany({})).rejects.toThrow(/append-only/);
  });

  it("lets the owner sign in through the workspace login page with the superAdmin flag the app relies on", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const { NextRequest } = await import("next/server");
    const r = new NextRequest("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
      body: JSON.stringify({ email: "owner@bondbyte.test", password: OWNER_PASSWORD }),
    });
    const res = await POST(r, params({}));
    const json = await res.json();
    expect(json.data.superAdmin).toBe(true);
    expect(json.data.redirectTo).toBe("/superadmin/dashboard");
    expect(res.headers.get("set-cookie")).toContain("erp_sa_token=");
  });
});
