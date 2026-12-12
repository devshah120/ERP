import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getSAContext } from "@/lib/auth/superAdminContext";
import { AppError } from "@/lib/errors/AppError";
import { extendTrial, extendTrialSchema, trialState } from "@/lib/licence/trial";
import { emailLicence } from "@/lib/licence/email";
import "@/models";

const SA = { userId: null, label: "Super Admin" };

/** Is this company on a trial, and how many extensions are left. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  getSAContext(req);
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Company not found");
  return ok(await trialState(id));
});

/** Extends the trial (at most twice): issues and applies a new trial key. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  getSAContext(req);
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Company not found");
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const input = extendTrialSchema.parse(body);
  const result = await extendTrial(new Types.ObjectId(id), input, SA);
  const mail = body.sendEmail === false ? { sent: false, note: "" } : await emailLicence(result.record);
  return ok(
    { licenceId: result.licenceId, key: result.key, validFrom: result.validFrom, validTo: result.validTo, extensionsLeft: result.extensionsLeft, emailed: mail.sent },
    `Trial extended until ${result.validTo}. ${mail.note}`.trim(),
  );
});
