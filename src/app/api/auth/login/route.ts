import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { setAuthCookies } from "@/lib/auth/cookies";
import { loginSchema } from "@/lib/validation/authSchemas";
import { login } from "@/lib/services/authService";
import { isSuperAdminEmail } from "@/lib/auth/superAdminCredentials";
import { applySignIn } from "@/lib/auth/superAdminContext";
import { signIn as platformSignIn } from "@/lib/platform/auth";
import { AppError } from "@/lib/errors/AppError";
import "@/models";

export const POST = withApiHandler(async (req: NextRequest) => {
  const meta = getRequestMeta(req);
  enforceRateLimit(`login:${meta.ip ?? "unknown"}`, 10, 60_000);

  const body = await req.json();
  const input = loginSchema.parse(body);

  // If Super Admin logs in via the main login screen, seamlessly authenticate & redirect them
  // The Platform Owner may sign in here too: same console checks (lockout, allowlist, MFA) as /superadmin/login.
  // `superAdmin: true` is what the Android app looks for to refuse the account.
  if (isSuperAdminEmail(input.email)) {
    const result = await platformSignIn(input.email, input.password, meta).catch((err) => {
      if (err instanceof AppError && err.code === "SA_INVALID_CREDENTIALS") {
        throw AppError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
      }
      throw err;
    });
    const redirectTo = result.kind === "mfa" ? "/superadmin/login?step=mfa" : "/superadmin/dashboard";
    const res = ok({ superAdmin: true, redirectTo }, "Super Admin logged in successfully");
    applySignIn(res, result);
    return res;
  }

  const result = await login(input, meta);

  const res = ok({ user: result.user }, "Logged in successfully");
  setAuthCookies(res, result.accessToken, result.refreshToken, { persistent: input.rememberMe });
  return res;
});
