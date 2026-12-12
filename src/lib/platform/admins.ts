/**
 * BondByte's administrators and their roles.
 *
 * Rules that keep the Platform Owner in control:
 * - nobody else can change, disable or reset the owner, and the owner role can't be given;
 * - only the owner edits roles (`roles.manage` is owner-only);
 * - an administrator who isn't the owner can't manage anyone holding a full-access ("*") role.
 */
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { hashPassword } from "@/lib/auth/password";
import { isSuperAdminEmail } from "@/lib/auth/superAdminCredentials";
import { PlatformAdmin, PlatformRole, PlatformSession } from "@/models/platform";
import { OWNER_ROLE_KEY, cleanPermissions } from "./permissions";
import { recordPlatformAudit, diffFields } from "./audit";
import { ensureSystemRoles, revokeAdminSessions, logSecurityEvent, type PlatformCtx } from "./auth";
import { assertStrongPassword } from "./account";

async function roleOrThrow(key: string) {
  const role = await PlatformRole.findOne({ key: key.toUpperCase() }).lean();
  if (!role) throw AppError.badRequest("Choose a role that exists.", "SA_ROLE_NOT_FOUND");
  return role;
}

function fullAccess(permissions: readonly string[]): boolean {
  return permissions.includes("*");
}

async function assertCanManage(ctx: PlatformCtx, target: { isOwner: boolean; roleKey: string; _id: Types.ObjectId }) {
  if (target.isOwner) throw AppError.forbidden("The Platform Owner's account can only be changed by the owner, from their own account page.", "SA_OWNER_PROTECTED");
  if (ctx.isOwner) return;
  const role = await PlatformRole.findOne({ key: target.roleKey }).lean();
  if (role && fullAccess(role.permissions)) {
    throw AppError.forbidden("Only the Platform Owner can manage administrators with full access.", "SA_FULL_ACCESS_PROTECTED");
  }
}

async function assertCanAssign(ctx: PlatformCtx, roleKey: string) {
  if (roleKey === OWNER_ROLE_KEY) throw AppError.forbidden("The Platform Owner role can't be given.", "SA_OWNER_PROTECTED");
  const role = await roleOrThrow(roleKey);
  if (!ctx.isOwner && fullAccess(role.permissions)) {
    throw AppError.forbidden("Only the Platform Owner can give a full-access role.", "SA_FULL_ACCESS_PROTECTED");
  }
  return role;
}

export async function listAdmins() {
  await ensureSystemRoles();
  const [admins, roles, sessions] = await Promise.all([
    PlatformAdmin.find().sort({ isOwner: -1, createdAt: 1 }).lean(),
    PlatformRole.find().lean(),
    PlatformSession.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { revokedAt: null, expiresAt: { $gt: new Date() } } },
      { $group: { _id: "$adminId", n: { $sum: 1 } } },
    ]),
  ]);
  const roleName = new Map(roles.map((r) => [r.key, r.name]));
  const live = new Map(sessions.map((s) => [String(s._id), s.n]));
  return admins.map((a) => ({
    id: a._id.toString(),
    email: a.email,
    name: a.name,
    roleKey: a.roleKey,
    roleName: roleName.get(a.roleKey) ?? a.roleKey,
    status: a.status,
    isOwner: a.isOwner,
    mfaEnabled: a.mfaEnabled,
    locked: Boolean(a.lockedUntil && a.lockedUntil.getTime() > Date.now()),
    mustChangePassword: a.mustChangePassword,
    lastLoginAt: a.lastLoginAt ?? null,
    lastLoginIp: a.lastLoginIp ?? null,
    activeSessions: live.get(a._id.toString()) ?? 0,
    createdAt: a.createdAt,
  }));
}

