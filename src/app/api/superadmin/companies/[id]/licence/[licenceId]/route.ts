import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getSAContext } from "@/lib/auth/superAdminContext";
import { AppError } from "@/lib/errors/AppError";
import { activateLicence, licenceRecords, revokeLicence } from "@/lib/licence/service";
import "@/models";

const SA = { userId: null, label: "Super Admin" };
const schema = z.object({ action: z.enum(["activate", "revoke"]), reason: z.string().trim().max(300).default("") });

/** Apply an issued key to the company, or withdraw a licence. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  getSAContext(req);
  const { id, licenceId } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Company not found");
  const businessId = new Types.ObjectId(id);
  const { action, reason } = schema.parse(await req.json());
  if (action === "revoke") {
    await revokeLicence(businessId, licenceId, reason, SA);
    return ok(null, "Licence withdrawn.");
  }
  const target = (await licenceRecords(businessId)).find((x) => x.record.id === licenceId);
  if (!target) throw AppError.notFound("Licence not found");
  const result = await activateLicence(businessId, target.record.key, SA);
  return ok({ validTo: result.licence.validTo }, "Licence applied.");
});
