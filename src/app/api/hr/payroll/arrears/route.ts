import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { ARREAR_MODULE, listArrears, arrearListSchema, createDayArrear, dayArrearSchema, createDaArrears, daArrearSchema } from "@/lib/hr/arrears";

/** Arrears, filtered by kind (INCREMENT / DAY / DA) and status. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  const params = arrearListSchema.parse(Object.fromEntries(req.nextUrl.searchParams));
  if (params.kind) requirePermission(ctx, ARREAR_MODULE[params.kind] + ".view");
  else requireAnyPermission(ctx, Object.values(ARREAR_MODULE).map((m) => `${m}.view`));
  return ok(await listArrears(ctx, params));
});

/** Creates a day arrear, or previews / creates DA arrears (`commit`). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  const body = await req.json();
  const { kind } = z.object({ kind: z.enum(["DAY", "DA"]) }).parse(body);
  requirePermission(ctx, ARREAR_MODULE[kind] + ".edit");
  if (kind === "DAY") return okOrHeld(await createDayArrear(ctx, dayArrearSchema.parse(body)), "Day arrear added to the next payroll", 201);
  const result = await createDaArrears(ctx, daArrearSchema.parse(body));
  if ("pendingApproval" in result) return ok(result, result.approvalMessage, 202);
  return ok(result, result.committed ? "DA arrears added to the next payroll" : undefined);
});
