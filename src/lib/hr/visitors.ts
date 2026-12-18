import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { detectFileType } from "@/lib/storage/service";
import { hasPermission, type AuthContext } from "@/lib/auth/context";
import { addColumnFilters } from "@/lib/table/serverFilters";
import { signatureBytes } from "@/lib/auth/signature";
import { dayRange, zonedDayStart } from "@/lib/geofence/common";
import { Employee, WORKING_STATUSES } from "@/models/hr";
import { User } from "@/models/User";
import { Notification } from "@/models/approval";
import { VisitorFile, VisitorPass, VISITOR_ID_PROOFS, VISITOR_PURPOSES, VISITOR_STATUSES, type VisitorFileKind } from "@/models/visitor";
import { businessTimeZone, employeeLabels, escapeRegex, nextHrNumber, objectId, pageQuery, selfEmployee, type AnyDoc } from "./common";

/*
 * Visitor passes. The security desk (hr-visitors.create) records a visitor
 * with their photo and ID proof; the pass waits (PENDING) for the employee
 * they came to meet, who approves or rejects it from My Visitors
 * (hr-self-visitors.view, only passes where they are the host). Someone with
 * hr-visitors.approve may decide for the host (decidedAs DESK), e.g. after
 * confirming on the phone, or when the host has no login. The desk checks an
 * approved visitor out when they leave.
 *
 * Decisions, check-out and cancelling are conditional updates on the current
 * status, so two people acting at once can't both succeed.
 */

export const MAX_VISITOR_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_VISITOR_ID_PROOF_BYTES = 5 * 1024 * 1024;
const PASS_SERIES = "HR_VISITOR_PASS";
const PASS_PREFIX = "VP";
const MINUTE = 60 * 1000;

const isoDateTime = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(new Date(v).getTime()), "Enter a valid date and time");

export const createVisitorSchema = z
  .object({
    firstName: z.string().trim().min(1, "Enter the visitor's first name").max(80),
    lastName: z.string().trim().max(80).optional().default(""),
    mobile: z
      .string()
      .trim()
      .max(20)
      .refine((v) => v === "" || /^\+?[0-9\s-]{7,20}$/.test(v), "Enter a valid mobile number")
      .optional()
      .default(""),
    email: z.union([z.literal(""), z.string().trim().email("Enter a valid email")]).optional().default(""),
    companyName: z.string().trim().max(150).optional().default(""),
    address: z.string().trim().max(300).optional().default(""),
    city: z.string().trim().max(80).optional().default(""),
    state: z.string().trim().max(80).optional().default(""),
    pincode: z
      .string()
      .trim()
      .max(12)
      .refine((v) => v === "" || /^[A-Za-z0-9\s-]{3,12}$/.test(v), "Enter a valid PIN / postal code")
      .optional()
      .default(""),
    country: z.string().trim().max(80).optional().default(""),
    idProofType: z.enum(VISITOR_ID_PROOFS, { message: "Choose the ID proof shown" }),
    idProofNumber: z.string().trim().min(1, "Enter the ID proof number").max(40),
    hostEmployeeId: objectId,
    purpose: z.enum(VISITOR_PURPOSES).default("MEETING"),
    purposeNote: z.string().trim().max(300).optional().default(""),
    personCount: z.coerce.number().int("Whole number of persons").min(1, "At least 1 person").max(100, "At most 100 persons").default(1),
    companions: z.string().trim().max(300).optional().default(""),
    vehicleNumber: z.string().trim().max(20).optional().default(""),
    belongings: z.string().trim().max(300).optional().default(""),
    badgeNumber: z.string().trim().max(20).optional().default(""),
    remarks: z.string().trim().max(500).optional().default(""),
    /** Defaults to now. */
    checkInAt: isoDateTime.optional(),
    expectedOutAt: z.union([z.literal(""), isoDateTime]).optional().default(""),
  })
  .superRefine((v, ctx) => {
    const now = Date.now();
    const inAt = v.checkInAt ? new Date(v.checkInAt).getTime() : now;
    if (inAt > now + 10 * MINUTE) ctx.addIssue({ code: "custom", path: ["checkInAt"], message: "Check-in time can't be in the future" });
    if (inAt < now - 7 * 24 * 60 * MINUTE) ctx.addIssue({ code: "custom", path: ["checkInAt"], message: "Check-in time is more than 7 days ago" });
    if (v.expectedOutAt && new Date(v.expectedOutAt).getTime() <= inAt) ctx.addIssue({ code: "custom", path: ["expectedOutAt"], message: "Expected out time is before check-in" });
  });
