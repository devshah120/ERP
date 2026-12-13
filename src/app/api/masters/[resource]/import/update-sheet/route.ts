import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { getResource } from "@/lib/resources/registry";
import { importDefinitionFor } from "@/lib/import/definitions";
import { buildCsvTemplate, buildImportTemplate, updateSheetRows } from "@/lib/import/service";
import "@/models";

/**
 * The Update sheet: the import columns filled with every saved record, each row carrying its Record ID.
 * Edited and uploaded through the usual import preview / commit, it changes those records.
 * Excel by default, CSV with `?format=csv`.
 */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const { resource } = await params;
  const def = importDefinitionFor(resource);
  const resourceDef = getResource(resource);
  if (!def || !resourceDef) throw AppError.notFound("This module does not support import");

  const ctx = getAuthContext(req);
  // The sheet lists the saved records and exists to change them.
  requirePermission(ctx, resourceDef.permissions.view);
  requirePermission(ctx, resourceDef.permissions.edit);

  const update = await updateSheetRows(def, ctx);
  const csv = req.nextUrl.searchParams.get("format") === "csv";
  const buffer = csv ? buildCsvTemplate(def, undefined, update) : await buildImportTemplate(def, ctx, update);
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": csv ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${resource}-update-sheet.${csv ? "csv" : "xlsx"}"`,
    },
  });
});
