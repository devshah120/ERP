import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { requirePlatform } from "@/lib/platform/auth";
import { recordPlatformAudit, diffFields } from "@/lib/platform/audit";
import { getSecurityPolicy, saveSecurityPolicy, securityPolicySchema, ipAllowed, isValidAllowEntry } from "@/lib/platform/settings";

export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "security.view");
  return ok({ policy: await getSecurityPolicy(), yourIp: ctx.ip ?? null });
});

export const PUT = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "security.manage");
  const next = securityPolicySchema.parse(await req.json());
  next.ipAllowlist = [...new Set(next.ipAllowlist.map((e) => e.trim()).filter(Boolean))];
  const bad = next.ipAllowlist.filter((e) => !isValidAllowEntry(e));
  if (bad.length) throw AppError.badRequest(`Not an IP address or IPv4 range: ${bad.join(", ")}`, "SA_BAD_ALLOWLIST");
  // Saving a list that leaves out the saver's own address would lock them out on the next request.
  if (!ipAllowed(ctx.ip, next.ipAllowlist)) {
    throw AppError.badRequest(`Your current address (${ctx.ip ?? "unknown"}) isn't on the list. Add it first so you aren't locked out.`, "SA_ALLOWLIST_SELF");
  }
  if (next.requireMfa && !ctx.mfaEnabled) {
    throw AppError.badRequest("Turn on two-step verification for your own account before requiring it for everyone.", "SA_MFA_SELF");
  }
  const before = await getSecurityPolicy();
  const saved = await saveSecurityPolicy(next, ctx.adminId);
  const diff = diffFields(before as unknown as Record<string, unknown>, saved as unknown as Record<string, unknown>);
  if (diff.changed.length) {
    await recordPlatformAudit(ctx, { action: "security.policy-changed", targetType: "PlatformSetting", targetId: "security", before: diff.before, after: diff.after });
  }
  return ok({ policy: saved }, "Security policy saved");
});