export type CreateVisitorInput = z.infer<typeof createVisitorSchema>;

export const visitorListSchema = z.object({
  status: z.enum([...VISITOR_STATUSES, "INSIDE", ""]).optional().default(""),
  query: z.string().trim().max(100).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  ...pageQuery,
});

export const decisionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).optional().default(""),
});

export const checkOutSchema = z.object({
  checkOutAt: isoDateTime.optional(),
  note: z.string().trim().max(500).optional().default(""),
});

export const cancelSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) });

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function userName(ctx: AuthContext): Promise<string> {
  const u = await User.findOne({ _id: ctx.userId, businessId: ctx.businessId }, { name: 1 }).lean<AnyDoc>();
  return (u?.name as string) ?? "";
}

/** In-app notices (the bell). A notice that can't be written never fails the visit. */
async function notify(businessId: Types.ObjectId, userIds: unknown[], title: string, body: string, href: string) {
  const ids = [...new Set(userIds.filter(Boolean).map(String))].filter((u) => Types.ObjectId.isValid(u));
  if (!ids.length) return;
  try {
    await Notification.insertMany(
      ids.map((u) => ({ businessId, userId: new Types.ObjectId(u), kind: "VISITOR", title, body, href })),
      { ordered: false }
    );
  } catch (err) {
    console.error("[VISITOR_NOTIFY_FAILED]", err);
  }
}

const fullName = (p: AnyDoc) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();

