import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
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
  const result = await issueLetters(ctx, issueLettersSchema.parse(await req.json()));
  return ok(result, `${result.issued} letter${result.issued === 1 ? "" : "s"} issued`);
});
