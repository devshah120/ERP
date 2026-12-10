import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { exportRequestSchema, type ReportConfig } from "@/lib/hr/customReports/types";
import { PERM, exportReport } from "@/lib/hr/customReports/service";

/** Downloads the builder's current report as Excel, CSV or PDF. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  const { config, format } = exportRequestSchema.parse(await req.json());
  return exportReport(ctx, config as ReportConfig, format);
});