async function readImage(file: unknown, label: string, maxBytes: number, allowPdf: boolean) {
  if (!(file instanceof File) || file.size === 0) return null;
  if (file.size > maxBytes) throw AppError.badRequest(`The ${label} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`, "FILE_TOO_LARGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = detectFileType(bytes);
  const ok = type && (type.mime.startsWith("image/") || (allowPdf && type.mime === "application/pdf"));
  if (!ok) throw AppError.badRequest(allowPdf ? `The ${label} must be a JPG, PNG or PDF` : `The ${label} must be a JPG or PNG`, "UNSUPPORTED_FILE");
  return { bytes, mime: type!.mime };
}

/** Reads the multipart body the desk sends: `data` (JSON of the pass) plus optional `photo` and `idProof` files. */
export async function readVisitorForm(form: FormData) {
  let data: unknown;
  try {
    data = JSON.parse(String(form.get("data") ?? "{}"));
  } catch {
    throw AppError.badRequest("The visitor details could not be read", "BAD_FORM");
  }
  const input = createVisitorSchema.parse(data);
  const photo = await readImage(form.get("photo"), "photo", MAX_VISITOR_PHOTO_BYTES, false);
  const idProof = await readImage(form.get("idProof"), "ID proof", MAX_VISITOR_ID_PROOF_BYTES, true);
  return { input, photo, idProof };
}

/** The pass, refused when it is not this workspace's or (for a host) not theirs. */
async function loadPass(ctx: AuthContext, id: string, hostEmployeeId?: Types.ObjectId): Promise<AnyDoc> {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Visitor pass not found");
  const pass = await VisitorPass.findOne({ _id: id, businessId: ctx.businessId, ...(hostEmployeeId ? { hostEmployeeId } : {}) }).lean<AnyDoc>();
  if (!pass) throw AppError.notFound("Visitor pass not found");
  return pass;
}

function fileUrl(id: string, kind: "photo" | "id-proof" | "signature/security" | "signature/host", at: Date | null | undefined) {
  return at ? `/api/hr/visitors/${id}/${kind}?v=${new Date(at).getTime()}` : null;
}

/** "XXXX XXXX 9012": enough for a host to match the card, not to copy it. */
export function maskIdNumber(v: string): string {
  const s = String(v ?? "").trim();
  if (s.length <= 4) return s;
  return s.slice(0, -4).replace(/[A-Za-z0-9]/g, "X") + s.slice(-4);
}

/** A pass for screens. `forHost` masks the ID proof number and leaves out the scan. */
export function describePass(p: AnyDoc, opts: { forHost?: boolean } = {}) {
  const id = String(p._id);
  return {
    id,
    passNumber: p.passNumber as string,
    status: p.status as string,
    firstName: p.firstName as string,
    lastName: (p.lastName as string) ?? "",
    visitorName: fullName(p),
    mobile: (p.mobile as string) ?? "",
    email: (p.email as string) ?? "",
    companyName: (p.companyName as string) ?? "",
    address: (p.address as string) ?? "",
    city: (p.city as string) ?? "",
    state: (p.state as string) ?? "",
    pincode: (p.pincode as string) ?? "",
    country: (p.country as string) ?? "",
    /** Street, city, state, PIN and country on one line. */
    fullAddress: [p.address, p.city, [p.state, p.pincode].filter(Boolean).join(" "), p.country].map((x) => String(x ?? "").trim()).filter(Boolean).join(", "),
    idProofType: p.idProofType as string,
    idProofNumber: opts.forHost ? maskIdNumber(p.idProofNumber) : ((p.idProofNumber as string) ?? ""),
    hostEmployeeId: String(p.hostEmployeeId),
    hostName: (p.hostName as string) ?? "",
    hostCode: (p.hostCode as string) ?? "",
    hostDepartment: (p.hostDepartment as string) ?? "",
    purpose: p.purpose as string,
    purposeNote: (p.purposeNote as string) ?? "",
    personCount: (p.personCount as number) ?? 1,
    companions: (p.companions as string) ?? "",
    vehicleNumber: (p.vehicleNumber as string) ?? "",
    belongings: (p.belongings as string) ?? "",
    badgeNumber: (p.badgeNumber as string) ?? "",
    remarks: (p.remarks as string) ?? "",
    checkInAt: p.checkInAt ? new Date(p.checkInAt).toISOString() : null,
    expectedOutAt: p.expectedOutAt ? new Date(p.expectedOutAt).toISOString() : null,
    checkOutAt: p.checkOutAt ? new Date(p.checkOutAt).toISOString() : null,
    checkOutNote: (p.checkOutNote as string) ?? "",
    photoUrl: fileUrl(id, "photo", p.photoUpdatedAt),
    idProofUrl: opts.forHost ? null : fileUrl(id, "id-proof", p.idProofUpdatedAt),
    securitySignUrl: fileUrl(id, "signature/security", p.securitySignedAt),
    hostSignUrl: fileUrl(id, "signature/host", p.hostSignedAt),
    decidedAt: p.decidedAt ? new Date(p.decidedAt).toISOString() : null,
    decidedByName: (p.decidedByName as string) ?? "",
    decidedAs: (p.decidedAs as string) ?? null,
    decisionNote: (p.decisionNote as string) ?? "",
    cancelReason: (p.cancelReason as string) ?? "",
    createdByName: (p.createdByName as string) ?? "",
    createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    overstayed: p.status === "APPROVED" && p.expectedOutAt ? new Date(p.expectedOutAt).getTime() < Date.now() : false,
  };
}
export type VisitorPassView = ReturnType<typeof describePass>;

/* ------------------------------------------------------------------ */
/* Security desk                                                       */
/* ------------------------------------------------------------------ */

/** Employees a visitor can come to meet: everyone on the rolls, with whether they can approve in the portal. */
export async function hostOptions(ctx: AuthContext) {
  const emps = await Employee.find(
    { businessId: ctx.businessId, deletedAt: null, status: { $ne: "DELETED" }, employmentStatus: { $in: WORKING_STATUSES } },
    { employeeCode: 1, name: 1, userId: 1 }
  )
    .sort({ name: 1 })
    .lean<AnyDoc[]>();
  const labels = await employeeLabels(ctx.businessId, emps.map((e) => e._id));
  return {
    items: emps.map((e) => {
      const l = labels.get(String(e._id));
      return { id: String(e._id), code: (e.employeeCode as string) ?? "", name: e.name as string, department: l?.department ?? "", designation: l?.designation ?? "", hasLogin: Boolean(e.userId) };
    }),
  };
}

/** The visitor's details from their last pass, found by mobile number, so a returning visitor is quick to enter. */
export async function lookupVisitor(ctx: AuthContext, mobile: string) {
  const m = mobile.trim();
  if (m.length < 7) return { found: false as const };
  const last = await VisitorPass.findOne({ businessId: ctx.businessId, mobile: m }).sort({ checkInAt: -1 }).lean<AnyDoc>();
  if (!last) return { found: false as const };
  const visits = await VisitorPass.countDocuments({ businessId: ctx.businessId, mobile: m, status: { $in: ["APPROVED", "CHECKED_OUT"] } });
  return {
    found: true as const,
    visits,
    lastVisitAt: new Date(last.checkInAt).toISOString(),
    lastStatus: last.status as string,
    visitor: {
      firstName: last.firstName as string,
      lastName: (last.lastName as string) ?? "",
      email: (last.email as string) ?? "",
      companyName: (last.companyName as string) ?? "",
      address: (last.address as string) ?? "",
      city: (last.city as string) ?? "",
      state: (last.state as string) ?? "",
      pincode: (last.pincode as string) ?? "",
      country: (last.country as string) ?? "",
      idProofType: last.idProofType as string,
      idProofNumber: (last.idProofNumber as string) ?? "",
    },
  };
}

type Upload = { bytes: Buffer; mime: string } | null;

/** Records a visitor at the gate; the pass waits for the host. */
export async function createVisitorPass(ctx: AuthContext, input: CreateVisitorInput, files: { photo: Upload; idProof: Upload }) {
  const host = await Employee.findOne({ _id: input.hostEmployeeId, businessId: ctx.businessId, deletedAt: null }, { employeeCode: 1, name: 1, userId: 1, employmentStatus: 1 }).lean<AnyDoc>();
  if (!host) throw AppError.badRequest("Choose the employee the visitor wants to meet", "HOST_NOT_FOUND");
  if (!(WORKING_STATUSES as readonly string[]).includes(host.employmentStatus)) throw AppError.badRequest(`${host.name} is no longer with the company`, "HOST_NOT_WORKING");
  const label = (await employeeLabels(ctx.businessId, [host._id])).get(String(host._id));
  const createdByName = await userName(ctx);
  const now = new Date();

  const session = await mongoose.startSession();
  let pass: AnyDoc = null;
  try {
    await session.withTransaction(async () => {
      // The desk signs the pass with whatever signature they have now.
      const sign = await signatureBytes(ctx.businessId, ctx.userId, session);
      const passNumber = await nextHrNumber(ctx.businessId, PASS_SERIES, PASS_PREFIX, session);
      const [row] = await VisitorPass.create(
        [
          {
            businessId: ctx.businessId,
            passNumber,
            status: "PENDING",
            firstName: input.firstName,
            lastName: input.lastName,
            mobile: input.mobile,
            email: input.email,
            companyName: input.companyName,
            address: input.address,
            city: input.city,
            state: input.state,
            pincode: input.pincode,
            country: input.country,
            idProofType: input.idProofType,
            idProofNumber: input.idProofNumber,
            hostEmployeeId: host._id,
            hostName: host.name,
            hostCode: host.employeeCode ?? "",
            hostDepartment: label?.department ?? "",
            purpose: input.purpose,
            purposeNote: input.purposeNote,
            personCount: input.personCount,
            companions: input.companions,
            vehicleNumber: input.vehicleNumber.toUpperCase(),
            belongings: input.belongings,
            badgeNumber: input.badgeNumber,
            remarks: input.remarks,
            checkInAt: input.checkInAt ? new Date(input.checkInAt) : now,
            expectedOutAt: input.expectedOutAt ? new Date(input.expectedOutAt) : null,
            photoUpdatedAt: files.photo ? now : null,
            idProofUpdatedAt: files.idProof ? now : null,
            securitySignedAt: sign ? now : null,
            createdBy: ctx.userId,
            createdByName,
            updatedBy: ctx.userId,
          },
        ],
        { session }
      );
      const uploads: [VisitorFileKind, Upload][] = [
        ["PHOTO", files.photo],
        ["ID_PROOF", files.idProof],
        ["SECURITY_SIGN", sign],
      ];
      for (const [kind, f] of uploads) {
        if (!f) continue;
        await VisitorFile.create([{ businessId: ctx.businessId, passId: row._id, kind, mimeType: f.mime, size: f.bytes.length, data: f.bytes, uploadedBy: ctx.userId }], { session });
      }
      pass = row.toObject();
    });
  } finally {
    await session.endSession();
  }

  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "CREATE",
    module: "hr.visitors",
    documentType: "VisitorPass",
    documentId: pass._id,
    newValue: { passNumber: pass.passNumber, visitor: fullName(pass), company: pass.companyName, host: host.name, persons: pass.personCount, photo: Boolean(files.photo), idProof: Boolean(files.idProof) },
  });
  await notify(
    ctx.businessId,
    [host.userId],
    `Visitor waiting: ${fullName(pass)}`,
    `${fullName(pass)}${pass.companyName ? ` (${pass.companyName})` : ""}${pass.personCount > 1 ? `, ${pass.personCount} persons,` : ""} is at the gate to meet you. Approve or reject ${pass.passNumber}.`,
    "/hr/me/visitors"
  );
  return { ...describePass(pass), hostHasLogin: Boolean(host.userId) };
}

