import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getSAContext } from "@/lib/auth/superAdminContext";
import { AppError } from "@/lib/errors/AppError";
import { LICENCE_MODULES } from "@/lib/licence/modules";
import { activateLicence, effectiveLicence, issueLicence, issueLicenceSchema, licenceRecords } from "@/lib/licence/service";
import { usageFor } from "@/lib/licence/limits";
import { emailLicence } from "@/lib/licence/email";
import "@/models";

const SA = { userId: null, label: "Super Admin" };

/** The company's licence state, usage and every key issued for it (the key text lets the owner copy or re-send it). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  getSAContext(req);
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Company not found");
  const businessId = new Types.ObjectId(id);
  const [licence, usage, records] = await Promise.all([effectiveLicence(businessId), usageFor(businessId), licenceRecords(businessId)]);
  return ok({
    source: licence.source,
    plan: licence.plan,
    products: licence.products,
    modules: licence.modules,
    limits: licence.limits,
    usage,
    validFrom: licence.validFrom,
    validTo: licence.validTo,
    expired: licence.expired,
    records: records.map(({ record: r }) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      plan: r.plan,
      products: r.products,
      modules: r.modules,
      limits: r.limits,
      validFrom: r.validFrom,
      validTo: r.validTo,
      issuedAt: r.issuedAt,
      activatedAt: r.activatedAt,
      notes: r.notes,
      key: r.key,
    })),
  });
});

const extra = z.object({
  /** Unticked = every module; ticked = only the modules listed. */
  moduleWise: z.boolean().default(false),
  /** Hosted: put the key to work on this company at once. */
  apply: z.boolean().default(true),
  /** Send the key to the registered email. */
  email: z.boolean().default(true),
});

/** Generates a licence key for the company; with `apply` it is activated straight away. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  getSAContext(req);
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Company not found");
  const body = (await req.json()) as Record<string, unknown>;
  const { moduleWise, apply, email } = extra.parse(body);
  const input = issueLicenceSchema.parse({
    ...body,
    businessId: id,
    deployment: "HOSTED",
    modules: moduleWise ? body.modules : [...LICENCE_MODULES],
  });
  const issued = await issueLicence(input, "Super Admin");
  let activated = false;
  if (apply) {
    await activateLicence(new Types.ObjectId(id), issued.key, SA);
    activated = true;
  }
  const mail = email ? await emailLicence(issued.record) : { sent: false, note: "" };
  return ok({ licenceId: issued.licenceId, key: issued.key, activated, emailed: mail.sent }, `${activated ? "Licence generated and applied." : "Licence generated."} ${mail.note}`.trim(), 201);
});
