import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import { getResource } from "@/lib/resources/registry";
import { importDefinitionFor } from "@/lib/import/definitions";
import { buildCsvTemplate, buildImportTemplate, csvExamples } from "@/lib/import/service";
import "@/models";

/** Downloads the sample import template for a module: Excel by default, CSV with `?format=csv`. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const { resource } = await params;
  const def = importDefinitionFor(resource);
  const resourceDef = getResource(resource);
  if (!def) throw AppError.notFound("This module does not support import");

  const ctx = getAuthContext(req);
  // Importing adds records (or, by their key, changes them), so gate the template behind the same permissions.
  if (resourceDef) requireAnyPermission(ctx, [resourceDef.permissions.create, resourceDef.permissions.edit]);

  if (req.nextUrl.searchParams.get("format") === "csv") {
    const buffer = buildCsvTemplate(def, await csvExamples(def, ctx));
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${resource}-import-template.csv"`,
      },
    });
  }

  const buffer = await buildImportTemplate(def, ctx);
  const filename = `${resource}-import-template.xlsx`;

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
});
