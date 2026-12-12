import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { applySignIn } from "@/lib/auth/superAdminContext";
import { signIn } from "@/lib/platform/auth";
import { AppError } from "@/lib/errors/AppError";

const schema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(200),
});

/** Console sign-in, step one. Answers `mfaRequired` when an authenticator code must follow. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const meta = getRequestMeta(req);
  try {
    enforceRateLimit(`sa-login:${meta.ip ?? "unknown"}`, 10, 60_000);
  } catch {
    throw AppError.tooManyRequests("Too many sign-in attempts. Try again in a minute.");
  }
  const { email, password } = schema.parse(await req.json());
  const result = await signIn(email, password, meta);
  const res = ok(result.kind === "mfa" ? { mfaRequired: true } : { mfaRequired: false, email: email.trim().toLowerCase() });
  applySignIn(res, result);
  return res;
});
