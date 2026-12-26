import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { requirePlatform } from "@/lib/platform/auth";
import { recordPlatformAudit } from "@/lib/platform/audit";
import { toCsv, csvResponse, ddmmyyyy } from "@/lib/platform/query";
import { auditFilter } from "@/lib/platform/auditQuery";
import { PlatformAuditLog } from "@/models/platform";

const MAX_ROWS = 50_000;

/** CSV of the administrative log with the screen's filters. The export itself is logged. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "audit.export");
  const sp = new URL(req.url).searchParams;
  const filter = auditFilter(sp);
  const rows = await PlatformAuditLog.find(filter).sort({ createdAt: -1 }).limit(MAX_ROWS).lean();
  await recordPlatformAudit(ctx, { action: "audit.exported", targetType: "PlatformAuditLog", after: { rows: rows.length, filter: Object.fromEntries(sp) } });
  const body = toCsv(
    ["Date", "Administrator", "Role", "Action", "Target type", "Target", "Target ID", "Organization ID", "Result", "Message", "Before", "After", "IP", "User agent"],
    rows.map((e) => [
      ddmmyyyy(e.createdAt, true),
      e.actorEmail,
      e.actorRole,
      e.action,
      e.targetType,
      e.targetLabel ?? "",
      e.targetId ?? "",
      e.businessId?.toString() ?? "",
      e.success ? "Success" : "Failed",
      e.message ?? "",
      e.before ?? "",
      e.after ?? "",
      e.ip ?? "",
      e.userAgent ?? "",
    ])
  );
  return csvResponse(`staffloom-admin-log-${ddmmyyyy(new Date())}.csv`, body);
});
