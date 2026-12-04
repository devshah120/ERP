import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { labourRunForPrint } from "@/lib/hr/labourPayroll";
import { renderWageSheetPdf } from "@/lib/hr/labourWagesPdf";
import { pdfFilename, pdfResponse } from "@/lib/hr/payslipPdf";

/** The wage sheet to print, with a signature column for the workers. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-payroll.view");
  const { id } = await params;
  const data = await labourRunForPrint(ctx, id);
  return pdfResponse(await renderWageSheetPdf(data), pdfFilename("Wage sheet", data.run.contractor.name, data.run.period));
});
