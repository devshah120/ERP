import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { buildExportResponse, exportFilename } from "@/lib/export/exporter";
import { renderReportPdf } from "@/lib/hr/customReports/pdf";
import { geofenceReport, reportExport, reportPdf, reportSchema } from "@/lib/geofence/reports";

/** Geofence reports (?kind=employee|employee-day|geofence|branch|daily|weekly|monthly, ?format=json|xlsx|csv|pdf). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-reports.view");
  const params = reportSchema.parse(Object.fromEntries(req.nextUrl.searchParams));
  const report = await geofenceReport(ctx, params);
  if (params.format === "json") return ok(report);
  if (params.format === "pdf") {
    const bytes = await renderReportPdf(await reportPdf(ctx, report, params));
    return new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${exportFilename(`geofencing-${report.kind}`, "csv").replace(/\.csv$/, ".pdf")}"` },
    });
  }
  return buildExportResponse(reportExport(report, params), params.format);
});