export async function createAdmin(ctx: PlatformCtx, input: { email: string; name: string; roleKey: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  if (isSuperAdminEmail(email)) throw AppError.conflict("That email is the Platform Owner's.", "SA_OWNER_PROTECTED");
  if (await PlatformAdmin.exists({ email })) throw AppError.conflict("An administrator with this email already exists.", "SA_ADMIN_EXISTS");
  const role = await assertCanAssign(ctx, input.roleKey);
  assertStrongPassword(input.password);

  const admin = await PlatformAdmin.create({
    email,
    name: input.name.trim(),
    roleKey: role.key,
    passwordHash: await hashPassword(input.password),
    mustChangePassword: true,
    createdById: ctx.adminId,
  });
  await recordPlatformAudit(ctx, {
    action: "admin.created",
    targetType: "PlatformAdmin",
    targetId: admin._id,
    targetLabel: email,
    after: { email, name: admin.name, roleKey: role.key },
  });
  return { id: admin._id.toString() };
}

export async function updateAdmin(ctx: PlatformCtx, id: string, input: { name?: string; roleKey?: string; status?: "ACTIVE" | "DISABLED" }) {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Administrator not found");
  const admin = await PlatformAdmin.findById(id);
  if (!admin) throw AppError.notFound("Administrator not found");
  await assertCanManage(ctx, admin);
  if (admin._id.equals(ctx.adminId) && (input.status === "DISABLED" || input.roleKey)) {
    throw AppError.badRequest("You can't disable yourself or change your own role.", "SA_SELF_CHANGE");
  }
  if (input.roleKey) await assertCanAssign(ctx, input.roleKey);

  const before = { name: admin.name, roleKey: admin.roleKey, status: admin.status };
  if (input.name) admin.name = input.name.trim();
  if (input.roleKey) admin.roleKey = input.roleKey.toUpperCase();
  if (input.status) admin.status = input.status;
  await admin.save();

  const after = { name: admin.name, roleKey: admin.roleKey, status: admin.status };
  const diff = diffFields(before, after);
  if (diff.changed.length === 0) return;
  if (input.status === "DISABLED" || input.roleKey) await revokeAdminSessions(admin._id, input.status === "DISABLED" ? "ADMIN_DISABLED" : "ROLE_CHANGED");
  await recordPlatformAudit(ctx, {
    action: input.status === "DISABLED" ? "admin.disabled" : input.status === "ACTIVE" && before.status !== "ACTIVE" ? "admin.enabled" : diff.changed.includes("roleKey") ? "admin.role-changed" : "admin.updated",
    targetType: "PlatformAdmin",
    targetId: admin._id,
    targetLabel: admin.email,
    before: diff.before,
    after: diff.after,
  });
}

export type AdminAction = { action: "reset-password"; password: string } | { action: "reset-mfa" } | { action: "unlock" } | { action: "logout" };

export async function adminAction(ctx: PlatformCtx, id: string, input: AdminAction): Promise<{ message: string }> {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Administrator not found");
  const admin = await PlatformAdmin.findById(id);
  if (!admin) throw AppError.notFound("Administrator not found");
  if (!(input.action === "logout" && admin._id.equals(ctx.adminId))) await assertCanManage(ctx, admin);

  switch (input.action) {
    case "reset-password": {
      assertStrongPassword(input.password);
      await PlatformAdmin.updateOne(
        { _id: admin._id },
        { $set: { passwordHash: await hashPassword(input.password), mustChangePassword: true, failedLoginAttempts: 0, lockedUntil: null } }
      );
      await revokeAdminSessions(admin._id, "PASSWORD_RESET");
      await recordPlatformAudit(ctx, { action: "admin.password-reset", targetType: "PlatformAdmin", targetId: admin._id, targetLabel: admin.email });
      return { message: "Temporary password set. They must change it at next sign-in." };
    }
    case "reset-mfa": {
      await PlatformAdmin.updateOne(
        { _id: admin._id },
        { $set: { mfaEnabled: false, mfaSecretEnc: null, mfaPendingEnc: null, mfaRecoveryHashes: [], mfaLastStep: null } }
      );
      await revokeAdminSessions(admin._id, "MFA_RESET");
      await logSecurityEvent("MFA_DISABLED", { adminId: admin._id, email: admin.email, meta: ctx, reason: `Reset by ${ctx.email}` });
      await recordPlatformAudit(ctx, { action: "admin.mfa-reset", targetType: "PlatformAdmin", targetId: admin._id, targetLabel: admin.email });
      return { message: "Two-step verification removed. They set it up again at next sign-in." };
    }
    case "unlock": {
      await PlatformAdmin.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: 0, lockedUntil: null } });
      await recordPlatformAudit(ctx, { action: "admin.unlocked", targetType: "PlatformAdmin", targetId: admin._id, targetLabel: admin.email });
      return { message: "Account unlocked." };
    }
    case "logout": {
      const except = admin._id.equals(ctx.adminId) ? ctx.sessionId : undefined;
      const n = await revokeAdminSessions(admin._id, "FORCED_LOGOUT", except);
      await logSecurityEvent("SESSION_REVOKED", { adminId: admin._id, email: admin.email, meta: ctx, reason: `All sessions ended by ${ctx.email}` });
      await recordPlatformAudit(ctx, { action: "admin.sessions-ended", targetType: "PlatformAdmin", targetId: admin._id, targetLabel: admin.email, after: { sessionsEnded: n } });
      return { message: n === 1 ? "1 session ended." : `${n} sessions ended.` };
    }
  }
}