/** Adds or replaces the photo or ID proof of a pass that is still open. */
export async function setVisitorFile(ctx: AuthContext, id: string, kind: VisitorFileKind, file: unknown) {
  const pass = await loadPass(ctx, id);
  if (!["PENDING", "APPROVED"].includes(pass.status)) throw AppError.badRequest(`${pass.passNumber} is closed`, "PASS_CLOSED");
  const f = kind === "PHOTO" ? await readImage(file, "photo", MAX_VISITOR_PHOTO_BYTES, false) : await readImage(file, "ID proof", MAX_VISITOR_ID_PROOF_BYTES, true);
  if (!f) throw AppError.badRequest("Choose a file to upload", "NO_FILE");
  const now = new Date();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await VisitorFile.updateOne(
        { businessId: ctx.businessId, passId: pass._id, kind },
        { $set: { mimeType: f.mime, size: f.bytes.length, data: f.bytes, uploadedBy: ctx.userId } },
        { upsert: true, session }
      );
      await VisitorPass.updateOne({ _id: pass._id, businessId: ctx.businessId }, { [kind === "PHOTO" ? "photoUpdatedAt" : "idProofUpdatedAt"]: now, updatedBy: ctx.userId }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.visitors", documentType: "VisitorPass", documentId: pass._id, newValue: { [kind === "PHOTO" ? "photo" : "idProof"]: `${f.mime}, ${f.bytes.length} bytes` } });
  return { url: fileUrl(String(pass._id), kind === "PHOTO" ? "photo" : "id-proof", now) };
}

const FILE_NAMES: Record<VisitorFileKind, { name: string; missing: string }> = {
  PHOTO: { name: "photo", missing: "No photo for this visitor" },
  ID_PROOF: { name: "id-proof", missing: "No ID proof scan for this visitor" },
  SECURITY_SIGN: { name: "security-signature", missing: "The pass was not signed by the desk" },
  HOST_SIGN: { name: "host-signature", missing: "The pass was not signed by the approver" },
};

/**
 * A picture on the pass. The desk (hr-visitors.view) sees all; a host sees
 * the photo and signatures of their own visitors, never the ID scan.
 */
export async function readVisitorFile(ctx: AuthContext, id: string, kind: VisitorFileKind) {
  let hostId: Types.ObjectId | undefined;
  if (!hasPermission(ctx, "hr-visitors.view")) {
    if (kind === "ID_PROOF" || !hasPermission(ctx, "hr-self-visitors.view")) throw AppError.forbidden("You can't see this visitor's documents");
    hostId = (await selfEmployee(ctx))._id;
  }
  const pass = await loadPass(ctx, id, hostId);
  const doc = await VisitorFile.findOne({ businessId: ctx.businessId, passId: pass._id, kind }).select("+data").lean<AnyDoc>();
  if (!doc) throw AppError.notFound(FILE_NAMES[kind].missing);
  const raw = doc.data as Buffer | { buffer: Buffer };
  const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer);
  const ext = doc.mimeType === "application/pdf" ? "pdf" : doc.mimeType === "image/png" ? "png" : "jpg";
  return { data, mimeType: doc.mimeType as string, fileName: `${pass.passNumber}-${FILE_NAMES[kind].name}.${ext}` };
}

