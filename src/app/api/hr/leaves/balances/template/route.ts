import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { z } from "zod";
import "@/models";
import { leaveBalanceTemplate } from "@/lib/hr/leaveBalanceUpload";

const yearQuery = z.coerce.number().int().min(2000).max(2100);

/** ?year=: the leave balance upload sheet with every employee on the rolls and their current figures. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-leave-balance-upload.view");
  const year = yearQuery.parse(req.nextUrl.searchParams.get("year") ?? new Date().getUTCFullYear());
  const bytes = await leaveBalanceTemplate(ctx, year);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="Leave-balances-${year}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
});
