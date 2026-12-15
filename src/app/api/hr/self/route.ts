import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { myProfile } from "@/lib/hr/people";
import { HR_SELF_SERVICE_PERMISSIONS } from "@/lib/auth/permissionCatalog";

/**
 * The signed-in employee's own profile, leave balances, announcements and
 * holidays: every self-service screen (the app's My Workspace included) reads
 * it, so any self-service right opens it (Work location alone too).
 */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, HR_SELF_SERVICE_PERMISSIONS);
  return ok(await myProfile(ctx));
});
