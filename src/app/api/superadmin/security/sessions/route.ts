import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform, ctxCan } from "@/lib/platform/auth";
import { PlatformSession, PlatformAdmin } from "@/models/platform";
import { getSecurityPolicy } from "@/lib/platform/settings";

/** Live console sessions. Without security.view an administrator sees only their own. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, undefined, { allowPending: true });
  const all = ctxCan(ctx, "security.view");
  const policy = await getSecurityPolicy();
  const idleCut = new Date(Date.now() - policy.sessionIdleMinutes * 60_000);
  const filter: Record<string, unknown> = { revokedAt: null, expiresAt: { $gt: new Date() }, lastSeenAt: { $gt: idleCut } };
  if (!all) filter.adminId = ctx.adminId;

  const sessions = await PlatformSession.find(filter).sort({ lastSeenAt: -1 }).limit(200).lean();
  const admins = await PlatformAdmin.find({ _id: { $in: [...new Set(sessions.map((s) => String(s.adminId)))] } }, { email: 1, name: 1 }).lean();
  const byId = new Map(admins.map((a) => [a._id.toString(), a]));

  return ok({
    items: sessions.map((s) => ({
      id: s._id.toString(),
      adminId: s.adminId.toString(),
      adminName: byId.get(String(s.adminId))?.name ?? "",
      adminEmail: byId.get(String(s.adminId))?.email ?? "",
      ip: s.ip ?? null,
      userAgent: s.userAgent ?? null,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      current: s._id.equals(ctx.sessionId),
    })),
  });
});
