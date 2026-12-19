import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { okOrHeld } from "@/lib/approvals/http";
import "@/models";
import { listIssuedLetters, issuedListSchema, issueLetters, issueLettersSchema } from "@/lib/hr/letters";

/** Issued letters, newest first. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-letters.view");
  return ok(await listIssuedLetters(ctx, issuedListSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

/** Issues the template's letter to the chosen employees (Letter Generation → Save). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-letter-generation.generate");
  return okOrHeld(await issueLetters(ctx, issueLettersSchema.parse(await req.json())), (r) => `${r.issued} letter${r.issued === 1 ? "" : "s"} issued`);
});
