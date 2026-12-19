import { NextRequest, NextResponse } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { hrReportPermission } from "@/lib/auth/permissionCatalog";
import { hrReport } from "@/lib/hr/insights";
import { pfEcrFile } from "@/lib/hr/ecr";
import { applyReportView, parseReportView } from "@/lib/hr/reportView";
import { monthQuery } from "@/lib/hr/common";
import { buildExportResponse, exportFilename } from "@/lib/export/exporter";
import { parseMonthParam } from "@/lib/hr/periodRange";
import { hrReport as catalogEntry } from "@/lib/hr/reportCatalog";
import { registerFormat } from "@/lib/hr/registerFormats";
import { renderRegisterPdf } from "@/lib/hr/registerPdf";
import { establishmentOf } from "@/lib/hr/establishment";
import { reportPeriodLabel } from "@/lib/hr/reportPeriod";
import { tdsCertificatesPdf } from "@/lib/hr/form130";

/**
 * ?year=&month= scope the report (the salary breakdown also takes
 * groupBy=DEPARTMENT|STRUCTURE and detail=1, the leave book employeeId);
 * ?format=pdf prints it as its statutory register (registerFormats.ts);
 * ?format=xlsx|csv downloads it instead of returning JSON, narrowed to what
 * the screen shows by f.<column>=, q= and columns= (see reportView.ts). The PF statement's
 * ?format=txt is the ECR upload file; skip=1 leaves out members whose line
 * the portal would refuse.
 */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { report } = await params;
  requirePermission(ctx, hrReportPermission(report));
  const sp = req.nextUrl.searchParams;
  const format = sp.get("format");
  if (report === "pf-statement" && format === "txt") {
    const { year, month } = monthQuery.parse({ year: sp.get("year"), month: sp.get("month") });
    const file = await pfEcrFile(ctx, year, month, sp.get("skip") === "1");
    return new NextResponse(file.text, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${file.fileName}"`, "Cache-Control": "no-store" },
    });
  }
  const payload = await hrReport(ctx, report, {
    year: sp.get("year") ? Number(sp.get("year")) : undefined,
    month: sp.get("month") ? Number(sp.get("month")) : undefined,
    financial: sp.get("fy") === "1",
    groupBy: sp.get("groupBy") ?? undefined,
    detail: sp.get("detail") === "1",
    employeeId: sp.get("employeeId") || undefined,
    // Salary register and breakdown: ?from=YYYY-MM&to=YYYY-MM instead of one month.
    from: parseMonthParam(sp.get("from")) ?? undefined,
    to: parseMonthParam(sp.get("to")) ?? undefined,
  });
  if (format === "pdf") {
    const shown = applyReportView(payload, parseReportView(sp));
    const def = catalogEntry(report);
    const layout = registerFormat(report, shown.title);
    // Form 16 prints as the certificates themselves (Form 130 from tax year 2026-27), one page per employee shown.
    const bytes =
      report === "form-16"
        ? await tdsCertificatesPdf(ctx, Number(sp.get("year")) || new Date().getUTCFullYear(), new Set(shown.rows.map((r) => String(r.employeeCode))))
        : await renderRegisterPdf({ report: shown, format: layout, establishment: await establishmentOf(ctx.businessId), period: reportPeriodLabel(def?.needs ?? "none", sp) });
    return new NextResponse(Buffer.from(bytes), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${exportFilename(layout.form ? `${layout.form} ${layout.title}` : layout.title, "pdf")}"`, "Cache-Control": "no-store" },
    });
  }
  if (format === "xlsx" || format === "csv") return buildExportResponse(applyReportView(payload, parseReportView(sp)), format);
  return ok(payload);
});
