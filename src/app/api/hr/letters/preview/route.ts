import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { previewLetter, letterPreviewSchema } from "@/lib/hr/letters";

/** One employee's letter as it would be issued; nothing is saved or numbered. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-letter-generation.view");
  return ok(await previewLetter(ctx, letterPreviewSchema.parse(await req.json())));
});
