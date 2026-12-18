import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { lookupVisitor } from "@/lib/hr/visitors";

/** ?mobile=: a returning visitor's details from their last pass. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.create");
  return ok(await lookupVisitor(ctx, req.nextUrl.searchParams.get("mobile") ?? ""));
});