/** Passes for the desk (all) or a host (`hostEmployeeId`), newest check-in first, with today's counts. */
export async function listVisitorPasses(ctx: AuthContext, params: z.infer<typeof visitorListSchema>, opts: { hostEmployeeId?: Types.ObjectId; columns?: URLSearchParams; all?: boolean } = {}) {
  const tz = await businessTimeZone(ctx.businessId);
  const base: Record<string, unknown> = { businessId: ctx.businessId };
  if (opts.hostEmployeeId) base.hostEmployeeId = opts.hostEmployeeId;

  const filter: Record<string, unknown> = { ...base };
  if (params.status === "INSIDE") filter.status = "APPROVED";
  else if (params.status) filter.status = params.status;
  if (params.from || params.to) {
    const r = dayRange(params.from, params.to, tz, 1);
    filter.checkInAt = { $gte: r.from, $lt: r.to };
  }
  if (params.query) {
    const rx = { $regex: escapeRegex(params.query), $options: "i" };
    filter.$or = [{ passNumber: rx }, { firstName: rx }, { lastName: rx }, { mobile: rx }, { companyName: rx }, { city: rx }, { hostName: rx }, { hostCode: rx }, { vehicleNumber: rx }, { badgeNumber: rx }];
  }
  await addColumnFilters(filter, opts.columns, {
    passNumber: {},
    visitorName: { where: async (match: unknown) => ({ $or: [{ firstName: match }, { lastName: match }, { mobile: match }] }) },
    companyName: {},
    host: { where: async (match: unknown) => ({ $or: [{ hostName: match }, { hostCode: match }, { hostDepartment: match }] }) },
    purpose: {},
    personCount: { type: "number" },
    checkInAt: { type: "date" },
    checkOutAt: { type: "date" },
  });

  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const todayStart = zonedDayStart(todayKey, tz);
  const q = VisitorPass.find(filter).sort({ checkInAt: -1 });
  const [rows, total, pending, inside, today, outToday] = await Promise.all([
    (opts.all ? q.limit(10000) : q.skip((params.page - 1) * params.pageSize).limit(params.pageSize)).lean<AnyDoc[]>(),
    VisitorPass.countDocuments(filter),
    VisitorPass.countDocuments({ ...base, status: "PENDING" }),
    VisitorPass.aggregate([{ $match: { ...base, status: "APPROVED" } }, { $group: { _id: null, passes: { $sum: 1 }, persons: { $sum: "$personCount" } } }]),
    VisitorPass.aggregate([{ $match: { ...base, checkInAt: { $gte: todayStart }, status: { $ne: "CANCELLED" } } }, { $group: { _id: null, passes: { $sum: 1 }, persons: { $sum: "$personCount" } } }]),
    VisitorPass.countDocuments({ ...base, status: "CHECKED_OUT", checkOutAt: { $gte: todayStart } }),
  ]);
  return {
    items: rows.map((r) => describePass(r, { forHost: Boolean(opts.hostEmployeeId) })),
    total,
    summary: {
      pending,
      insidePasses: inside[0]?.passes ?? 0,
      insidePersons: inside[0]?.persons ?? 0,
      todayPasses: today[0]?.passes ?? 0,
      todayPersons: today[0]?.persons ?? 0,
      checkedOutToday: outToday,
    },
  };
}

