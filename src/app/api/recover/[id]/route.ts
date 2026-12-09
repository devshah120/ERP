import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { restoreRecord } from "@/lib/recover/store";
import "@/models";

const body = z.object({ newCode: z.string().trim().max(30).optional() });

/** Restores a deleted record (and what went with it) or an earlier version of an edited one. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "recover.restore");
  const { id } = await params;
  return ok(await restoreRecord(ctx, String(id), body.parse(await req.json().catch(() => ({})))));
});
