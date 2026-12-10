import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import "@/models";
import { previewLabourAttendanceImport } from "@/lib/hr/labourAttendanceImport";
import { readUpload } from "../params";

/** Checks an uploaded file against the chosen day or month and shows what would be saved. Writes nothing. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const { ctx, target, sheet } = await readUpload(req);
  return ok(await previewLabourAttendanceImport(ctx, target, sheet));
});