export async function getVisitorPass(ctx: AuthContext, id: string) {
  const pass = await loadPass(ctx, id);
  const host = await Employee.findOne({ _id: pass.hostEmployeeId, businessId: ctx.businessId }, { userId: 1 }).lean<AnyDoc>();
  return { ...describePass(pass), hostHasLogin: Boolean(host?.userId) };
}

/* ------------------------------------------------------------------ */
/* Decisions, check-out, cancel                                        */
/* ------------------------------------------------------------------ */

async function decide(ctx: AuthContext, pass: AnyDoc, action: "approve" | "reject", note: string, as: "HOST" | "DESK") {
  if (pass.status !== "PENDING") throw AppError.badRequest(`${pass.passNumber} was already ${String(pass.status).toLowerCase().replace("_", " ")}`, "PASS_NOT_PENDING");
  if (action === "reject" && !note.trim()) throw AppError.badRequest("Give a reason for turning the visitor away", "REASON_REQUIRED");
  const decidedByName = await userName(ctx);
  const status = action === "approve" ? "APPROVED" : "REJECTED";
  const now = new Date();
  let hostSignedAt: Date | null = null;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // Approving signs the pass (Host line) with the approver's signature as it is now.
      const sign = action === "approve" ? await signatureBytes(ctx.businessId, ctx.userId, session) : null;
      hostSignedAt = sign ? now : null;
      const res = await VisitorPass.updateOne(
        { _id: pass._id, businessId: ctx.businessId, status: "PENDING" },
        { $set: { status, decidedAt: now, decidedBy: ctx.userId, decidedByName, decidedAs: as, decisionNote: note.trim(), hostSignedAt, updatedBy: ctx.userId }, $inc: { __v: 1 } },
        { session }
      );
      if (res.modifiedCount !== 1) throw AppError.conflict(`${pass.passNumber} was just decided by someone else`, "PASS_NOT_PENDING");
      if (sign) {
        await VisitorFile.updateOne(
          { businessId: ctx.businessId, passId: pass._id, kind: "HOST_SIGN" },
          { $set: { mimeType: sign.mime, size: sign.bytes.length, data: sign.bytes, uploadedBy: ctx.userId } },
          { upsert: true, session }
        );
      }
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: action === "approve" ? "APPROVE" : "REJECT",
    module: "hr.visitors",
    documentType: "VisitorPass",
    documentId: pass._id,
    oldValue: { status: "PENDING" },
    newValue: { status, decidedAs: as, note: note.trim() },
  });

  const who = fullName(pass);
  const verdict = action === "approve" ? "approved" : "rejected";
  const tail = note.trim() ? ` Note: ${note.trim()}` : "";
  // The desk hears from the host; the host hears when the desk decided for them.
  const recipients: unknown[] = [];
  if (pass.createdBy && String(pass.createdBy) !== String(ctx.userId)) recipients.push(pass.createdBy);
  await notify(ctx.businessId, recipients, `${pass.passNumber} ${verdict}: ${who}`, `${decidedByName || "The host"} ${verdict} the visit of ${who} to ${pass.hostName}.${action === "approve" ? " Let them in." : " Do not let them in."}${tail}`, "/hr/visitors");
  if (as === "DESK") {
    const host = await Employee.findOne({ _id: pass.hostEmployeeId, businessId: ctx.businessId }, { userId: 1 }).lean<AnyDoc>();
    if (host?.userId && String(host.userId) !== String(ctx.userId)) {
      await notify(ctx.businessId, [host.userId], `Your visitor ${who} was ${verdict}`, `${decidedByName} ${verdict} ${pass.passNumber} at the desk on your behalf.${tail}`, "/hr/me/visitors");
    }
  }
  return { ...pass, status, decidedAt: now, decidedByName, decidedAs: as, decisionNote: note.trim(), hostSignedAt };
}

