import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import { recordAudit } from "@/lib/services/auditService";
import { nextHrNumber } from "@/lib/hr/common";
import { Branch } from "@/models/Branch";
import { User } from "@/models/User";
import { Employee, HrDepartment } from "@/models/hr";
import { EmployeeLocation, Geofence, GeofenceAssignment, GeofenceEvent, GeofencePresence, GeofenceSettings, GEOFENCE_PURPOSES, GEOFENCE_STATUSES, GEOFENCE_TYPES } from "@/models/geofence";
import { normalizePolygon, polygonAreaCentroid, shapeBBox, shapeProblem, type Shape } from "./geo";
import { TIME_RE } from "./schedule";
import { holdForApproval } from "@/lib/approvals/service";
import type { HeldResult } from "@/lib/approvals/catalog";
import {
  employeeScope,
  findGeofence,
  geofenceDto,
  geofenceScope,
  isOid,
  loadSettings,
  oid,
  settingsSchema,
  WORKING_EMPLOYEE,
  type AnyDoc,
  type TrackingSettings,
} from "./common";

/* ------------------------------------------------------------------ */
/* Input                                                               */
/* ------------------------------------------------------------------ */

const latLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const idOrNull = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || Types.ObjectId.isValid(v), "Choose a valid record");

export const geofenceInputSchema = z
  .object({
    name: z.string().trim().min(2, "Give the geofence a name").max(120),
    description: z.string().trim().max(500).default(""),
    type: z.enum(GEOFENCE_TYPES),
    purpose: z.enum(GEOFENCE_PURPOSES).default("WORKPLACE"),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    radius: z.number().optional(),
    polygon: z.array(latLng).max(200).default([]),
    address: z.string().trim().max(300).default(""),
    branchId: idOrNull,
    status: z.enum(GEOFENCE_STATUSES).default("ACTIVE"),
    entryEnabled: z.boolean().default(true),
    exitEnabled: z.boolean().default(true),
    schedule: z
      .object({
        days: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one working day").max(7),
        start: z.string().regex(TIME_RE, "Use HH:MM"),
        end: z.string().regex(TIME_RE, "Use HH:MM"),
      })
      .nullable()
      .default(null),
    notify: z
      .object({
        onEntry: z.boolean().default(false),
        onExit: z.boolean().default(true),
        employee: z.boolean().default(true),
        manager: z.boolean().default(false),
        userIds: z.array(z.string().refine((v) => Types.ObjectId.isValid(v))).max(50).default([]),
        outsideAfterMinutes: z.number().int().min(0).max(24 * 60).default(0),
      })
      .default({ onEntry: false, onExit: true, employee: true, manager: false, userIds: [], outsideAfterMinutes: 0 }),
    /** On create only: people to assign straight away. */
    employeeIds: z.array(z.string().refine((v) => Types.ObjectId.isValid(v))).max(5000).optional(),
  })
  .superRefine((v, c) => {
    if (!v.entryEnabled && !v.exitEnabled) c.addIssue({ code: "custom", path: ["entryEnabled"], message: "Detect entries, exits or both." });
  });
export type GeofenceInput = z.infer<typeof geofenceInputSchema>;

/** The stored geometry for an input: validated, with centre (centroid for a polygon) and bounding box. */
function geometry(input: GeofenceInput) {
  let shape: Shape;
  if (input.type === "CIRCLE") {
    shape = { type: "CIRCLE", latitude: input.latitude ?? NaN, longitude: input.longitude ?? NaN, radius: Math.round(input.radius ?? 0) };
  } else {
    shape = { type: "POLYGON", polygon: normalizePolygon(input.polygon) };
  }
  const problem = shapeProblem(shape);
  if (problem) throw AppError.badRequest(problem, "INVALID_GEOFENCE_SHAPE");
  if (shape.type === "CIRCLE") {
    return { latitude: shape.latitude, longitude: shape.longitude, radius: shape.radius, polygon: [], bbox: shapeBBox(shape) };
  }
  const { centroid } = polygonAreaCentroid(shape.polygon);
  return { latitude: Number(centroid.lat.toFixed(7)), longitude: Number(centroid.lng.toFixed(7)), radius: 0, polygon: shape.polygon, bbox: shapeBBox(shape) };
}

