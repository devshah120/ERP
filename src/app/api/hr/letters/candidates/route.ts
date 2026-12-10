import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { letterCandidates, letterCandidatesSchema } from "@/lib/hr/letters";

/** The employees the chosen template's letter can go to, with the screen's filters (Go). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-letter-generation.view");
  return ok(await letterCandidates(ctx, letterCandidatesSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});
