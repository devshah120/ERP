import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission, requirePermission } from "@/lib/auth/context";
import "@/models";
import { reportConfigSchema } from "@/lib/hr/customReports/types";
import { PERM, deleteReport, getReport, updateReport } from "@/lib/hr/customReports/service";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  const { id } = await params;
  return ok(await getReport(ctx, id));
});

/** Own reports need create or edit; someone else's shared report needs edit (checked in the service). */
export const PUT = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, [PERM.edit, PERM.create]);
  const { id } = await params;
  const report = await updateReport(ctx, id, reportConfigSchema.parse(await req.json()));
  return ok(report, `Report "${report.name}" saved`);
});

export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, [PERM.delete, PERM.create]);
  const { id } = await params;
  return ok(await deleteReport(ctx, id), "Report deleted");
});