/** The host approves or rejects one of their own visitors. */
export async function decideAsHost(ctx: AuthContext, id: string, action: "approve" | "reject", note: string) {
  const me = await selfEmployee(ctx);
  const pass = await loadPass(ctx, id, me._id);
  return describePass(await decide(ctx, pass, action, note, "HOST"), { forHost: true });
}

/** The desk decides for the host (hr-visitors.approve). */
export async function decideAtDesk(ctx: AuthContext, id: string, action: "approve" | "reject", note: string) {
  const pass = await loadPass(ctx, id);
  return describePass(await decide(ctx, pass, action, note, "DESK"));
}

/** One of the signed-in host's visitors, for the details view on My Visitors. */
export async function getMyVisitor(ctx: AuthContext, id: string) {
  const me = await selfEmployee(ctx);
  return describePass(await loadPass(ctx, id, me._id), { forHost: true });
}

/** The visitor left: an approved pass is closed with the time out. */
export async function checkOutVisitor(ctx: AuthContext, id: string, input: z.infer<typeof checkOutSchema>) {
  const pass = await loadPass(ctx, id);
  if (pass.status !== "APPROVED") {
    throw AppError.badRequest(pass.status === "PENDING" ? `${pass.passNumber} is still waiting for the host` : `${pass.passNumber} is ${String(pass.status).toLowerCase().replace("_", " ")}`, "PASS_NOT_INSIDE");
  }
  const at = input.checkOutAt ? new Date(input.checkOutAt) : new Date();
  if (at.getTime() > Date.now() + 10 * MINUTE) throw AppError.badRequest("Check-out time can't be in the future", "BAD_CHECKOUT_TIME");
  if (at < new Date(pass.checkInAt)) throw AppError.badRequest("Check-out time is before check-in", "BAD_CHECKOUT_TIME");
  const res = await VisitorPass.updateOne(
    { _id: pass._id, businessId: ctx.businessId, status: "APPROVED" },
    { $set: { status: "CHECKED_OUT", checkOutAt: at, checkOutNote: input.note, checkedOutBy: ctx.userId, updatedBy: ctx.userId }, $inc: { __v: 1 } }
  );
  if (res.modifiedCount !== 1) throw AppError.conflict(`${pass.passNumber} was just checked out by someone else`, "PASS_NOT_INSIDE");
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.visitors", documentType: "VisitorPass", documentId: pass._id, oldValue: { status: "APPROVED" }, newValue: { status: "CHECKED_OUT", checkOutAt: at, note: input.note }, reason: "Visitor checked out" });
  return describePass({ ...pass, status: "CHECKED_OUT", checkOutAt: at, checkOutNote: input.note });
}

