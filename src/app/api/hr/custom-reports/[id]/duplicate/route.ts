import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { created } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { PERM, duplicateReport } from "@/lib/hr/customReports/service";

export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.create);
  const { id } = await params;
  const report = await duplicateReport(ctx, id);
  return created(report, `Copied as "${report.name}"`);
});
