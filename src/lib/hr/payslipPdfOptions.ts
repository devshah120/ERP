import type { Types } from "mongoose";
import { Employee } from "@/models/hr";
import { loadBusinessLogo } from "@/lib/business/logo";
import type { AnyDoc } from "./common";
import { establishmentOf } from "./establishment";
import { getPayrollSettings } from "./payrollSettings";
import type { PayslipPdfOptions } from "./payslipPdf";

/**
 * What the wage slip PDF needs besides the payslips: Payroll Settings (bank
 * name), the logo, the establishment details and each employee's father's /
 * husband's name, which the payslip's snapshot doesn't keep.
 */
export async function payslipPdfOptions(businessId: Types.ObjectId, slips: { employeeId?: string; employee: { code: string } }[]): Promise<PayslipPdfOptions> {
  const ids = slips.map((s) => s.employeeId).filter(Boolean);
  const [settings, logo, establishment, emps] = await Promise.all([
    getPayrollSettings(businessId),
    loadBusinessLogo(businessId),
    establishmentOf(businessId),
    Employee.find({ businessId, _id: { $in: ids } }, { employeeCode: 1, fatherOrSpouseName: 1 }).lean<AnyDoc[]>(),
  ]);
  return {
    showBankName: settings.showBankNameOnPayslip,
    logo,
    establishment,
    employees: new Map(emps.map((e) => [String(e.employeeCode), { fatherName: e.fatherOrSpouseName ?? "" }])),
  };
}
