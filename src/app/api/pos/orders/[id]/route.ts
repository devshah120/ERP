import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission, requireAnyPermission } from "@/lib/auth/context";
import { getOrder, cancelOrder } from "@/lib/pos/service";
import "@/models";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["pos-bills.view", "pos.view"]);
  return ok(await getOrder(id, ctx));
});

/** Void the sale. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const ctx = getAuthContext(req);
  requirePermission(ctx, "pos-bills.cancel");
  const { reason } = z.object({ reason: z.string().trim().min(1, "A reason is required").max(500) }).parse(await req.json());
  return ok(await cancelOrder(id, reason, ctx), "Sale cancelled");
});