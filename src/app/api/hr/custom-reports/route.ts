import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { reportConfigSchema } from "@/lib/hr/customReports/types";
import { PERM, createReport, listReports, listSchema } from "@/lib/hr/customReports/service";

/** Saved custom reports the user can open (?q=, category=, displayType=, sort=updated|created|name). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  return ok(await listReports(ctx, listSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.create);
  const report = await createReport(ctx, reportConfigSchema.parse(await req.json()));
  return created(report, `Report "${report.name}" saved`);
});
