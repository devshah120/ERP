/**
 * Platform console sign-in and sessions.
 *
 * Completely separate from workspace auth: own collections, own cookie, own
 * signing secret, own lockout. A session token names a PlatformSession row,
 * and every console API checks that row (revoked, idle, expired), the
 * administrator (disabled), the IP allowlist and the permission asked for.
 */
import bcrypt from "bcryptjs";
import { Types } from "mongoose";
import type { NextRequest } from "next/server";
import { AppError } from "@/lib/errors/AppError";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { isSuperAdminEmail, verifySuperAdminCredentials } from "@/lib/auth/superAdminCredentials";
import { signSAToken, verifySAToken, signSAChallenge, verifySAChallenge, SA_COOKIE } from "@/lib/auth/superAdminTokens";
import {
  PlatformAdmin,
  PlatformRole,
  PlatformSession,
  PlatformLoginEvent,
  type IPlatformAdmin,
  type PlatformSecurityEvent,
} from "@/models/platform";
import { decryptSecret, sha256 } from "./crypto";
import { verifyTotp, normalizeRecoveryCode } from "./totp";
import { getSecurityPolicy, ipAllowed, type SecurityPolicy } from "./settings";
import { OWNER_ROLE_KEY, PLATFORM_CATALOG_VERSION, PLATFORM_PERMISSIONS, SYSTEM_ROLES, platformCan } from "./permissions";

export interface Meta {
  ip?: string;
  userAgent?: string;
}

export interface PlatformCtx {
  adminId: Types.ObjectId;
  email: string;
  name: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
  isOwner: boolean;
  sessionId: Types.ObjectId;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  /** Policy needs MFA and this admin has none yet: only the account screen works. */
  mfaSetupRequired: boolean;
  ip?: string;
  userAgent?: string;
}

export type SignInResult =
  | { kind: "session"; token: string; maxAgeSeconds: number; adminId: string }
  | { kind: "mfa"; challenge: string };

// A real bcrypt hash of a random string, so unknown emails cost the same time as known ones.
const DUMMY_HASH = "$2a$12$CwTycUXWue0Thq9StjUM0uJ8.E4bLqz0yJ5pZ3bO1QF9C3uW1rQ5e";

// ── Roles and the owner record ──────────────────────────────────────────────

/** Seeds missing system roles and gives existing ones the defaults of permissions added since. */
export async function ensureSystemRoles(): Promise<void> {
  const existing = await PlatformRole.find({ key: { $in: SYSTEM_ROLES.map((r) => r.key) } }).lean();
  const byKey = new Map(existing.map((r) => [r.key, r]));
  for (const def of SYSTEM_ROLES) {
    const row = byKey.get(def.key);
    if (!row) {
      await PlatformRole.updateOne(
        { key: def.key },
        {
          $setOnInsert: {
            key: def.key,
            name: def.name,
            description: def.description,
            permissions: def.permissions,
            system: true,
            catalogVersion: PLATFORM_CATALOG_VERSION,
          },
        },
        { upsert: true }
      );
      continue;
    }
    if (row.catalogVersion >= PLATFORM_CATALOG_VERSION) continue;
    const added = PLATFORM_PERMISSIONS.filter((p) => p.since > row.catalogVersion && def.permissions.includes(p.key)).map((p) => p.key);
    await PlatformRole.updateOne(
      { _id: row._id },
      { $addToSet: { permissions: { $each: added } }, $set: { catalogVersion: PLATFORM_CATALOG_VERSION } }
    );
  }
}

