import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { AppError } from "@/lib/errors/AppError";
import "@/models";
import { PERM, exportReport, savedConfig } from "@/lib/hr/customReports/service";

/** Downloads a saved report (?format=xlsx|csv|pdf), from the dashboard. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  const { id } = await params;
  const format = req.nextUrl.searchParams.get("format") ?? "xlsx";
  if (format !== "xlsx" && format !== "csv" && format !== "pdf") throw AppError.badRequest("Choose Excel, CSV or PDF", "BAD_FORMAT");
  return exportReport(ctx, await savedConfig(ctx, id), format);
});
