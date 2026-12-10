import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { cancelIssuedLetter, cancelLetterSchema } from "@/lib/hr/letters";

/** Cancels an issued letter: it stays on record, marked cancelled, and prints with a CANCELLED mark. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-letters.cancel");
  const { id } = await params;
  return ok(await cancelIssuedLetter(ctx, id, cancelLetterSchema.parse(await req.json())), "Letter cancelled");
});
