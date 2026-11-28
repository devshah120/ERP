import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { myProfile } from "@/lib/hr/people";

/** The signed-in employee's own profile, leave balances, announcements and holidays. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-self.view", "hr-self-attendance.view", "hr-self-leave.view", "hr-self-payslips.view", "hr-self-claims.view", "hr-self-advances.view", "hr-self-team.view"]);
  return ok(await myProfile(ctx));
});