/** The env-configured account is the Platform Owner: stored on first sign-in, the only owner. */
async function ensureOwnerRecord(email: string) {
  let admin = await PlatformAdmin.findOne({ email }).select("+passwordHash");
  if (!admin) {
    try {
      await PlatformAdmin.create({ email, name: "Platform Owner", roleKey: OWNER_ROLE_KEY, isOwner: true });
    } catch (err) {
      // A parallel first sign-in created it.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    admin = await PlatformAdmin.findOne({ email }).select("+passwordHash");
  } else if (!admin.isOwner || admin.roleKey !== OWNER_ROLE_KEY || admin.status !== "ACTIVE") {
    admin.isOwner = true;
    admin.roleKey = OWNER_ROLE_KEY;
    admin.status = "ACTIVE";
    await admin.save();
  }
  // The server's account moved to a new email: the old one stops being the owner.
  await PlatformAdmin.updateMany({ isOwner: true, email: { $ne: email } }, { $set: { isOwner: false, roleKey: "SUPER_ADMIN" } });
  return admin;
}

// ── Events ──────────────────────────────────────────────────────────────────

export async function logSecurityEvent(
  event: PlatformSecurityEvent,
  data: { adminId?: Types.ObjectId | null; email: string; meta: Meta; reason?: string; suspicious?: boolean }
) {
  await PlatformLoginEvent.create({
    adminId: data.adminId ?? null,
    email: data.email,
    event,
    ip: data.meta.ip,
    userAgent: data.meta.userAgent?.slice(0, 400),
    reason: data.reason,
    suspicious: data.suspicious ?? false,
  });
}

function invalid(): AppError {
  return AppError.unauthorized("Invalid email or password.", "SA_INVALID_CREDENTIALS");
}

function lockedError(until: Date): AppError {
  const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000));
  return new AppError(`Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, 423, "SA_ACCOUNT_LOCKED");
}

async function registerFailure(admin: IPlatformAdmin, policy: SecurityPolicy, meta: Meta, event: PlatformSecurityEvent, reason: string) {
  const attempts = (admin.failedLoginAttempts ?? 0) + 1;
  if (attempts >= policy.maxFailedAttempts) {
    const until = new Date(Date.now() + policy.lockoutMinutes * 60_000);
    await PlatformAdmin.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: 0, lockedUntil: until } });
    await logSecurityEvent(event, { adminId: admin._id, email: admin.email, meta, reason });
    await logSecurityEvent("ACCOUNT_LOCKED", { adminId: admin._id, email: admin.email, meta, reason: `${attempts} failed attempts` });
    return;
  }
  await PlatformAdmin.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: attempts } });
  await logSecurityEvent(event, { adminId: admin._id, email: admin.email, meta, reason });
}

// ── Sign-in ─────────────────────────────────────────────────────────────────

/** Email + password. Answers a session, or a challenge when the admin has MFA on. */
export async function signIn(emailRaw: string, password: string, meta: Meta): Promise<SignInResult> {
  const email = emailRaw.trim().toLowerCase();
  const policy = await getSecurityPolicy();
  await ensureSystemRoles();

  const admin = isSuperAdminEmail(email)
    ? await ensureOwnerRecord(email)
    : await PlatformAdmin.findOne({ email }).select("+passwordHash");

  if (!admin) {
    await bcrypt.compare(password, DUMMY_HASH).catch(() => false);
    await logSecurityEvent("LOGIN_FAILED", { email, meta, reason: "Unknown email" });
    throw invalid();
  }
  if (!ipAllowed(meta.ip, policy.ipAllowlist)) {
    await logSecurityEvent("IP_BLOCKED", { adminId: admin._id, email, meta, reason: "Address not on the allowlist" });
    throw AppError.forbidden("Sign-in to the console isn't allowed from this network.", "SA_IP_BLOCKED");
  }
  if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) {
    await logSecurityEvent("LOGIN_FAILED", { adminId: admin._id, email, meta, reason: "Account locked" });
    throw lockedError(admin.lockedUntil);
  }

  const passwordOk =
    admin.isOwner && !admin.passwordHash
      ? await verifySuperAdminCredentials(email, password)
      : admin.passwordHash
        ? await bcrypt.compare(password, admin.passwordHash).catch(() => false)
        : false;

  if (!passwordOk || admin.status !== "ACTIVE") {
    if (admin.status !== "ACTIVE") {
      await logSecurityEvent("LOGIN_FAILED", { adminId: admin._id, email, meta, reason: "Account disabled" });
    } else {
      await registerFailure(admin, policy, meta, "LOGIN_FAILED", "Wrong password");
    }
    throw invalid();
  }

  if (admin.mfaEnabled) {
    await PlatformAdmin.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: 0 } });
    await logSecurityEvent("MFA_REQUIRED", { adminId: admin._id, email, meta });
    return { kind: "mfa", challenge: signSAChallenge(admin._id.toString()) };
  }
  return createSession(admin, meta, policy);
}

/** The second step: an authenticator code or a recovery code. */
export async function completeMfa(challengeToken: string | undefined, code: string, meta: Meta): Promise<SignInResult> {
  let adminId: string;
  try {
    if (!challengeToken) throw new Error("missing");
    adminId = verifySAChallenge(challengeToken).aid;
  } catch {
    throw AppError.unauthorized("Your sign-in timed out. Enter your password again.", "SA_CHALLENGE_EXPIRED");
  }
  const policy = await getSecurityPolicy();
  const admin = await PlatformAdmin.findById(adminId).select("+mfaSecretEnc +mfaRecoveryHashes +mfaLastStep");
  if (!admin || admin.status !== "ACTIVE" || !admin.mfaEnabled || !admin.mfaSecretEnc) {
    throw AppError.unauthorized("Your sign-in timed out. Enter your password again.", "SA_CHALLENGE_EXPIRED");
  }
  if (!ipAllowed(meta.ip, policy.ipAllowlist)) {
    await logSecurityEvent("IP_BLOCKED", { adminId: admin._id, email: admin.email, meta });
    throw AppError.forbidden("Sign-in to the console isn't allowed from this network.", "SA_IP_BLOCKED");
  }
  if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) throw lockedError(admin.lockedUntil);

  const trimmed = code.trim();
  if (/^\d[\d\s]{5,7}$/.test(trimmed)) {
    const step = verifyTotp(decryptSecret(admin.mfaSecretEnc), trimmed);
    if (step === null || (admin.mfaLastStep != null && step <= admin.mfaLastStep)) {
      await registerFailure(admin, policy, meta, "MFA_FAILED", step === null ? "Wrong code" : "Code already used");
      throw AppError.unauthorized("That code isn't right. Check your authenticator and try again.", "SA_MFA_INVALID");
    }
    await PlatformAdmin.updateOne({ _id: admin._id }, { $set: { mfaLastStep: step } });
  } else {
    const hash = sha256(normalizeRecoveryCode(trimmed));
    const res = await PlatformAdmin.updateOne({ _id: admin._id, mfaRecoveryHashes: hash }, { $pull: { mfaRecoveryHashes: hash } });
    if (res.modifiedCount !== 1) {
      await registerFailure(admin, policy, meta, "MFA_FAILED", "Wrong recovery code");
      throw AppError.unauthorized("That recovery code isn't right or was already used.", "SA_MFA_INVALID");
    }
    await logSecurityEvent("RECOVERY_CODE_USED", { adminId: admin._id, email: admin.email, meta });
  }
  return createSession(admin, meta, policy);
}

async function createSession(admin: IPlatformAdmin, meta: Meta, policy: SecurityPolicy): Promise<SignInResult> {
  const now = new Date();
  const maxAgeSeconds = policy.sessionMaxHours * 60 * 60;
  const known = admin.knownIps ?? [];
  const suspicious = Boolean(meta.ip && known.length > 0 && !known.includes(meta.ip));

  const session = await PlatformSession.create({
    adminId: admin._id,
    ip: meta.ip,
    userAgent: meta.userAgent?.slice(0, 400),
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + maxAgeSeconds * 1000),
  });
  const ips = meta.ip ? [meta.ip, ...known.filter((i) => i !== meta.ip)].slice(0, 20) : known;
  await PlatformAdmin.updateOne(
    { _id: admin._id },
    { $set: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: now, lastLoginIp: meta.ip ?? null, knownIps: ips } }
  );
  await logSecurityEvent("LOGIN_SUCCESS", {
    adminId: admin._id,
    email: admin.email,
    meta,
    suspicious,
    reason: suspicious ? "First sign-in from this address" : undefined,
  });
  return {
    kind: "session",
    token: signSAToken(session._id.toString(), admin._id.toString(), maxAgeSeconds),
    maxAgeSeconds,
    adminId: admin._id.toString(),
  };
}

// ── Sessions ────────────────────────────────────────────────────────────────

export async function revokeSession(sessionId: Types.ObjectId | string, reason: string) {
  await PlatformSession.updateOne({ _id: sessionId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });
}

export async function revokeAdminSessions(adminId: Types.ObjectId | string, reason: string, exceptSessionId?: Types.ObjectId) {
  const filter: Record<string, unknown> = { adminId, revokedAt: null };
  if (exceptSessionId) filter._id = { $ne: exceptSessionId };
  const res = await PlatformSession.updateMany(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
  return res.modifiedCount;
}

function sessionExpired(): AppError {
  return AppError.unauthorized("Your console session has ended. Sign in again.", "SA_SESSION_EXPIRED");
}

export interface RequireOptions {
  /** The account screen and its APIs work while a password change or MFA setup is pending. */
  allowPending?: boolean;
}

/** Resolves a console session from a token, or throws 401 / 403. */
export async function resolveSession(token: string | undefined, meta: Meta): Promise<PlatformCtx> {
  if (!token) throw AppError.unauthorized("Console sign-in required.", "SA_UNAUTHORIZED");
  let payload;
  try {
    payload = verifySAToken(token);
  } catch {
    throw sessionExpired();
  }
  if (!Types.ObjectId.isValid(payload.sid) || !Types.ObjectId.isValid(payload.aid)) throw sessionExpired();

  const [session, admin, policy] = await Promise.all([
    PlatformSession.findById(payload.sid).lean(),
    PlatformAdmin.findById(payload.aid).lean(),
    getSecurityPolicy(),
  ]);
  const now = Date.now();
  if (!session || session.revokedAt || session.expiresAt.getTime() <= now || String(session.adminId) !== payload.aid) {
    throw sessionExpired();
  }
  if (session.lastSeenAt.getTime() + policy.sessionIdleMinutes * 60_000 <= now) {
    await revokeSession(session._id, "IDLE");
    throw sessionExpired();
  }
  if (!admin || admin.status !== "ACTIVE") {
    await revokeSession(session._id, "ADMIN_DISABLED");
    throw sessionExpired();
  }
  if (!ipAllowed(meta.ip, policy.ipAllowlist)) {
    throw AppError.forbidden("The console isn't available from this network.", "SA_IP_BLOCKED");
  }

  const role = admin.isOwner ? null : await PlatformRole.findOne({ key: admin.roleKey }).lean();
  if (now - session.lastSeenAt.getTime() > 60_000) {
    await PlatformSession.updateOne({ _id: session._id }, { $set: { lastSeenAt: new Date(now) } });
  }

  return {
    adminId: admin._id,
    email: admin.email,
    name: admin.name,
    roleKey: admin.roleKey,
    roleName: admin.isOwner ? "Platform Owner" : (role?.name ?? admin.roleKey),
    permissions: admin.isOwner ? ["*"] : (role?.permissions ?? []),
    isOwner: admin.isOwner,
    sessionId: session._id,
    mfaEnabled: admin.mfaEnabled,
    mustChangePassword: admin.mustChangePassword,
    mfaSetupRequired: policy.requireMfa && !admin.mfaEnabled,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
}

/**
 * The guard every console API calls first. With `permission`, refuses
 * administrators whose role lacks it (owner-only keys need the owner).
 */
export async function requirePlatform(req: NextRequest, permission?: string | string[], opts: RequireOptions = {}): Promise<PlatformCtx> {
  const ctx = await resolveSession(req.cookies.get(SA_COOKIE)?.value, getRequestMeta(req));
  if (!opts.allowPending) {
    if (ctx.mustChangePassword) throw AppError.forbidden("Change your password to continue.", "SA_PASSWORD_CHANGE_REQUIRED");
    if (ctx.mfaSetupRequired) throw AppError.forbidden("Set up two-step verification to continue.", "SA_MFA_SETUP_REQUIRED");
  }
  if (permission) {
    const keys = Array.isArray(permission) ? permission : [permission];
    if (!keys.some((k) => platformCan(ctx.permissions, ctx.isOwner, k))) {
      throw AppError.forbidden("Your console role doesn't allow this.", "SA_FORBIDDEN");
    }
  }
  return ctx;
}

export function ctxCan(ctx: PlatformCtx, key: string): boolean {
  return platformCan(ctx.permissions, ctx.isOwner, key);
}
