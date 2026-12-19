import type { Types } from "mongoose";
import { Business } from "@/models";
import type { AnyDoc } from "./common";
import { getPayrollSettings } from "./payrollSettings";
import type { Establishment } from "./registerPdf";

/**
 * The establishment as the compliance registers print it: Payroll Settings →
 * Establishment details, with the workspace's legal name, address, city /
 * state and registration number where those are blank.
 */
export async function establishmentOf(businessId: Types.ObjectId): Promise<Establishment> {
  const [s, biz] = await Promise.all([getPayrollSettings(businessId), Business.findById(businessId, { legalName: 1, tradeName: 1, address: 1, city: 1, state: 1, registrationNumber: 1 }).lean<AnyDoc>()]);
  const address = [biz?.address, biz?.city, biz?.state].filter((x) => x && String(x).trim()).join(", ");
  return {
    name: s.establishmentName || biz?.legalName || biz?.tradeName || "",
    address: s.establishmentAddress || address,
    lin: s.establishmentLin,
    registration: s.establishmentRegistrationNo || biz?.registrationNumber || "",
    pf: s.establishmentPfCode,
    esic: s.establishmentEsicCode,
    pan: s.establishmentPan,
    tan: s.establishmentTan,
    nature: s.establishmentNature,
    principal: s.principalEmployer,
    location: s.establishmentLocation || biz?.city || "",
    signatory: s.signatoryName,
    signatoryDesignation: s.signatoryDesignation,
  };
}
