import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { punch } from "@/lib/hr/attendance";
import { z } from "zod";
import { punchLocationSchema } from "@/lib/hr/punchLocation";

const body = z.object({ location: punchLocationSchema.optional() });

export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-self.view", "hr-self-attendance.view"]);
  // The web's punch button sends no body.
  const { location } = body.parse(await req.json().catch(() => ({})));
  const result = await punch(ctx, location);
  return ok(result, result.action === "CHECK_IN" ? `Checked in at ${result.time}` : `Checked out at ${result.time}`);
});