async function assertBranch(ctx: AuthContext, branchId: string | null) {
  if (!branchId) return;
  const b = await Branch.exists({ _id: oid(branchId), businessId: ctx.businessId });
  if (!b) throw AppError.badRequest("Choose a valid branch");
  if (!ctx.permissions.includes("*") && ctx.branchIds.length > 0 && !ctx.branchIds.some((x) => String(x) === branchId)) {
    throw AppError.forbidden("You can only use your own branches.");
  }
}

async function assertNotifyUsers(ctx: AuthContext, ids: string[]) {
  if (!ids.length) return;
  const n = await User.countDocuments({ businessId: ctx.businessId, _id: { $in: ids.map(oid) } });
  if (n !== new Set(ids).size) throw AppError.badRequest("One of the people to notify is not a user of this workspace.");
}

/** Working employees among `ids` that the user may assign, refusing anyone else. */
async function assignableEmployees(ctx: AuthContext, ids: string[]): Promise<Types.ObjectId[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const scope = await employeeScope(ctx);
  const filter: Record<string, unknown> = { businessId: ctx.businessId, _id: { $in: unique.map(oid) }, ...WORKING_EMPLOYEE };
  const found = await Employee.find(filter, { _id: 1 }).lean<AnyDoc[]>();
  const allowed = scope ? found.filter((e) => scope.some((s) => String(s) === String(e._id))) : found;
  if (allowed.length !== unique.length) throw AppError.badRequest(`${unique.length - allowed.length} of the chosen employees can't be assigned (left, deleted or outside your branches).`, "EMPLOYEE_NOT_ASSIGNABLE");
  return allowed.map((e) => e._id as Types.ObjectId);
}

function stored(input: GeofenceInput) {
  return {
    name: input.name,
    description: input.description,
    type: input.type,
    purpose: input.purpose,
    address: input.address,
    branchId: input.branchId ? oid(input.branchId) : null,
    status: input.status,
    entryEnabled: input.entryEnabled,
    exitEnabled: input.exitEnabled,
    schedule: input.schedule,
    notify: { ...input.notify, userIds: [...new Set(input.notify.userIds)].map(oid) },
    ...geometry(input),
  };
}

/* ------------------------------------------------------------------ */
/* Geofences                                                           */
/* ------------------------------------------------------------------ */

