import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { listRecoverable } from "@/lib/recover/store";
import "@/models";

/** ?kind=DELETE|UPDATE&query=&page=: what can be restored. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "recover.view");
  const sp = req.nextUrl.searchParams;
  return ok(await listRecoverable(ctx, { kind: sp.get("kind") ?? "", query: sp.get("query") ?? "", page: Number(sp.get("page") ?? 1) || 1 }));
});
