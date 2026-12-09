import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import "@/models";
import { previewAttendanceImport } from "@/lib/hr/attendanceImport";
import { readUpload } from "../params";

/** Checks an uploaded file against the chosen month and shows what would be saved. Writes nothing. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const { ctx, target, sheet } = await readUpload(req);
  return ok(await previewAttendanceImport(ctx, target, sheet));
});
