import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import "@/models";
import { commitAttendanceImport } from "@/lib/hr/attendanceImport";
import { readUpload } from "../params";

/** Re-checks the file (the preview is advisory) and saves it, month by month per employee. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const { ctx, target, sheet } = await readUpload(req);
  const result = await commitAttendanceImport(ctx, target, sheet);
  return ok(result, result.message, result.pendingApproval && result.employees === 0 ? 202 : 200);
});
