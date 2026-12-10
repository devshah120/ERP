import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { getPayslip } from "@/lib/hr/payroll";
import { renderPayslipsPdf, pdfFilename, pdfResponse } from "@/lib/hr/payslipPdf";
import { getPayrollSettings } from "@/lib/hr/payrollSettings";
import { loadBusinessLogo } from "@/lib/business/logo";

/** One payslip as a PDF file (HR). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-payroll.view", "hr-payroll-approve.view", "hr-payroll-disburse.view", "hr-payroll-rollback.view"]);
  const { id } = await params;
  const slip = await getPayslip(ctx, id, { self: false });
  const name = pdfFilename("Payslip", slip.employee.code, slip.period);
  return pdfResponse(await renderPayslipsPdf([slip], name, { showBankName: (await getPayrollSettings(ctx.businessId)).showBankNameOnPayslip, logo: await loadBusinessLogo(ctx.businessId) }), name);
});
