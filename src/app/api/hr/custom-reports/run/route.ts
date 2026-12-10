import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { runRequestSchema, type ReportConfig } from "@/lib/hr/customReports/types";
import { runReport } from "@/lib/hr/customReports/engine";
import { PERM } from "@/lib/hr/customReports/service";

/** Preview / generate a report from the builder's current settings (saved or not). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  const { config, page, pageSize } = runRequestSchema.parse(await req.json());
  return ok(await runReport(ctx, config as ReportConfig, { page, pageSize }));
});
