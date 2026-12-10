import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { hasPermission, type AuthContext } from "@/lib/auth/context";
import { recordAudit } from "@/lib/services/auditService";
import { buildExportResponse, type ExportPayload } from "@/lib/export/exporter";
import { CustomReport } from "@/models/customReport";
import { Business } from "@/models/Business";
import { User } from "@/models/User";
import type { AnyDoc } from "@/lib/hr/common";
import { displayValue, runReport } from "./engine";
import { renderReportPdf } from "./pdf";
import { REPORT_CATEGORIES, DISPLAY_TYPES, reportConfigSchema, type ReportConfig, type SavedReportSummary } from "./types";

/*
 * Saved custom reports: a private report is its author's; a shared one is
 * listed for everyone who can open Custom Reports, and others may change or
 * delete it only with the edit / delete right. Reports are soft-deleted.
 */

export const PERM = { view: "hr-custom-reports.view", create: "hr-custom-reports.create", edit: "hr-custom-reports.edit", delete: "hr-custom-reports.delete" } as const;

const isOwnerRole = (ctx: AuthContext) => ctx.permissions.includes("*");

function canSee(ctx: AuthContext, r: AnyDoc) {
  return String(r.createdBy) === String(ctx.userId) || r.visibility === "SHARED" || isOwnerRole(ctx);
}
function canEdit(ctx: AuthContext, r: AnyDoc) {
  return String(r.createdBy) === String(ctx.userId) ? hasPermission(ctx, PERM.create) || hasPermission(ctx, PERM.edit) : r.visibility === "SHARED" && hasPermission(ctx, PERM.edit);
}
function canDelete(ctx: AuthContext, r: AnyDoc) {
  return String(r.createdBy) === String(ctx.userId) ? hasPermission(ctx, PERM.create) || hasPermission(ctx, PERM.delete) : r.visibility === "SHARED" && hasPermission(ctx, PERM.delete);
}

async function find(ctx: AuthContext, id: string): Promise<AnyDoc> {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Report not found");
  const r = await CustomReport.findOne({ _id: id, businessId: ctx.businessId, deletedAt: null }).lean<AnyDoc>();
  if (!r || !canSee(ctx, r)) throw AppError.notFound("Report not found");
  return r;
}

function toConfig(r: AnyDoc): ReportConfig {
  return reportConfigSchema.parse({
    name: r.name,
    description: r.description ?? "",
    category: r.category,
    modules: r.modules ?? [],
    columns: (r.columns ?? []).map((c: AnyDoc) => ({ key: c.key, label: c.label ?? "", width: c.width ?? 0 })),
    displayType: r.displayType,
    period: { kind: r.period?.kind ?? "THIS_MONTH", from: r.period?.from || undefined, to: r.period?.to || undefined },
    filters: (r.filters ?? []).map((g: AnyDoc) => ({ match: g.match, rules: (g.rules ?? []).map((x: AnyDoc) => ({ field: x.field, op: x.op, value: x.value ?? "", value2: x.value2 ?? "" })) })),
    groupBy: r.groupBy ?? [],
    aggregations: (r.aggregations ?? []).map((a: AnyDoc) => ({ field: a.field, fn: a.fn })),
    sort: r.sort?.field ? { field: r.sort.field, dir: r.sort.dir === "desc" ? "desc" : "asc" } : null,
    includeExited: Boolean(r.includeExited),
    visibility: r.visibility ?? "PRIVATE",
  });
}

export const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.enum(REPORT_CATEGORIES).optional().or(z.literal("")),
  displayType: z.enum(DISPLAY_TYPES).optional().or(z.literal("")),
  sort: z.enum(["updated", "created", "name"]).optional().default("updated"),
});

export async function listReports(ctx: AuthContext, params: z.infer<typeof listSchema>): Promise<SavedReportSummary[]> {
  const match: Record<string, unknown> = { businessId: ctx.businessId, deletedAt: null };
  if (!isOwnerRole(ctx)) match.$or = [{ createdBy: ctx.userId }, { visibility: "SHARED" }];
  if (params.category) match.category = params.category;
  if (params.displayType) match.displayType = params.displayType;
  if (params.q) match.name = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const sort: Record<string, 1 | -1> = params.sort === "name" ? { name: 1 } : params.sort === "created" ? { createdAt: -1 } : { updatedAt: -1 };
  const rows = await CustomReport.find(match).sort(sort).limit(1000).lean<AnyDoc[]>();
  const users = await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.createdBy)))] } }, { name: 1, email: 1 }).lean<AnyDoc[]>();
  const userName = new Map(users.map((u) => [String(u._id), (u.name as string) || (u.email as string) || "—"]));
  return rows.map((r) => summarize(ctx, r, userName.get(String(r.createdBy)) ?? "—"));
}

function summarize(ctx: AuthContext, r: AnyDoc, createdBy: string): SavedReportSummary {
  return {
    id: String(r._id),
    name: r.name,
    description: r.description ?? "",
    category: r.category,
    displayType: r.displayType,
    visibility: r.visibility,
    modules: r.modules ?? [],
    columnCount: (r.columns ?? []).length,
    createdBy,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
    lastRunAt: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
    mine: String(r.createdBy) === String(ctx.userId),
    canEdit: canEdit(ctx, r),
    canDelete: canDelete(ctx, r),
  };
}

