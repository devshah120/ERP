import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { getSAContext } from "@/lib/auth/superAdminContext";
import { TRIAL_DEFAULTS, startTrial, startTrialSchema } from "@/lib/licence/trial";
import { emailLicence } from "@/lib/licence/email";
import "@/models";

/** The defaults the Start-trial form is pre-filled with. */
export const GET = withApiHandler(async (req: NextRequest) => {
  getSAContext(req);
  return ok(TRIAL_DEFAULTS);
});

/** Creates a trial workspace and its trial key in one step, to hand to a prospect for a demo. */
export const POST = withApiHandler(async (req: NextRequest) => {
  getSAContext(req);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const input = startTrialSchema.parse(body);
  const result = await startTrial(input, { userId: null, label: "Super Admin" });
  const mail = body.sendEmail === false ? { sent: false, note: "" } : await emailLicence(result.record);
  return created(
    { businessId: result.businessId, loginEmail: input.email, validFrom: result.validFrom, validTo: result.validTo, key: result.key, emailed: mail.sent },
    `Trial created until ${result.validTo}. ${mail.note}`.trim(),
  );
});
