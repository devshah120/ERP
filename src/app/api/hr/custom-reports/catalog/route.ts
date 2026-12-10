import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { z } from "zod";
import { REPORT_CATEGORIES } from "@/lib/hr/customReports/types";
import { catalogFor } from "@/lib/hr/customReports/engine";
import { PERM } from "@/lib/hr/customReports/service";

/** The modules and fields this user may report on (?category=EMPLOYEE|CONTRACTOR). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, PERM.view);
  const category = z.enum(REPORT_CATEGORIES).parse(req.nextUrl.searchParams.get("category"));
  return ok(await catalogFor(ctx, category));
});
