import { randomUUID } from "node:crypto";
import mongoose, { Types, type ClientSession, type Model } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { DeletedRecord } from "@/models/DeletedRecord";
import { recordAudit } from "@/lib/services/auditService";
import { effectiveLicence } from "@/lib/licence/service";
import type { AuthContext } from "@/lib/auth/context";
import type { Impact } from "./dependencies";

/*
 * Saving what is deleted or edited, and putting it back (the Recover screen).
 * Delete stays a soft delete; the saved copy adds what soft delete loses — the
 * previous status, what went with the record and which links were removed.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyModel = Model<any>;

const CODE_FIELDS = ["employeeCode", "contractorCode", "workerCode", "itemCode", "customerCode", "vendorCode", "categoryCode", "brandCode", "unitCode", "agentCode", "transporterCode", "documentNumber", "couponCode", "code"];

function describe(doc: Doc) {
  const codeField = CODE_FIELDS.find((f) => typeof doc?.[f] === "string" && doc[f]) ?? "";
  return { codeField, code: codeField ? String(doc[codeField]) : "", name: String(doc?.name ?? doc?.title ?? doc?.fileName ?? "") };
}

async function inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * Soft-deletes a record, with anything that goes with it, and saves copies of
 * all of it in the same transaction: either everything is recoverable or
 * nothing is deleted.
 */
export async function softDeleteWithCopy(ctx: AuthContext, args: { resource: string; label: string; model: AnyModel; id: Types.ObjectId; impact: Impact }): Promise<void> {
  const { businessId, userId } = ctx;
  const batchId = randomUUID();
  const gone = { deletedAt: new Date(), status: "INACTIVE", updatedBy: userId };

  await inTransaction(async (session) => {
    const remove = async (model: AnyModel, id: Types.ObjectId, order: number, label: string, links: Doc[] = []) => {
      const before = await model.collection.findOne({ _id: id, businessId, deletedAt: null }, { session });
      if (!before) throw AppError.notFound(`${label} not found`);
      await DeletedRecord.create(
        [{ businessId, batchId, order, kind: "DELETE", resource: args.resource, label, modelName: model.modelName, documentId: id, ...describe(before), before, links, deletedBy: userId }],
        { session }
      );
      await model.updateOne({ _id: id, businessId }, { $set: gone }, { session, timestamps: true });
    };

    const links = args.impact.detach.map((d) => ({ modelName: d.model.modelName, field: d.field, ids: d.ids }));
    await remove(args.model, args.id, 0, args.label, links);
    for (const c of args.impact.cascade) {
      for (const id of c.ids) await remove(c.model, id, 1, c.model.modelName.replace(/([a-z])([A-Z])/g, "$1 $2"));
    }
    for (const d of args.impact.detach) {
      await d.model.updateMany({ businessId, _id: { $in: d.ids } }, { $pull: { [d.field]: args.id }, $set: { updatedBy: userId } }, { session });
    }
  });
}

