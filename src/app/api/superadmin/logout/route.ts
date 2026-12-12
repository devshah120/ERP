import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { clearSACookie } from "@/lib/auth/superAdminContext";
import { SA_COOKIE } from "@/lib/auth/superAdminTokens";
import { resolveSession, revokeSession, logSecurityEvent } from "@/lib/platform/auth";

/** Ends this console session. Always clears the cookies, even for an already-ended session (the Android app calls this too). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const meta = getRequestMeta(req);
  try {
    const ctx = await resolveSession(req.cookies.get(SA_COOKIE)?.value, meta);
    await revokeSession(ctx.sessionId, "LOGOUT");
    await logSecurityEvent("LOGOUT", { adminId: ctx.adminId, email: ctx.email, meta });
  } catch {
    // No live session: nothing to revoke.
  }
  const res = ok(null);
  clearSACookie(res);
  return res;
});