export async function getReport(ctx: AuthContext, id: string) {
  const r = await find(ctx, id);
  const users = await User.find({ _id: { $in: [r.createdBy, r.updatedBy].filter(Boolean) } }, { name: 1, email: 1 }).lean<AnyDoc[]>();
  const nameOf = (id: unknown) => {
    const u = users.find((x) => String(x._id) === String(id));
    return u ? (u.name as string) || (u.email as string) : "—";
  };
  return { ...summarize(ctx, r, nameOf(r.createdBy)), updatedBy: r.updatedBy ? nameOf(r.updatedBy) : null, config: toConfig(r) };
}

async function assertUniqueName(ctx: AuthContext, name: string, exceptId?: string) {
  const clash = await CustomReport.findOne({
    businessId: ctx.businessId,
    deletedAt: null,
    createdBy: ctx.userId,
    name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }).lean();
  if (clash) throw AppError.conflict(`You already have a report called "${name}". Choose another name, or open that one.`, "REPORT_NAME_TAKEN");
}

const storable = (c: ReportConfig) => ({ ...c, period: { kind: c.period.kind, from: c.period.from ?? "", to: c.period.to ?? "" } });

export async function createReport(ctx: AuthContext, config: ReportConfig) {
  await assertUniqueName(ctx, config.name);
  const doc = await CustomReport.create({ businessId: ctx.businessId, ...storable(config), createdBy: ctx.userId, updatedBy: ctx.userId });
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "CREATE", module: "hr.custom-report", documentType: "CustomReport", documentId: doc._id, newValue: config });
  return getReport(ctx, String(doc._id));
}

export async function updateReport(ctx: AuthContext, id: string, config: ReportConfig) {
  const before = await find(ctx, id);
  if (!canEdit(ctx, before)) throw AppError.forbidden("You can't change this report. Use Save As to keep your own copy.");
  // Only the author decides whether their report is shared.
  if (String(before.createdBy) !== String(ctx.userId)) config = { ...config, visibility: before.visibility };
  if (String(before.createdBy) === String(ctx.userId)) await assertUniqueName(ctx, config.name, id);
  await CustomReport.updateOne({ _id: id, businessId: ctx.businessId }, { $set: { ...storable(config), updatedBy: ctx.userId } });
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.custom-report", documentType: "CustomReport", documentId: id, oldValue: toConfig(before), newValue: config });
  return getReport(ctx, id);
}

export async function duplicateReport(ctx: AuthContext, id: string) {
  const source = await find(ctx, id);
  const config = toConfig(source);
  let name = `${config.name} (copy)`.slice(0, 120);
  for (let i = 2; i < 50; i++) {
    const taken = await CustomReport.exists({ businessId: ctx.businessId, deletedAt: null, createdBy: ctx.userId, name });
    if (!taken) break;
    name = `${config.name} (copy ${i})`.slice(0, 120);
  }
  return createReport(ctx, { ...config, name, visibility: "PRIVATE" });
}

export async function deleteReport(ctx: AuthContext, id: string) {
  const r = await find(ctx, id);
  if (!canDelete(ctx, r)) throw AppError.forbidden("You can't delete this report.");
  await CustomReport.updateOne({ _id: id, businessId: ctx.businessId }, { $set: { deletedAt: new Date(), updatedBy: ctx.userId } });
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "DELETE", module: "hr.custom-report", documentType: "CustomReport", documentId: id, oldValue: toConfig(r) });
  return { id };
}

/** Runs a saved report as it was saved. */
export async function runSaved(ctx: AuthContext, id: string, page: number, pageSize: number) {
  const r = await find(ctx, id);
  const result = await runReport(ctx, toConfig(r), { page, pageSize });
  await CustomReport.updateOne({ _id: id, businessId: ctx.businessId }, { $set: { lastRunAt: new Date() } }, { timestamps: false });
  return result;
}

export async function savedConfig(ctx: AuthContext, id: string): Promise<ReportConfig> {
  return toConfig(await find(ctx, id));
}

/** The whole report as a download: Excel, CSV or PDF. */
export async function exportReport(ctx: AuthContext, config: ReportConfig | (Omit<ReportConfig, "name"> & { name: string }), format: "xlsx" | "csv" | "pdf"): Promise<Response> {
  const result = await runReport(ctx, config as ReportConfig, { page: 1, pageSize: 1, all: true });
  const title = result.title;
  if (format === "pdf") {
    const b = await Business.findById(ctx.businessId, { name: 1 }).lean<AnyDoc>();
    const bytes = await renderReportPdf({ business: b?.name ?? "", title, periodLabel: result.periodLabel, grainNote: result.grainNote, filterNote: result.filterNote, columns: result.columns, rows: result.rows, totals: result.totals, summary: result.summary });
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report";
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${slug}-${new Date().toISOString().slice(0, 10)}.pdf"` } });
  }
  // Files read best with Yes / No and month names; amounts and dates stay real numbers and dates.
  const fileType = (t: string) => (t === "money" || t === "number" || t === "date" ? t : "text");
  const payload: ExportPayload = {
    title,
    columns: result.columns.map((c) => ({ key: c.key, label: c.label, type: fileType(c.type) })),
    rows: result.rows.map((r) => {
      const out: Record<string, unknown> = { _bold: r._bold };
      for (const c of result.columns) out[c.key] = r._subtotal && typeof r[c.key] === "string" && !/^-?\d/.test(String(r[c.key])) ? r[c.key] : fileType(c.type) === "text" ? displayValue(r[c.key], c.type) : r[c.key];
      return out;
    }),
    totals: result.totals,
    summary: [{ label: "Period", value: result.periodLabel }, ...result.summary.map((s) => ({ label: s.label, value: s.value }))],
    filterNote: [result.grainNote, result.filterNote].filter(Boolean).join(" · "),
  };
  return buildExportResponse(payload, format);
}
