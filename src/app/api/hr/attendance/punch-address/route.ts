import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { punchAddress } from "@/lib/hr/punchLocation";

const query = z.object({ id: z.string(), which: z.enum(["in", "out"]) });

/** ?id=<attendance>&which=in|out: the readable address of a check-in / check-out, for HR only. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-attendance.view", "hr-attendance-monthly.view"]);
  enforceRateLimit(`punch-address:${String(ctx.userId)}`, 600, 60_000);
  const { id, which } = query.parse(Object.fromEntries(req.nextUrl.searchParams));
  return ok(await punchAddress(ctx, id, which));
});
