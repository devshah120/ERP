import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { postOtLeave, overtimeQuery } from "@/lib/hr/overtime";

/** Credits the month's OT days as leave for employees whose OT is applicable as Leave. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-overtime.process");
  return okOrHeld(await postOtLeave(ctx, overtimeQuery.parse(await req.json())), "OT days credited as leave");
});
