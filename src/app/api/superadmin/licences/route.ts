import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getSAContext } from "@/lib/auth/superAdminContext";
import { LICENCE_MODULES } from "@/lib/licence/modules";
import { issueLicence, issueLicenceSchema } from "@/lib/licence/service";
import { emailLicence } from "@/lib/licence/email";
import "@/models";

/** A key for a company that is not on this server (on-premise): the company and its registered email are typed in. */
export const POST = withApiHandler(async (req: NextRequest) => {
  getSAContext(req);
  const body = (await req.json()) as Record<string, unknown>;
  const { moduleWise } = z.object({ moduleWise: z.boolean().default(false) }).parse(body);
  const input = issueLicenceSchema.parse({ ...body, businessId: undefined, deployment: "ONPREM", modules: moduleWise ? body.modules : [...LICENCE_MODULES] });
  const issued = await issueLicence(input, "Super Admin");
  const mail = await emailLicence(issued.record);
  return ok({ licenceId: issued.licenceId, key: issued.key, emailed: mail.sent }, `Licence key generated. ${mail.note}`, 201);
});
