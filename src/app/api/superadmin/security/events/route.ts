import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { pageParams, dateFilter, escapeRegex } from "@/lib/platform/query";
import { PlatformLoginEvent, PlatformAdmin, PLATFORM_SECURITY_EVENTS } from "@/models/platform";

/** Sign-in history and security events, newest first, with a summary for the cards above. */
export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "security.view");
  const sp = new URL(req.url).searchParams;
  const { page, limit, skip } = pageParams(sp, 50);

  const filter: Record<string, unknown> = {};
  const event = sp.get("event");
  if (event && (PLATFORM_SECURITY_EVENTS as readonly string[]).includes(event)) filter.event = event;
  if (event === "FAILURES") filter.event = { $in: ["LOGIN_FAILED", "MFA_FAILED", "ACCOUNT_LOCKED", "IP_BLOCKED"] };
  if (sp.get("suspicious") === "1") filter.suspicious = true;
  const adminId = sp.get("adminId");
  if (adminId && Types.ObjectId.isValid(adminId)) filter.adminId = new Types.ObjectId(adminId);
  const q = sp.get("q")?.trim();
  if (q) filter.$or = [{ email: { $regex: escapeRegex(q), $options: "i" } }, { ip: { $regex: `^${escapeRegex(q)}` } }];
  const created = dateFilter(sp.get("from"), sp.get("to"));
  if (created) filter.createdAt = created;

  const day = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const week = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [items, total, failed24h, suspicious7d, locked, withoutMfa] = await Promise.all([
    PlatformLoginEvent.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    PlatformLoginEvent.countDocuments(filter),
    PlatformLoginEvent.countDocuments({ event: { $in: ["LOGIN_FAILED", "MFA_FAILED"] }, createdAt: { $gte: day } }),
    PlatformLoginEvent.countDocuments({ suspicious: true, createdAt: { $gte: week } }),
    PlatformAdmin.countDocuments({ lockedUntil: { $gt: new Date() } }),
    PlatformAdmin.countDocuments({ status: "ACTIVE", mfaEnabled: false }),
  ]);

  return ok({
    items: items.map((e) => ({
      id: e._id.toString(),
      adminId: e.adminId?.toString() ?? null,
      email: e.email,
      event: e.event,
      ip: e.ip ?? null,
      userAgent: e.userAgent ?? null,
      reason: e.reason ?? null,
      suspicious: e.suspicious,
      createdAt: e.createdAt,
    })),
    total,
    page,
    limit,
    summary: { failed24h, suspicious7d, locked, withoutMfa },
  });
});
