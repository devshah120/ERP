/** An administrator's own account: password and two-step verification. */
import bcrypt from "bcryptjs";
import { AppError } from "@/lib/errors/AppError";
import { hashPassword, isPasswordStrongEnough } from "@/lib/auth/password";
import { verifySuperAdminCredentials } from "@/lib/auth/superAdminCredentials";
import { PlatformAdmin } from "@/models/platform";
import { encryptSecret, decryptSecret, sha256 } from "./crypto";
import { generateTotpSecret, otpauthUrl, verifyTotp, generateRecoveryCodes } from "./totp";
import { logSecurityEvent, revokeAdminSessions, type PlatformCtx } from "./auth";
import { recordPlatformAudit } from "./audit";
import { getSecurityPolicy } from "./settings";

async function checkPassword(ctx: PlatformCtx, password: string): Promise<void> {
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+passwordHash");
  if (!admin) throw AppError.unauthorized();
  const okPw =
    admin.isOwner && !admin.passwordHash
      ? await verifySuperAdminCredentials(admin.email, password)
      : admin.passwordHash
        ? await bcrypt.compare(password, admin.passwordHash).catch(() => false)
        : false;
  if (!okPw) throw AppError.badRequest("Your current password isn't right.", "SA_WRONG_PASSWORD");
}

export function assertStrongPassword(pw: string): void {
  if (pw.length < 12 || !isPasswordStrongEnough(pw)) {
    throw AppError.badRequest(
      "Use at least 12 characters with an uppercase letter, a lowercase letter, a digit and a symbol.",
      "SA_WEAK_PASSWORD"
    );
  }
}

/** Sets a new password and signs the admin out of every other session. */
export async function changeOwnPassword(ctx: PlatformCtx, current: string, next: string): Promise<{ otherSessionsEnded: number }> {
  await checkPassword(ctx, current);
  assertStrongPassword(next);
  if (current === next) throw AppError.badRequest("Choose a password different from the current one.", "SA_SAME_PASSWORD");
  await PlatformAdmin.updateOne(
    { _id: ctx.adminId },
    { $set: { passwordHash: await hashPassword(next), mustChangePassword: false, passwordChangedAt: new Date() } }
  );
  const ended = await revokeAdminSessions(ctx.adminId, "PASSWORD_CHANGED", ctx.sessionId);
  await logSecurityEvent("PASSWORD_CHANGED", { adminId: ctx.adminId, email: ctx.email, meta: ctx });
  await recordPlatformAudit(ctx, { action: "admin.password-changed", targetType: "PlatformAdmin", targetId: ctx.adminId, targetLabel: ctx.email });
  return { otherSessionsEnded: ended };
}

/** Starts MFA setup: a new secret, kept pending until a code confirms it. */
export async function startMfaSetup(ctx: PlatformCtx): Promise<{ secret: string; otpauthUrl: string }> {
  if (ctx.mfaEnabled) throw AppError.conflict("Two-step verification is already on.", "SA_MFA_ALREADY_ON");
  const secret = generateTotpSecret();
  await PlatformAdmin.updateOne({ _id: ctx.adminId }, { $set: { mfaPendingEnc: encryptSecret(secret) } });
  return { secret, otpauthUrl: otpauthUrl(secret, ctx.email) };
}

/** Confirms setup with a code from the app; answers the recovery codes (shown once). */
export async function confirmMfaSetup(ctx: PlatformCtx, code: string): Promise<{ recoveryCodes: string[] }> {
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+mfaPendingEnc");
  if (!admin?.mfaPendingEnc) throw AppError.badRequest("Start the setup again.", "SA_MFA_NO_SETUP");
  const secret = decryptSecret(admin.mfaPendingEnc);
  const step = verifyTotp(secret, code);
  if (step === null) throw AppError.badRequest("That code isn't right. Check the time on your phone and try again.", "SA_MFA_INVALID");

  const recoveryCodes = generateRecoveryCodes();
  await PlatformAdmin.updateOne(
    { _id: ctx.adminId },
    {
      $set: {
        mfaEnabled: true,
        mfaSecretEnc: encryptSecret(secret),
        mfaPendingEnc: null,
        mfaLastStep: step,
        mfaRecoveryHashes: recoveryCodes.map((c) => sha256(c)),
      },
    }
  );
  await logSecurityEvent("MFA_ENABLED", { adminId: ctx.adminId, email: ctx.email, meta: ctx });
  await recordPlatformAudit(ctx, { action: "admin.mfa-enabled", targetType: "PlatformAdmin", targetId: ctx.adminId, targetLabel: ctx.email });
  return { recoveryCodes };
}

/** New recovery codes replace the old ones; needs a current authenticator code. */
export async function regenerateRecoveryCodes(ctx: PlatformCtx, code: string): Promise<{ recoveryCodes: string[] }> {
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+mfaSecretEnc");
  if (!admin?.mfaEnabled || !admin.mfaSecretEnc) throw AppError.badRequest("Two-step verification is off.", "SA_MFA_OFF");
  if (verifyTotp(decryptSecret(admin.mfaSecretEnc), code) === null) {
    throw AppError.badRequest("That code isn't right.", "SA_MFA_INVALID");
  }
  const recoveryCodes = generateRecoveryCodes();
  await PlatformAdmin.updateOne({ _id: ctx.adminId }, { $set: { mfaRecoveryHashes: recoveryCodes.map((c) => sha256(c)) } });
  await recordPlatformAudit(ctx, { action: "admin.recovery-codes-regenerated", targetType: "PlatformAdmin", targetId: ctx.adminId, targetLabel: ctx.email });
  return { recoveryCodes };
}

/** Turns MFA off; needs the password and a current code. */
export async function disableOwnMfa(ctx: PlatformCtx, password: string, code: string): Promise<void> {
  if ((await getSecurityPolicy()).requireMfa) {
    throw AppError.badRequest("The security policy requires two-step verification for every administrator.", "SA_MFA_REQUIRED");
  }
  await checkPassword(ctx, password);
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+mfaSecretEnc");
  if (!admin?.mfaEnabled || !admin.mfaSecretEnc) throw AppError.badRequest("Two-step verification is already off.", "SA_MFA_OFF");
  if (verifyTotp(decryptSecret(admin.mfaSecretEnc), code) === null) {
    throw AppError.badRequest("That code isn't right.", "SA_MFA_INVALID");
  }
  await PlatformAdmin.updateOne(
    { _id: ctx.adminId },
    { $set: { mfaEnabled: false, mfaSecretEnc: null, mfaPendingEnc: null, mfaRecoveryHashes: [], mfaLastStep: null } }
  );
  await logSecurityEvent("MFA_DISABLED", { adminId: ctx.adminId, email: ctx.email, meta: ctx });
  await recordPlatformAudit(ctx, { action: "admin.mfa-disabled", targetType: "PlatformAdmin", targetId: ctx.adminId, targetLabel: ctx.email });
}

export async function recoveryCodesLeft(ctx: PlatformCtx): Promise<number> {
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+mfaRecoveryHashes").lean();
  return admin?.mfaRecoveryHashes?.length ?? 0;
}