export const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(25),
  query: z.string().trim().max(100).optional(),
  status: z.enum(GEOFENCE_STATUSES).optional(),
  type: z.enum(GEOFENCE_TYPES).optional(),
  purpose: z.enum(GEOFENCE_PURPOSES).optional(),
  branchId: z.string().optional(),
  sortBy: z.enum(["name", "code", "createdAt", "type", "status", "radius"]).default("createdAt"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function listGeofences(ctx: AuthContext, params: z.infer<typeof listSchema>) {
  const filter: Record<string, unknown> = geofenceScope(ctx);
  if (params.status) filter.status = params.status;
  if (params.type) filter.type = params.type;
  if (params.purpose) filter.purpose = params.purpose;
  if (params.branchId && isOid(params.branchId)) filter.branchId = oid(params.branchId);
  if (params.query) {
    const re = new RegExp(escapeRe(params.query), "i");
    filter.$or = [{ name: re }, { code: re }, { address: re }, { description: re }];
  }
  const [rows, total] = await Promise.all([
    Geofence.find(filter)
      .sort({ [params.sortBy]: params.sortDir === "asc" ? 1 : -1, _id: 1 })
      .skip((params.page - 1) * params.pageSize)
      .limit(params.pageSize)
      .lean<AnyDoc[]>(),
    Geofence.countDocuments(filter),
  ]);
  const ids = rows.map((r) => r._id);
  const [assigned, inside, branches] = await Promise.all([
    GeofenceAssignment.aggregate([{ $match: { businessId: ctx.businessId, geofenceId: { $in: ids } } }, { $group: { _id: "$geofenceId", n: { $sum: 1 } } }]),
    GeofencePresence.aggregate([{ $match: { businessId: ctx.businessId, geofenceId: { $in: ids }, state: "INSIDE" } }, { $group: { _id: "$geofenceId", n: { $sum: 1 } } }]),
    Branch.find({ businessId: ctx.businessId, _id: { $in: rows.map((r) => r.branchId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>(),
  ]);
  const a = new Map(assigned.map((x) => [String(x._id), x.n as number]));
  const i = new Map(inside.map((x) => [String(x._id), x.n as number]));
  const b = new Map(branches.map((x) => [String(x._id), x.name as string]));
  return {
    total,
    items: rows.map((r) => ({ ...geofenceDto(r), branchName: r.branchId ? b.get(String(r.branchId)) ?? "" : "", assignedCount: a.get(String(r._id)) ?? 0, insideCount: i.get(String(r._id)) ?? 0 })),
  };
}

export async function getGeofence(ctx: AuthContext, id: string) {
  const g = await findGeofence(ctx, id);
  const [branch, assignedCount, insideCount, notifyUsers, creator] = await Promise.all([
    g.branchId ? Branch.findOne({ _id: g.branchId, businessId: ctx.businessId }, { name: 1 }).lean<AnyDoc>() : null,
    GeofenceAssignment.countDocuments({ businessId: ctx.businessId, geofenceId: g._id }),
    GeofencePresence.countDocuments({ businessId: ctx.businessId, geofenceId: g._id, state: "INSIDE" }),
    User.find({ businessId: ctx.businessId, _id: { $in: g.notify?.userIds ?? [] } }, { name: 1 }).lean<AnyDoc[]>(),
    g.createdBy ? User.findById(g.createdBy, { name: 1 }).lean<AnyDoc>() : null,
  ]);
  return {
    ...geofenceDto(g),
    branchName: branch?.name ?? "",
    assignedCount,
    insideCount,
    notifyUsers: notifyUsers.map((u) => ({ id: String(u._id), name: u.name })),
    createdByName: creator?.name ?? "",
  };
}

/** `approved`: the approval engine is running a change its scheme approved, so it is not held again. */
export interface GeofenceWriteOptions {
  approved?: boolean;
}

/** Every geofence write and the tracking settings fall under one approval document. */
export type GeofenceChange =
  | { op: "create"; input: GeofenceInput }
  | { op: "update"; id: string; input: GeofenceInput }
  | { op: "status"; id: string; status: "ACTIVE" | "INACTIVE" }
  | { op: "delete"; id: string }
  | { op: "assign"; id: string; employeeIds: string[] }
  | { op: "unassign"; id: string; employeeId: string }
  | { op: "settings"; input: z.infer<typeof settingsSchema> };

const TYPE_LABEL: Record<string, string> = { CIRCLE: "Circle", POLYGON: "Polygon" };

/** Holds a geofence change for approval after its own checks; null = no active scheme, go ahead. */
async function holdGeofenceChange(ctx: AuthContext, change: GeofenceChange, what: { name?: string; summary: string; details?: { label: string; value: string }[] }): Promise<HeldResult | null> {
  const target = change.op === "create" ? `new:${new Types.ObjectId().toHexString()}` : change.op === "settings" ? "settings" : change.id;
  return holdForApproval(ctx, {
    document: "hr-geofence-change",
    targetKey: `geofence:${target}`,
    summary: what.summary,
    details: [...(what.name ? [{ label: "Geofence", value: what.name }] : []), ...(what.details ?? [])],
    payload: change,
  });
}

function shapeDetails(input: GeofenceInput): { label: string; value: string }[] {
  return [
    { label: "Shape", value: input.type === "CIRCLE" ? `${TYPE_LABEL.CIRCLE}, radius ${input.radius ?? "—"} m` : `${TYPE_LABEL.POLYGON}, ${input.polygon.length} corners` },
    { label: "Purpose", value: input.purpose },
    { label: "Status", value: input.status },
    ...(input.address ? [{ label: "Address", value: input.address }] : []),
    ...(input.schedule ? [{ label: "Working hours", value: `${input.schedule.start}–${input.schedule.end}` }] : []),
  ];
}

export async function createGeofence(ctx: AuthContext, input: GeofenceInput, opts: GeofenceWriteOptions = {}) {
  await assertBranch(ctx, input.branchId);
  await assertNotifyUsers(ctx, input.notify.userIds);
  const employees = await assignableEmployees(ctx, input.employeeIds ?? []);
  if (!opts.approved) {
    const held = await holdGeofenceChange(ctx, { op: "create", input }, {
      name: input.name,
      summary: `Add geofence ${input.name}${employees.length ? ` with ${employees.length} employee(s)` : ""}`,
      details: [...shapeDetails(input), { label: "Employees assigned", value: String(employees.length) }],
    });
    if (held) return held;
  }
  const data = stored(input);
  const session = await mongoose.startSession();
  let created: AnyDoc;
  try {
    await session.withTransaction(async () => {
      const code = await nextHrNumber(ctx.businessId, "GEOFENCE", "GF", session);
      [created] = await Geofence.create([{ ...data, code, businessId: ctx.businessId, createdBy: ctx.userId, updatedBy: ctx.userId }], { session });
      if (employees.length) {
        await GeofenceAssignment.insertMany(
          employees.map((e) => ({ businessId: ctx.businessId, geofenceId: created._id, employeeId: e, assignedBy: ctx.userId })),
          { session }
        );
      }
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "CREATE", module: "hr-geofences", documentType: "Geofence", documentId: created._id, newValue: { ...data, code: created.code, employees: employees.length } });
  return getGeofence(ctx, String(created._id));
}

export async function updateGeofence(ctx: AuthContext, id: string, input: GeofenceInput, opts: GeofenceWriteOptions = {}) {
  const before = await findGeofence(ctx, id);
  await assertBranch(ctx, input.branchId);
  await assertNotifyUsers(ctx, input.notify.userIds);
  if (!opts.approved) {
    const held = await holdGeofenceChange(ctx, { op: "update", id, input }, {
      name: `${before.code ?? ""} ${before.name}`.trim(),
      summary: `Change geofence ${before.name}${input.name !== before.name ? ` (renamed ${input.name})` : ""}`,
      details: shapeDetails(input),
    });
    if (held) return held;
  }
  const data = stored(input);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await Geofence.updateOne({ _id: before._id, businessId: ctx.businessId }, { $set: { ...data, updatedBy: ctx.userId } }, { session });
      // Switched off: nobody is "inside" it any more; tracking starts afresh when it's switched back on.
      if (before.status === "ACTIVE" && data.status === "INACTIVE") await GeofencePresence.deleteMany({ businessId: ctx.businessId, geofenceId: before._id }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr-geofences", documentType: "Geofence", documentId: before._id, oldValue: geofenceDto(before), newValue: data });
  return getGeofence(ctx, id);
}

export async function setGeofenceStatus(ctx: AuthContext, id: string, status: "ACTIVE" | "INACTIVE", opts: GeofenceWriteOptions = {}) {
  const before = await findGeofence(ctx, id);
  if (before.status === status) return getGeofence(ctx, id);
  if (!opts.approved) {
    const held = await holdGeofenceChange(ctx, { op: "status", id, status }, {
      name: `${before.code ?? ""} ${before.name}`.trim(),
      summary: `${status === "ACTIVE" ? "Switch on" : "Switch off"} geofence ${before.name}`,
      details: [{ label: "Status", value: `${before.status} → ${status}` }],
    });
    if (held) return held;
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await Geofence.updateOne({ _id: before._id, businessId: ctx.businessId }, { $set: { status, updatedBy: ctx.userId } }, { session });
      if (status === "INACTIVE") await GeofencePresence.deleteMany({ businessId: ctx.businessId, geofenceId: before._id }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr-geofences", documentType: "Geofence", documentId: before._id, oldValue: { status: before.status }, newValue: { status } });
  return getGeofence(ctx, id);
}

/** Soft delete: the geofence and its assignments go, its entry / exit history stays for the reports. */
export async function deleteGeofence(ctx: AuthContext, id: string, opts: GeofenceWriteOptions = {}) {
  const before = await findGeofence(ctx, id);
  if (!opts.approved) {
    const held = await holdGeofenceChange(ctx, { op: "delete", id }, { name: `${before.code ?? ""} ${before.name}`.trim(), summary: `Delete geofence ${before.name}` });
    if (held) return held;
  }
  const session = await mongoose.startSession();
  let removed = 0;
  try {
    await session.withTransaction(async () => {
      await Geofence.updateOne({ _id: before._id, businessId: ctx.businessId }, { $set: { deletedAt: new Date(), status: "INACTIVE", updatedBy: ctx.userId } }, { session });
      removed = (await GeofenceAssignment.deleteMany({ businessId: ctx.businessId, geofenceId: before._id }, { session })).deletedCount ?? 0;
      await GeofencePresence.deleteMany({ businessId: ctx.businessId, geofenceId: before._id }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "DELETE", module: "hr-geofences", documentType: "Geofence", documentId: before._id, oldValue: { ...geofenceDto(before), assignments: removed } });
  return { id, deleted: true };
}

/* ------------------------------------------------------------------ */
/* Assignments                                                         */
/* ------------------------------------------------------------------ */

export async function listAssignments(ctx: AuthContext, id: string) {
  const g = await findGeofence(ctx, id);
  const scope = await employeeScope(ctx);
  const rows = await GeofenceAssignment.find({ businessId: ctx.businessId, geofenceId: g._id, ...(scope ? { employeeId: { $in: scope } } : {}) }).lean<AnyDoc[]>();
  const empIds = rows.map((r) => r.employeeId);
  const [emps, presence, locations, assigners] = await Promise.all([
    Employee.find({ businessId: ctx.businessId, _id: { $in: empIds } }, { name: 1, employeeCode: 1, departmentId: 1, employmentStatus: 1, deletedAt: 1, userId: 1 }).lean<AnyDoc[]>(),
    GeofencePresence.find({ businessId: ctx.businessId, geofenceId: g._id, employeeId: { $in: empIds } }).lean<AnyDoc[]>(),
    EmployeeLocation.find({ businessId: ctx.businessId, employeeId: { $in: empIds } }, { lastSyncAt: 1, recordedAt: 1, device: 1 }).lean<AnyDoc[]>(),
    User.find({ businessId: ctx.businessId, _id: { $in: rows.map((r) => r.assignedBy).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>(),
  ]);
  const depts = await HrDepartment.find({ businessId: ctx.businessId, _id: { $in: emps.map((e) => e.departmentId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>();
  const em = new Map(emps.map((e) => [String(e._id), e]));
  const pm = new Map(presence.map((p) => [String(p.employeeId), p]));
  const lm = new Map(locations.map((l) => [String(l.employeeId), l]));
  const dm = new Map(depts.map((d) => [String(d._id), d.name as string]));
  const um = new Map(assigners.map((u) => [String(u._id), u.name as string]));
  return rows
    .map((r) => {
      const e = em.get(String(r.employeeId));
      const p = pm.get(String(r.employeeId));
      const l = lm.get(String(r.employeeId));
      return {
        employeeId: String(r.employeeId),
        employeeCode: e?.employeeCode ?? "",
        name: e?.name ?? "(removed)",
        department: e?.departmentId ? dm.get(String(e.departmentId)) ?? "" : "",
        hasLogin: Boolean(e?.userId),
        state: (p?.state ?? "UNKNOWN") as string,
        since: p?.since ?? null,
        distance: p?.lastDistance ?? null,
        lastSyncAt: l?.lastSyncAt ?? null,
        permission: l?.device?.permission ?? "",
        assignedAt: r.assignedAt,
        assignedBy: r.assignedBy ? um.get(String(r.assignedBy)) ?? "" : "",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const assignSchema = z.object({ employeeIds: z.array(z.string().refine((v) => Types.ObjectId.isValid(v), "Choose valid employees")).min(1, "Choose at least one employee").max(5000) });

export async function assignEmployees(ctx: AuthContext, id: string, employeeIds: string[], opts: GeofenceWriteOptions = {}) {
  const g = await findGeofence(ctx, id);
  const employees = await assignableEmployees(ctx, employeeIds);
  const existing = new Set((await GeofenceAssignment.find({ businessId: ctx.businessId, geofenceId: g._id, employeeId: { $in: employees } }, { employeeId: 1 }).lean<AnyDoc[]>()).map((x) => String(x.employeeId)));
  const fresh = employees.filter((e) => !existing.has(String(e)));
  if (fresh.length && !opts.approved) {
    const names = await Employee.find({ businessId: ctx.businessId, _id: { $in: fresh } }, { name: 1, employeeCode: 1 }).lean<AnyDoc[]>();
    const who = names.map((e) => `${e.employeeCode} ${e.name}`);
    const held = await holdGeofenceChange(ctx, { op: "assign", id, employeeIds }, {
      name: `${g.code ?? ""} ${g.name}`.trim(),
      summary: `Assign ${fresh.length} employee(s) to geofence ${g.name}`,
      details: [{ label: "Employees", value: who.length > 12 ? `${who.slice(0, 12).join(", ")} and ${who.length - 12} more` : who.join(", ") }],
    });
    if (held) return held;
  }
  if (fresh.length) {
    await GeofenceAssignment.bulkWrite(
      fresh.map((e) => ({
        updateOne: {
          filter: { businessId: ctx.businessId, geofenceId: g._id, employeeId: e },
          update: { $setOnInsert: { businessId: ctx.businessId, geofenceId: g._id, employeeId: e, assignedBy: ctx.userId, assignedAt: new Date() } },
          upsert: true,
        },
      })),
      { ordered: false }
    );
    await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr-geofences", documentType: "GeofenceAssignment", documentId: g._id, newValue: { assigned: fresh.map(String) } });
  }
  return { added: fresh.length, alreadyAssigned: employees.length - fresh.length };
}

export async function unassignEmployee(ctx: AuthContext, id: string, employeeId: string, opts: GeofenceWriteOptions = {}) {
  const g = await findGeofence(ctx, id);
  if (!isOid(employeeId)) throw AppError.notFound("Assignment not found");
  const scope = await employeeScope(ctx);
  if (scope && !scope.some((s) => String(s) === employeeId)) throw AppError.forbidden("This employee is outside your branches.");
  if (!opts.approved) {
    if (!(await GeofenceAssignment.exists({ businessId: ctx.businessId, geofenceId: g._id, employeeId: oid(employeeId) }))) throw AppError.notFound("This employee is not assigned to the geofence.");
    const emp = await Employee.findOne({ businessId: ctx.businessId, _id: oid(employeeId) }, { name: 1, employeeCode: 1 }).lean<AnyDoc>();
    const held = await holdGeofenceChange(ctx, { op: "unassign", id, employeeId }, {
      name: `${g.code ?? ""} ${g.name}`.trim(),
      summary: `Remove ${emp?.name ?? "an employee"} from geofence ${g.name}`,
      details: [{ label: "Employee", value: emp ? `${emp.employeeCode} ${emp.name}` : employeeId }],
    });
    if (held) return held;
  }
  const session = await mongoose.startSession();
  let removed = 0;
  try {
    await session.withTransaction(async () => {
      removed = (await GeofenceAssignment.deleteOne({ businessId: ctx.businessId, geofenceId: g._id, employeeId: oid(employeeId) }, { session })).deletedCount ?? 0;
      await GeofencePresence.deleteOne({ businessId: ctx.businessId, geofenceId: g._id, employeeId: oid(employeeId) }, { session });
    });
  } finally {
    await session.endSession();
  }
  if (!removed) throw AppError.notFound("This employee is not assigned to the geofence.");
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "DELETE", module: "hr-geofences", documentType: "GeofenceAssignment", documentId: g._id, oldValue: { employeeId } });
  return { removed: true };
}

/* ------------------------------------------------------------------ */
/* Pickers, settings, geocoding                                        */
/* ------------------------------------------------------------------ */

/** What the geofence form picks from: branches, working employees (with department and branch) and users to notify. */
export async function geofenceOptions(ctx: AuthContext) {
  const scope = await employeeScope(ctx);
  const empFilter: Record<string, unknown> = { businessId: ctx.businessId, ...WORKING_EMPLOYEE, ...(scope ? { _id: { $in: scope } } : {}) };
  const [branches, emps, users] = await Promise.all([
    Branch.find({ businessId: ctx.businessId, status: "ACTIVE", ...(ctx.permissions.includes("*") || !ctx.branchIds.length ? {} : { _id: { $in: ctx.branchIds } }) }, { name: 1 }).sort({ name: 1 }).lean<AnyDoc[]>(),
    Employee.find(empFilter, { name: 1, employeeCode: 1, departmentId: 1, branchId: 1, userId: 1 }).sort({ employeeCode: 1 }).limit(5000).lean<AnyDoc[]>(),
    User.find({ businessId: ctx.businessId, status: "ACTIVE" }, { name: 1, email: 1 }).sort({ name: 1 }).limit(1000).lean<AnyDoc[]>(),
  ]);
  const depts = await HrDepartment.find({ businessId: ctx.businessId, _id: { $in: emps.map((e) => e.departmentId).filter(Boolean) } }, { name: 1 }).lean<AnyDoc[]>();
  const dm = new Map(depts.map((d) => [String(d._id), d.name as string]));
  return {
    branches: branches.map((b) => ({ id: String(b._id), name: b.name })),
    employees: emps.map((e) => ({
      id: String(e._id),
      code: e.employeeCode,
      name: e.name,
      department: e.departmentId ? dm.get(String(e.departmentId)) ?? "" : "",
      branchId: e.branchId ? String(e.branchId) : null,
      hasLogin: Boolean(e.userId),
    })),
    users: users.map((u) => ({ id: String(u._id), name: u.name, email: u.email })),
  };
}

export async function getSettings(ctx: AuthContext): Promise<TrackingSettings> {
  return loadSettings(ctx.businessId);
}

export async function saveSettings(ctx: AuthContext, input: z.infer<typeof settingsSchema>, opts: GeofenceWriteOptions = {}) {
  const before = await loadSettings(ctx.businessId);
  if (!opts.approved) {
    const b = before as unknown as Record<string, unknown>;
    const changed = Object.entries(input).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(b[k]));
    if (!changed.length) return before;
    const held = await holdGeofenceChange(ctx, { op: "settings", input }, {
      summary: "Change geofence tracking settings",
      details: changed.slice(0, 16).map(([k, v]) => ({ label: k, value: `${JSON.stringify(b[k]) ?? "—"} → ${JSON.stringify(v)}` })),
    });
    if (held) return held;
  }
  await GeofenceSettings.updateOne({ businessId: ctx.businessId }, { $set: { ...input, updatedBy: ctx.userId } }, { upsert: true });
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr-geofence-settings", documentType: "GeofenceSettings", oldValue: before, newValue: input });
  return loadSettings(ctx.businessId);
}

/** Last time any event was recorded, for "is anything happening" checks. */
export async function lastEventAt(businessId: Types.ObjectId): Promise<Date | null> {
  const e = await GeofenceEvent.findOne({ businessId }, { occurredAt: 1 }).sort({ occurredAt: -1 }).lean<AnyDoc>();
  return e?.occurredAt ?? null;
}

/*
 * Place search for the geofence form, through the server so the provider's
 * usage policy is kept in one place: answers cached, search on submit only
 * (no autocomplete). With GOOGLE_MAPS_API_KEY (a server key with the
 * Geocoding API enabled) Google answers first, matching the Google map; when
 * it finds nothing, or without the key, GEOCODER_URL answers, a
 * Nominatim-compatible endpoint (default: the public OpenStreetMap one, fine
 * for occasional admin searches: one request a second at most, an
 * identifying User-Agent).
 */
const geoCache = new Map<string, { at: number; value: unknown }>();
let lastGeocodeAt = 0;

/** One request a second at most to the public geocoder, also when many ask at once. */
async function geocoderSlot() {
  const at = Math.max(Date.now(), lastGeocodeAt + 1100);
  lastGeocodeAt = at;
  await new Promise((r) => setTimeout(r, at - Date.now()));
}

/** The address at a point, "" when it can't be found (the caller shows the coordinates). */
export async function reverseGeocode(lat: number, lng: number): Promise<string> {
  const getJson = async (url: URL) => {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": process.env.GEOCODER_USER_AGENT || "Staffloom-Geofencing/1.0", Accept: "application/json", "Accept-Language": "en" },
        signal: AbortSignal.timeout(8000),
      });
      return res.ok ? ((await res.json()) as AnyDoc) : null;
    } catch {
      return null;
    }
  };
  const googleKey = process.env.GOOGLE_MAPS_API_KEY;
  if (googleKey) {
    const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
    url.searchParams.set("latlng", `${lat},${lng}`);
    url.searchParams.set("key", googleKey);
    url.searchParams.set("language", "en");
    const found = (await getJson(url))?.results?.[0]?.formatted_address;
    if (found) return String(found);
  }
  await geocoderSlot();
  const url = new URL((process.env.GEOCODER_URL || "https://nominatim.openstreetmap.org/search").replace(/search\/?$/, "reverse"));
  url.searchParams.set("lat", String(lat));
  url.searchParams.set("lon", String(lng));
  url.searchParams.set("format", "jsonv2");
  if (process.env.GEOCODER_EMAIL) url.searchParams.set("email", process.env.GEOCODER_EMAIL);
  return String((await getJson(url))?.display_name ?? "");
}

async function googleGeocode(q: string, apiKey: string) {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", q);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("language", "en");
  url.searchParams.set("region", (process.env.GOOGLE_MAPS_REGION || "in").toLowerCase());
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new AppError("Place search is not reachable right now. Click the map or type the coordinates instead.", 503, "GEOCODER_UNAVAILABLE");
  }
  const body = (res.ok ? await res.json().catch(() => null) : null) as { status?: string; error_message?: string; results?: AnyDoc[] } | null;
  if (body?.status === "ZERO_RESULTS") return [];
  if (body?.status !== "OK") {
    console.warn("Google geocoding failed:", res.status, body?.status, body?.error_message);
    throw new AppError("Place search is not available right now. Click the map or type the coordinates instead.", 503, "GEOCODER_UNAVAILABLE");
  }
  return (body.results ?? [])
    .slice(0, 6)
    .map((r) => ({ label: String(r.formatted_address ?? ""), lat: Number(r.geometry?.location?.lat), lng: Number(r.geometry?.location?.lng), kind: String(r.types?.[0] ?? "") }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}

export async function geocode(query: string) {
  const q = query.trim().replace(/\s+/g, " ");
  if (q.length < 3) throw AppError.badRequest("Type at least 3 characters to search.");
  const key = q.toLowerCase();
  const hit = geoCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.value;
  // Google first; when it finds nothing or is unavailable, OpenStreetMap below.
  const googleKey = process.env.GOOGLE_MAPS_API_KEY;
  if (googleKey) {
    const value = await googleGeocode(q, googleKey).catch(() => []);
    if (value.length) {
      if (geoCache.size > 500) geoCache.clear();
      geoCache.set(key, { at: Date.now(), value });
      return value;
    }
  }
  await geocoderSlot();
  const base = process.env.GEOCODER_URL || "https://nominatim.openstreetmap.org/search";
  const url = new URL(base);
  url.searchParams.set("q", q);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "6");
  url.searchParams.set("addressdetails", "0");
  if (process.env.GEOCODER_EMAIL) url.searchParams.set("email", process.env.GEOCODER_EMAIL);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": process.env.GEOCODER_USER_AGENT || "Staffloom-Geofencing/1.0", Accept: "application/json", "Accept-Language": "en" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new AppError("Place search is not reachable right now. Click the map or type the coordinates instead.", 503, "GEOCODER_UNAVAILABLE");
  }
  if (!res.ok) throw new AppError("Place search is not available right now. Click the map or type the coordinates instead.", 503, "GEOCODER_UNAVAILABLE");
  const rows = (await res.json()) as AnyDoc[];
  const value = (Array.isArray(rows) ? rows : []).map((r) => ({ label: String(r.display_name ?? ""), lat: Number(r.lat), lng: Number(r.lon), kind: String(r.type ?? r.category ?? "") })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  if (geoCache.size > 500) geoCache.clear();
  geoCache.set(key, { at: Date.now(), value });
  return value;
}
