import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { resetMonthAttendance, resetMonthSchema } from "@/lib/hr/attendance";

const body = z.object({ dryRun: z.boolean().optional().default(false) });

/**
 * Clears a month's marked attendance for one employee, a department or everyone (approved leave stays).
 * `dryRun: true` only counts what would be cleared, for the confirmation dialog.
 */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-attendance-monthly.reset");
  const raw = await req.json();
  const { dryRun } = body.parse(raw);
  // Counting needs no reason; the reset itself does.
  const result = await resetMonthAttendance(ctx, resetMonthSchema.parse(dryRun ? { reason: "Count only", ...raw } : raw), { dryRun });
  return okOrHeld(result, (r) => (dryRun ? `${r.deleted} day(s) would be cleared` : `Cleared ${r.deleted} day(s) of attendance for ${r.employees} employee(s)`));
});
