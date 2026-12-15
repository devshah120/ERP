import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requireAnyPermission, requirePermission } from "@/lib/auth/context";
import { getResource } from "@/lib/resources/registry";
import { importDefinitionFor } from "@/lib/import/definitions";
import { parseImportFile, commitImport, previewImport, existingRowsMode, importChangedFields } from "@/lib/import/service";
import { resourceApprovalDocument, holdResourceWrite } from "@/lib/approvals/resourceApprovals";
import "@/models";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * Imports the uploaded file. The file is re-validated here rather than
 * trusting the preview: the preview is advisory, and the data could have
 * changed (or the payload been tampered with) between the two calls.
 */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const { resource } = await params;
  const def = importDefinitionFor(resource);
  const resourceDef = getResource(resource);
  if (!def || !resourceDef) throw AppError.notFound("This module does not support import");

  const ctx = getAuthContext(req);
  // Adding needs create, changing saved records edit (an Update sheet may only change them).
  requireAnyPermission(ctx, [resourceDef.permissions.create, resourceDef.permissions.edit]);

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw AppError.badRequest("Attach a file to import", "NO_FILE");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw AppError.badRequest("File is larger than 5 MB", "FILE_TOO_LARGE");
  }

  // Rows for records that already exist: "update" (the default) or "skip".
  const existing = existingRowsMode(form.get("existing") ?? "update");

  const sheet = await parseImportFile(file);
  const preview = await previewImport(resource, sheet, ctx);
  const updates = existing === "update" ? (preview.updateRows ?? 0) : 0;
  if (updates > 0) requirePermission(ctx, resourceDef.permissions.edit);
  if (preview.validRows > 0) requirePermission(ctx, resourceDef.permissions.create);

  // With an approval scheme for adding (or, for the rows that update, changing) these
  // records, the whole file waits for approval as one request. It is checked first,
  // so only a clean file is sent.
  const changed = updates > 0 ? importChangedFields(preview) : undefined;
  if (await resourceApprovalDocument(ctx, resourceDef, "import", changed)) {
    if (preview.errorRows > 0 || preview.errors.length > 0 || preview.missingHeaders.length > 0) {
      throw AppError.badRequest("Fix the rows with errors (see the preview) before sending the file for approval.", "IMPORT_HAS_ERRORS");
    }
    const held = await holdResourceWrite(ctx, resourceDef, { op: "import", sheet, existing, input: changed, rows: preview.validRows, updates });
    if (held) return ok(held, held.approvalMessage, 202);
  }

  const result = await commitImport(resource, sheet, ctx, { existing });
  return ok(result, importMessage(result));
});

/** "Imported 3 new record(s), updated 2, left 1 unchanged". */
function importMessage(r: { imported: number; updated: number; skippedDuplicates: number }) {
  const parts = [`Imported ${r.imported} new record(s)`];
  if (r.updated > 0) parts.push(`updated ${r.updated}`);
  if (r.skippedDuplicates > 0) parts.push(`left ${r.skippedDuplicates} existing record(s) as they were`);
  return parts.join(", ");
}
