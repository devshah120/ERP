import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { requirePlatform } from "@/lib/platform/auth";
import { pageParams } from "@/lib/platform/query";
import { auditView } from "@/lib/platform/auditQuery";
import { PlatformAuditLog } from "@/models/platform";

/** What administrators did to this organization (the platform log, not the workspace's own log). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.view");
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Organization not found");
  const sp = new URL(req.url).searchParams;
  const { page, limit, skip } = pageParams(sp, 30);
  const filter: Record<string, unknown> = { businessId: new Types.ObjectId(id) };
  // "subscription" → every subscription.* entry (the Subscription tab's history).
  const prefix = sp.get("action")?.trim();
  if (prefix && /^[a-z-]+$/.test(prefix)) filter.action = { $regex: `^${prefix}\\.` };
  const [items, total] = await Promise.all([
    PlatformAuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    PlatformAuditLog.countDocuments(filter),
  ]);
  return ok({ items: items.map(auditView), total, page, limit });
});