/** A pass entered by mistake, or a visitor who left before the host answered. */
export async function cancelVisitorPass(ctx: AuthContext, id: string, reason: string) {
  const pass = await loadPass(ctx, id);
  if (pass.status !== "PENDING") throw AppError.badRequest(`Only a pass waiting for the host can be cancelled; ${pass.passNumber} is ${String(pass.status).toLowerCase().replace("_", " ")}`, "PASS_NOT_PENDING");
  const res = await VisitorPass.updateOne(
    { _id: pass._id, businessId: ctx.businessId, status: "PENDING" },
    { $set: { status: "CANCELLED", cancelReason: reason, updatedBy: ctx.userId }, $inc: { __v: 1 } }
  );
  if (res.modifiedCount !== 1) throw AppError.conflict(`${pass.passNumber} was just decided by someone else`, "PASS_NOT_PENDING");
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "CANCEL", module: "hr.visitors", documentType: "VisitorPass", documentId: pass._id, oldValue: { status: "PENDING" }, newValue: { status: "CANCELLED" }, reason });
  const host = await Employee.findOne({ _id: pass.hostEmployeeId, businessId: ctx.businessId }, { userId: 1 }).lean<AnyDoc>();
  await notify(ctx.businessId, [host?.userId], `Visitor pass ${pass.passNumber} cancelled`, `${fullName(pass)} no longer needs your approval. ${reason}`, "/hr/me/visitors");
  return describePass({ ...pass, status: "CANCELLED", cancelReason: reason });
}

/* ------------------------------------------------------------------ */
/* Host (self-service)                                                 */
/* ------------------------------------------------------------------ */

export async function listMyVisitors(ctx: AuthContext, params: z.infer<typeof visitorListSchema>, columns?: URLSearchParams) {
  const me = await selfEmployee(ctx);
  return listVisitorPasses(ctx, params, { hostEmployeeId: me._id, columns });
}

/** Rows for the Excel / CSV export of the visitor register. */
export async function visitorRegisterRows(ctx: AuthContext, params: z.infer<typeof visitorListSchema>, columns?: URLSearchParams) {
  const { items } = await listVisitorPasses(ctx, params, { columns, all: true });
  return items;
}
