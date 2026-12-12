import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { applySignIn } from "@/lib/auth/superAdminContext";
import { SA_CHALLENGE_COOKIE } from "@/lib/auth/superAdminTokens";
import { completeMfa } from "@/lib/platform/auth";
import { AppError } from "@/lib/errors/AppError";

const schema = z.object({ code: z.string().trim().min(6).max(20) });

/** Console sign-in, step two: the authenticator code (or a recovery code). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const meta = getRequestMeta(req);
  try {
    enforceRateLimit(`sa-mfa:${meta.ip ?? "unknown"}`, 10, 60_000);
  } catch {
    throw AppError.tooManyRequests("Too many attempts. Try again in a minute.");
  }
  const { code } = schema.parse(await req.json());
  const result = await completeMfa(req.cookies.get(SA_CHALLENGE_COOKIE)?.value, code, meta);
  const res = ok({ signedIn: true });
  applySignIn(res, result);
  return res;
});
