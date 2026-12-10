import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { lettersForPrint } from "@/lib/hr/letters";

/** ?ids=a,b,c: the letters with their bodies, header and footer, for printing. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-letters.view", "hr-letter-generation.generate"]);
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return ok(await lettersForPrint(ctx, ids));
});
