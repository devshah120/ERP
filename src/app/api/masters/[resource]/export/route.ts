import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { getResource } from "@/lib/resources/registry";
import { getResourceUi } from "@/lib/resources/ui/registry";
import { queryResource } from "@/lib/resources/handlers";
import { getPath } from "@/lib/resources/ui/paths";
import { buildExportResponse } from "@/lib/export/exporter";
import { describeFilters, resolveFormat, assertNotTruncated, EXPORT_PAGE_SIZE } from "@/lib/export/shared";
import type { ColumnConfig } from "@/lib/resources/ui/types";
import { isValidObjectId, type Types } from "mongoose";
import "@/models";

/** Exports a master listing, honouring the active search/filters and the
 *  user's column selection. Uses the same query function as the list screen. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const { resource } = await params;
  const def = getResource(resource);
  const ui = getResourceUi(resource);
  if (!def || !ui) throw AppError.notFound("Unknown resource");

  const ctx = getAuthContext(req);
  requirePermission(ctx, def.permissions.view);

  const searchParams = Object.fromEntries(req.nextUrl.searchParams);
  const format = resolveFormat(searchParams.format);

  const result = await queryResource(def, ctx.businessId, searchParams, {
    pageSizeOverride: EXPORT_PAGE_SIZE,
  });
  assertNotTruncated(result.total, result.items.length);

  const requested = searchParams.columns
    ? new Set(
        searchParams.columns
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      )
    : null;
  const selected = requested ? ui.columns.filter((c) => requested.has(c.key)) : ui.columns;
  const finalColumns = selected.length > 0 ? selected : ui.columns;

  const labels = await referenceLabels(finalColumns, result.items, ctx.businessId);

  const rows = result.items.map((item) => {
    const row: Record<string, unknown> = {};
    for (const col of finalColumns) row[col.key] = displayValue(getPath(item, col.key), col, labels.get(col.key));
    return row;
  });

  return buildExportResponse(
    {
      title: ui.title,
      columns: finalColumns.map((c) => ({ key: c.key, label: c.label, type: exportType(c) })),
      rows,
      filterNote: describeFilters(searchParams),
      summary: [{ label: "Records", value: String(result.total) }],
    },
    format
  );
});

/** The exporter's own types are money / number / date; the rest are written as text. */
function exportType(col: ColumnConfig): string | undefined {
  return col.type === "count" ? "number" : col.type;
}

/** "FULL_TIME" → "Full time", as the list screen shows a label column without its own labels. */
function humanize(value: string): string {
  const s = value.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A cell as the list screen shows it: linked records by name, labels as text, Yes / No. */
function displayValue(value: unknown, col: ColumnConfig, names: Map<string, string> | undefined): unknown {
  if (col.type === "count") return Array.isArray(value) ? value.length : 0;
  if (value === null || value === undefined || value === "") return value;
  if (col.type === "reference") {
    const ids = Array.isArray(value) ? value : [value];
    return ids
      .map((id) => names?.get(String(id)))
      .filter(Boolean)
      .join(", ");
  }
  if (col.type === "label") return col.labels?.[String(value)] ?? humanize(String(value));
  if (col.type === "yesno" || typeof value === "boolean") return value ? "Yes" : "No";
  return value;
}

/**
 * Names of the records the reference columns link to, per column: id → label. Deleted records
 * are included, so an old link still reads as the name it had.
 */
async function referenceLabels(
  columns: ColumnConfig[],
  items: Record<string, unknown>[],
  businessId: string | Types.ObjectId
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  for (const col of columns) {
    if (col.type !== "reference" || !col.reference) continue;
    const refDef = getResource(col.reference.resource);
    if (!refDef) continue;
    const ids = new Set<string>();
    for (const item of items) {
      const v = getPath(item, col.key);
      for (const id of Array.isArray(v) ? v : [v]) {
        if (id && isValidObjectId(id)) ids.add(String(id));
      }
    }
    if (ids.size === 0) continue;
    const labelField = col.reference.labelField;
    const docs = await refDef.model
      .find({ businessId, _id: { $in: [...ids] } })
      .select(labelField)
      .lean<Record<string, unknown>[]>();
    out.set(col.key, new Map(docs.map((d) => [String(d._id), String(getPath(d, labelField) ?? "")])));
  }
  return out;
}
