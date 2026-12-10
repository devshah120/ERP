import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { letterGenerationOptions } from "@/lib/hr/letters";

/** Templates and filter choices for Letter Generation and Issued Letters. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-letter-generation.view", "hr-letters.view"]);
  return ok(await letterGenerationOptions(ctx));
});