/** Saves a copy of something about to be removed outright (a draft document, a role, a file). */
export async function copyBeforeHardDelete(ctx: AuthContext, args: { resource: string; label: string; model: AnyModel; id: Types.ObjectId }): Promise<void> {
  const before = await args.model.collection.findOne({ _id: args.id, businessId: ctx.businessId });
  if (!before) return;
  try {
    await DeletedRecord.create({ businessId: ctx.businessId, batchId: randomUUID(), kind: "DELETE", hard: true, resource: args.resource, label: args.label, modelName: args.model.modelName, documentId: args.id, ...describe(before), before, deletedBy: ctx.userId });
  } catch (err) {
    // Too large to copy (a big file): the delete goes ahead as before, just not recoverable.
    console.error("[recover] could not keep a copy", args.resource, String(args.id), err);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const IGNORED = new Set(["_id", "businessId", "updatedAt", "updatedBy", "createdAt", "createdBy", "__v", "deletedAt"]);

/** Reads a record as stored, for comparing around an edit. */
export function rawRecord(model: AnyModel, businessId: Types.ObjectId, id: Types.ObjectId): Promise<Doc> {
  return model.collection.findOne({ _id: id, businessId });
}

/** Keeps the old values of an edit. Never fails the edit itself. */
export async function copyEdit(ctx: AuthContext, args: { resource: string; label: string; model: AnyModel; id: Types.ObjectId; before: Doc }): Promise<void> {
  try {
    const now = await rawRecord(args.model, ctx.businessId, args.id);
    if (!now || !args.before) return;
    const changedFields = [...new Set([...Object.keys(args.before), ...Object.keys(now)])].filter((f) => !IGNORED.has(f) && !same(args.before[f], now[f]));
    if (changedFields.length === 0) return;
    const after = Object.fromEntries(changedFields.map((f) => [f, now[f] ?? null]));
    await DeletedRecord.create({ businessId: ctx.businessId, batchId: randomUUID(), kind: "UPDATE", resource: args.resource, label: args.label, modelName: args.model.modelName, documentId: args.id, ...describe(now), before: args.before, after, changedFields, deletedBy: ctx.userId });
  } catch (err) {
    console.error("[recover] could not keep the previous version", args.resource, String(args.id), err);
  }
}

/* ------------------------------------------------------------------ */
/* Restore                                                             */
/* ------------------------------------------------------------------ */

/** Links that must point at a live record once restored: model → [field, parent model, what to call it]. */
const PARENTS: Record<string, [string, string, string][]> = {
  Contractor: [["parentContractorId", "Contractor", "main contractor"]],
  Holiday: [["calendarId", "HolidayCalendar", "holiday calendar"]],
  ShiftRotation: [
    ["employeeId", "Employee", "employee"],
    ["shift1Id", "Shift", "1st shift"],
    ["shift2Id", "Shift", "2nd shift"],
    ["shift3Id", "Shift", "3rd shift"],
    ["shift4Id", "Shift", "4th shift"],
  ],
  GradeLeaveGroup: [
    ["gradeId", "HrGrade", "grade"],
    ["leaveGroupId", "LeaveGroup", "leave group"],
  ],
  Category: [["parentId", "Category", "parent category"]],
  Account: [["parentId", "Account", "parent account"]],
  Warehouse: [["branchId", "Branch", "branch"]],
  Item: [
    ["categoryId", "Category", "category"],
    ["brandId", "Brand", "brand"],
    ["unitId", "Unit", "unit"],
  ],
};

const model = (name: string): AnyModel => {
  const m = mongoose.models[name] as AnyModel | undefined;
  if (!m) throw AppError.badRequest(`This kind of record (${name}) can't be restored`, "NOT_RESTORABLE");
  return m;
};

async function isLive(name: string, businessId: Types.ObjectId, id: unknown, session: ClientSession): Promise<boolean> {
  return Boolean(await model(name).collection.findOne({ _id: id as Types.ObjectId, businessId, deletedAt: null }, { session }));
}

/** Refuses a restore that would leave the record broken (checked after the batch is back, inside the transaction). */
async function assertRestorable(businessId: Types.ObjectId, entry: Doc, session: ClientSession): Promise<void> {
  const doc = await model(entry.modelName).collection.findOne({ _id: entry.documentId, businessId }, { session });
  if (!doc) return;
  const label = `${entry.label} ${entry.code || entry.name}`.trim();
  for (const [field, parent, what] of PARENTS[entry.modelName] ?? []) {
    if (doc[field] && !(await isLive(parent, businessId, doc[field], session))) {
      throw AppError.conflict(`${label}: its ${what} is deleted. Restore that first.`, "PARENT_DELETED");
    }
  }
  if (entry.modelName === "ContractWorker") {
    const live = await model("Contractor").collection.countDocuments({ businessId, _id: { $in: doc.contractorIds ?? [] }, deletedAt: null }, { session });
    if (live === 0) throw AppError.conflict(`${label}: every contractor of this worker is deleted. Restore a contractor first.`, "PARENT_DELETED");
  }
  if (entry.modelName === "Contractor") {
    // Restoring must not close a loop of sub-contractors.
    const seen = new Set([String(doc._id)]);
    let next = doc.parentContractorId;
    while (next) {
      if (seen.has(String(next))) throw AppError.conflict(`${label}: restoring it would make a loop of sub-contractors. Change the other contractor's parent first.`, "CONTRACTOR_LOOP");
      seen.add(String(next));
      next = (await model("Contractor").collection.findOne({ _id: next, businessId }, { session }))?.parentContractorId;
    }
  }
  if (entry.modelName === "Employee") {
    const limit = (await effectiveLicence(businessId)).limits.employees;
    if (limit !== null && limit !== undefined) {
      const working = await model("Employee").collection.countDocuments({ businessId, deletedAt: null, employmentStatus: { $in: ["PROBATION", "CONFIRMED", "ON_NOTICE"] } }, { session });
      if (working > limit) throw AppError.forbidden(`Restoring would exceed your plan's ${limit} active employees.`, "EMPLOYEE_LIMIT_REACHED");
    }
    if (doc.userId && (await model("Employee").collection.countDocuments({ businessId, userId: doc.userId, deletedAt: null, _id: { $ne: doc._id } }, { session })) > 0) {
      throw AppError.conflict(`${label}: their login is now linked to another employee.`, "LOGIN_ALREADY_LINKED");
    }
  }
  if ((entry.modelName === "Contractor" || entry.modelName === "ContractWorker") && doc.status !== "INACTIVE") {
    const kind = entry.modelName === "Contractor" ? "contractors" : "contractWorkers";
    const limit = (await effectiveLicence(businessId)).limits[kind];
    if (limit !== null && limit !== undefined) {
      const active = await model(entry.modelName).collection.countDocuments({ businessId, deletedAt: null, status: "ACTIVE" }, { session });
      if (active >= limit) {
        throw AppError.forbidden(`Restoring would exceed your licence's ${limit} active ${kind === "contractors" ? "contractors" : "contract workers"}.`, kind === "contractors" ? "CONTRACTOR_LIMIT_REACHED" : "CONTRACT_WORKER_LIMIT_REACHED");
      }
    }
  }
  // Only one default shift and one default holiday calendar: the one in use now stays the default.
  if ((entry.modelName === "Shift" || entry.modelName === "HolidayCalendar") && doc.isDefault) {
    const other = await model(entry.modelName).collection.countDocuments({ businessId, deletedAt: null, isDefault: true, _id: { $ne: doc._id } }, { session });
    if (other > 0) await model(entry.modelName).collection.updateOne({ _id: doc._id, businessId }, { $set: { isDefault: false } }, { session });
  }
}

const codeTaken = (err: unknown) => typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;

/** Puts back a deleted record (with everything deleted along with it) or an earlier version of an edited one. */
export async function restoreRecord(ctx: AuthContext, id: string, opts: { newCode?: string } = {}): Promise<{ restored: number; label: string }> {
  const { businessId, userId } = ctx;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Nothing to restore");
  const picked = await DeletedRecord.findOne({ _id: id, businessId }).lean<Doc>();
  if (!picked) throw AppError.notFound("Nothing to restore");
  if (picked.restoredAt) throw AppError.conflict("This was already restored.", "ALREADY_RESTORED");

  const entries: Doc[] =
    picked.kind === "DELETE" ? await DeletedRecord.find({ businessId, batchId: picked.batchId, restoredAt: null }).sort({ order: 1 }).lean<Doc[]>() : [picked];
  const newCode = opts.newCode?.trim().toUpperCase();

  try {
    await inTransaction(async (session) => {
      for (const e of entries) {
        const collection = model(e.modelName).collection;
        const code = newCode && e.order === 0 && e.codeField ? { [e.codeField]: newCode } : {};
        if (e.kind === "UPDATE") {
          const current = await collection.findOne({ _id: e.documentId, businessId }, { session });
          if (!current || current.deletedAt) throw AppError.conflict("The record is deleted now. Restore it first.", "RECORD_DELETED");
          if (e.changedFields.some((f: string) => !same(current[f], e.after?.[f]))) {
            throw AppError.conflict("The record was changed again after this edit. Restore the later change first.", "CHANGED_SINCE");
          }
          const set: Doc = { updatedAt: new Date(), updatedBy: userId };
          const unset: Doc = {};
          for (const f of e.changedFields as string[]) {
            if (e.before[f] === undefined) unset[f] = "";
            else set[f] = e.before[f];
          }
          await collection.updateOne({ _id: e.documentId, businessId }, { $set: { ...set, ...code }, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { session });
        } else if (e.hard) {
          if (await collection.findOne({ _id: e.documentId }, { session })) throw AppError.conflict("It already exists again.", "ALREADY_RESTORED");
          await collection.insertOne({ ...e.before, ...code }, { session });
        } else {
          const result = await collection.updateOne(
            { _id: e.documentId, businessId, deletedAt: { $ne: null } },
            // deletedAt must be an explicit null: the unique indexes on live rows depend on it.
            { $set: { deletedAt: null, status: e.before.status ?? "ACTIVE", updatedAt: new Date(), updatedBy: userId, ...code } },
            { session }
          );
          if (result.matchedCount === 0) throw AppError.conflict(`${e.label} ${e.code || e.name} is not deleted any more.`, "ALREADY_RESTORED");
        }
      }
      for (const e of entries) {
        for (const link of e.links ?? []) {
          await model(link.modelName).collection.updateMany({ businessId, _id: { $in: link.ids }, deletedAt: null }, { $addToSet: { [link.field]: e.documentId } }, { session });
        }
      }
      for (const e of entries) await assertRestorable(businessId, e, session);
      await DeletedRecord.updateMany({ businessId, _id: { $in: entries.map((e) => e._id) } }, { $set: { restoredAt: new Date(), restoredBy: userId } }, { session });
    });
  } catch (err) {
    if (codeTaken(err)) {
      throw AppError.conflict(`Its code or name is now used by another record. Enter a new code to restore it${picked.code ? ` (it was ${picked.code})` : ""}.`, "CODE_TAKEN");
    }
    throw err;
  }

  await recordAudit({ businessId, userId, action: "UPDATE", module: "recover", documentType: picked.label, documentId: picked.documentId, newValue: { restored: entries.length, kind: picked.kind, code: newCode ?? picked.code } });
  return { restored: entries.length, label: `${picked.label} ${newCode ?? picked.code ?? picked.name}`.trim() };
}

/* ------------------------------------------------------------------ */
/* List                                                                */
/* ------------------------------------------------------------------ */

/** Fields never shown on the Recover screen, whatever record they are on. */
const HIDDEN = /password|token|secret|aadhaar|pan(Number)?$|bankAccount/i;
const shown = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? (String(v) === "[object Object]" ? JSON.stringify(v).slice(0, 120) : String(v).slice(0, 120)) : String(v).slice(0, 120));

export async function listRecoverable(ctx: AuthContext, params: { kind?: string; query?: string; page?: number; pageSize?: number }) {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const filter: Record<string, unknown> = { businessId: ctx.businessId, restoredAt: null, order: 0, kind: params.kind === "UPDATE" ? "UPDATE" : "DELETE" };
  const q = params.query?.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (q) filter.$or = [{ name: new RegExp(q, "i") }, { code: new RegExp(q, "i") }, { label: new RegExp(q, "i") }];
  const [rows, total] = await Promise.all([
    DeletedRecord.find(filter).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).populate("deletedBy", "name").lean<Doc[]>(),
    DeletedRecord.countDocuments(filter),
  ]);
  const extra = await DeletedRecord.aggregate<{ _id: string; n: number }>([{ $match: { businessId: ctx.businessId, batchId: { $in: rows.map((r) => r.batchId) }, order: { $gt: 0 } } }, { $group: { _id: "$batchId", n: { $sum: 1 } } }]);
  const extraBy = new Map(extra.map((x) => [x._id, x.n]));
  return {
    items: rows.map((r) => ({
      id: String(r._id),
      kind: r.kind,
      type: r.label,
      code: r.code,
      name: r.name,
      by: r.deletedBy?.name ?? "",
      at: r.createdAt,
      alsoRestores: (extraBy.get(r.batchId) ?? 0) + (r.links ?? []).reduce((t: number, l: Doc) => t + l.ids.length, 0),
      changes: r.kind === "UPDATE" ? (r.changedFields as string[]).filter((f) => !HIDDEN.test(f)).slice(0, 20).map((f) => ({ field: f, from: shown(r.before?.[f]), to: shown(r.after?.[f]) })) : [],
    })),
    total,
    page,
    pageSize,
  };
}