// ── Roles ───────────────────────────────────────────────────────────────────

export async function listRoles() {
  await ensureSystemRoles();
  const [roles, members] = await Promise.all([
    PlatformRole.find().sort({ system: -1, createdAt: 1 }).lean(),
    PlatformAdmin.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$roleKey", n: { $sum: 1 } } }]),
  ]);
  const count = new Map(members.map((m) => [m._id, m.n]));
  return roles.map((r) => ({
    key: r.key,
    name: r.name,
    description: r.description,
    permissions: r.permissions,
    system: r.system,
    locked: r.key === OWNER_ROLE_KEY,
    members: count.get(r.key) ?? 0,
  }));
}

function roleKeyFrom(name: string): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
  return base.length >= 2 ? base : `ROLE_${base}`;
}

export async function createRole(ctx: PlatformCtx, input: { name: string; description?: string; permissions: string[] }) {
  if (!ctx.isOwner) throw AppError.forbidden("Only the Platform Owner edits roles.", "SA_OWNER_ONLY");
  let key = roleKeyFrom(input.name);
  for (let i = 2; await PlatformRole.exists({ key }); i++) key = `${roleKeyFrom(input.name).slice(0, 27)}_${i}`;
  const permissions = cleanPermissions(input.permissions).filter((p) => p !== "*");
  await PlatformRole.create({ key, name: input.name.trim(), description: input.description?.trim() ?? "", permissions, system: false, catalogVersion: 0 });
  await recordPlatformAudit(ctx, { action: "role.created", targetType: "PlatformRole", targetId: key, targetLabel: input.name, after: { permissions } });
  return { key };
}

export async function updateRole(ctx: PlatformCtx, key: string, input: { name?: string; description?: string; permissions?: string[] }) {
  if (!ctx.isOwner) throw AppError.forbidden("Only the Platform Owner edits roles.", "SA_OWNER_ONLY");
  if (key === OWNER_ROLE_KEY) throw AppError.forbidden("The Platform Owner role can't be edited.", "SA_OWNER_PROTECTED");
  const role = await PlatformRole.findOne({ key });
  if (!role) throw AppError.notFound("Role not found");
  const before = { name: role.name, description: role.description, permissions: [...role.permissions] };
  if (input.name) role.name = input.name.trim();
  if (input.description !== undefined) role.description = input.description.trim();
  if (input.permissions) {
    // "*" stays only where it was (the seeded Super Admin role); it can't be granted by editing.
    const keep = role.permissions.includes("*") && input.permissions.includes("*");
    role.permissions = [...(keep ? ["*"] : []), ...cleanPermissions(input.permissions).filter((p) => p !== "*")];
  }
  await role.save();
  const diff = diffFields(before, { name: role.name, description: role.description, permissions: role.permissions });
  if (diff.changed.length) {
    await recordPlatformAudit(ctx, { action: "role.updated", targetType: "PlatformRole", targetId: key, targetLabel: role.name, before: diff.before, after: diff.after });
  }
}

export async function deleteRole(ctx: PlatformCtx, key: string) {
  if (!ctx.isOwner) throw AppError.forbidden("Only the Platform Owner edits roles.", "SA_OWNER_ONLY");
  const role = await PlatformRole.findOne({ key }).lean();
  if (!role) throw AppError.notFound("Role not found");
  if (role.system) throw AppError.badRequest("Built-in roles can't be deleted.", "SA_SYSTEM_ROLE");
  const members = await PlatformAdmin.countDocuments({ roleKey: key });
  if (members > 0) throw AppError.conflict(`${members} administrator${members === 1 ? " has" : "s have"} this role. Move them first.`, "SA_ROLE_IN_USE");
  await PlatformRole.deleteOne({ _id: role._id });
  await recordPlatformAudit(ctx, { action: "role.deleted", targetType: "PlatformRole", targetId: key, targetLabel: role.name, before: { permissions: role.permissions } });
}
