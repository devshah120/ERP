import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import "@/models";
import { commitLabourAttendanceImport } from "@/lib/hr/labourAttendanceImport";
import { readUpload } from "../params";

/** Re-checks the file (the preview is advisory) and saves it: the whole day, or month by month per worker. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const { ctx, target, sheet } = await readUpload(req);
  const result = await commitLabourAttendanceImport(ctx, target, sheet);
  return ok(result, result.message, result.pendingApproval && result.workers === 0 ? 202 : 200);
});
