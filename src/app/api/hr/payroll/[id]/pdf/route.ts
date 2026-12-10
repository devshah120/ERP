import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { runPayslipsForPrint } from "@/lib/hr/payroll";
import { renderPayslipsPdf, pdfFilename, pdfResponse } from "@/lib/hr/payslipPdf";
import { getPayrollSettings } from "@/lib/hr/payrollSettings";
import { loadBusinessLogo } from "@/lib/business/logo";

/** Every payslip of a payroll run in one PDF, one page each. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-payroll.view", "hr-payroll-approve.view", "hr-payroll-disburse.view", "hr-payroll-rollback.view"]);
  const { id } = await params;
  const run = await runPayslipsForPrint(ctx, id);
  const name = pdfFilename("Payslips", run.period);
  return pdfResponse(await renderPayslipsPdf(run.slips, name, { showBankName: (await getPayrollSettings(ctx.businessId)).showBankNameOnPayslip, logo: await loadBusinessLogo(ctx.businessId) }), name);
});
