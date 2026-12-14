import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import type { NextRequest } from "next/server";
import { parseImportGrid } from "@/lib/import/service";
import { ATTENDANCE_IMPORT_KINDS, IMPORT_PERMISSION, readAttendanceGrid, type AttendanceImportKind, type ImportTarget } from "@/lib/hr/attendanceImport";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const target = z.object({
  kind: z.enum(ATTENDANCE_IMPORT_KINDS as [string, ...string[]]),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  layout: z.enum(["grid", "punches"]).optional(),
});

/** Who is importing what: the daily date or the month, and the permission of the screen it belongs to. */
export function importTarget(req: NextRequest, source: Record<string, unknown>): { ctx: ReturnType<typeof getAuthContext>; target: ImportTarget } {
  const ctx = getAuthContext(req);
  const parsed = target.safeParse(source);
  if (!parsed.success) throw AppError.badRequest("Choose the kind of import and the day or month", "BAD_IMPORT_TARGET");
  const kind = parsed.data.kind as AttendanceImportKind;
  requirePermission(ctx, IMPORT_PERMISSION[kind]);
  if (kind === "daily") {
    const date = parsed.data.date;
    if (!date || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw AppError.badRequest("Choose the date to import", "BAD_IMPORT_TARGET");
    return { ctx, target: { kind, date, year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) } };
  }
  if (!parsed.data.year || !parsed.data.month) throw AppError.badRequest("Choose the month to import", "BAD_IMPORT_TARGET");
  return { ctx, target: { kind, year: parsed.data.year, month: parsed.data.month, layout: parsed.data.layout } };
}

/** The uploaded file (form field "file": vertical, flat or Day1…Day31 month grid) and the target fields, parsed. */
export async function readUpload(req: NextRequest) {
  const form = await req.formData();
  const t = importTarget(req, Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")));
  const file = form.get("file");
  if (!(file instanceof File)) throw AppError.badRequest("Attach a file to import", "NO_FILE");
  if (file.size > MAX_UPLOAD_BYTES) throw AppError.badRequest("File is larger than 5 MB", "FILE_TOO_LARGE");
  const skipDuplicates = String(form.get("skipDuplicates") ?? "true") !== "false";
  return { ...t, target: { ...t.target, skipDuplicates }, sheet: readAttendanceGrid(await parseImportGrid(file), { year: t.target.year, month: t.target.month }) };
}
