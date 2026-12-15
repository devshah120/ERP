import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { pageParams } from "@/lib/platform/query";
import { auditFilter, auditView, distinctAuditActions } from "@/lib/platform/auditQuery";
import { PlatformAuditLog } from "@/models/platform";

/** The administrative log: read only, newest first. */
export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "audit.view");
  const sp = new URL(req.url).searchParams;
  const { page, limit, skip } = pageParams(sp, 50);
  const filter = auditFilter(sp);
  const [items, total, actions] = await Promise.all([
    PlatformAuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    PlatformAuditLog.countDocuments(filter),
    sp.get("withActions") === "1" ? distinctAuditActions() : Promise.resolve(undefined),
  ]);
  return ok({ items: items.map(auditView), total, page, limit, actions });
});
