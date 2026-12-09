import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { AppError } from "@/lib/errors/AppError";
import { z } from "zod";
import "@/models";
import { parseImportFile } from "@/lib/import/service";
import { importLeaveBalances } from "@/lib/hr/leaveBalanceUpload";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const yearQuery = z.coerce.number().int().min(2000).max(2100);

/** Upload a leave balance sheet: commit=false checks it, commit=true saves the changed figures when there are no errors. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-leave-balance-upload.edit");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw AppError.badRequest("Attach a file to upload", "NO_FILE");
  if (file.size > MAX_UPLOAD_BYTES) throw AppError.badRequest("File is larger than 5 MB", "FILE_TOO_LARGE");
  const year = yearQuery.parse(form.get("year"));
  const commit = String(form.get("commit") ?? "") === "true";
  const result = await importLeaveBalances(ctx, await parseImportFile(file), year, commit);
  return ok(result, result.approvalMessage ?? (result.committed ? "Leave balances uploaded" : undefined), result.pendingApproval ? 202 : 200);
});
