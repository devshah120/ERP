import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { recoveryCodesLeft } from "@/lib/platform/account";
import { getSecurityPolicy } from "@/lib/platform/settings";
import { PlatformAdmin } from "@/models/platform";

/** The signed-in administrator: identity, role, effective permissions and pending account steps. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, undefined, { allowPending: true });
  const admin = await PlatformAdmin.findById(ctx.adminId).select("+passwordHash").lean();
  return ok({
    id: ctx.adminId.toString(),
    email: ctx.email,
    name: ctx.name,
    roleKey: ctx.roleKey,
    roleName: ctx.roleName,
    permissions: ctx.permissions,
    isOwner: ctx.isOwner,
    mfaEnabled: ctx.mfaEnabled,
    mfaSetupRequired: ctx.mfaSetupRequired,
    mustChangePassword: ctx.mustChangePassword,
    /** The policy requires two-step verification, so it can't be turned off. */
    mfaRequiredByPolicy: (await getSecurityPolicy()).requireMfa,
    recoveryCodesLeft: ctx.mfaEnabled ? await recoveryCodesLeft(ctx) : 0,
    /** The owner signs in with the server's password until they set one here. */
    usesServerPassword: Boolean(ctx.isOwner && !admin?.passwordHash),
    lastLoginAt: admin?.lastLoginAt ?? null,
    lastLoginIp: admin?.lastLoginIp ?? null,
  });
});
