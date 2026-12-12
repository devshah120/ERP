/**
 * Organizations (workspaces) as the console sees them: profile, products,
 * subscription fields, counts and metadata. Never a workspace's business
 * records (documents, stock, payroll, attendance) and never its AuditLog
 * contents.
 *
 * The subscription fields on Business stay the ones login, token refresh and
 * the employee limit enforce; this module writes them, so enforcement needs
 * no change.
 */
import mongoose, { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { seedHrDefaults } from "@/lib/hr/setup";
import { normalizeProducts, type Product } from "@/lib/products";
import { Business } from "@/models/Business";
import { User } from "@/models/User";
import { Role, OWNER_ROLE_NAME } from "@/models/Role";
import { LoginHistory } from "@/models/LoginHistory";
import { StoredFile } from "@/models/StoredFile";
import { Employee, WORKING_STATUSES } from "@/models/hr";
import { PlatformOrgProfile, PlatformOrgNote, PlatformAdmin } from "@/models/platform";
import { recordPlatformAudit, diffFields } from "./audit";
import { escapeRegex, dateFilter } from "./query";
import type { PlatformCtx } from "./auth";

const DAY = 24 * 60 * 60 * 1000;
export const EXPIRING_WITHIN_DAYS = 30;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDoc = any;

/** End of a "yyyy-mm-dd" day, the way subscription dates have always been stored. */
export function endOfDay(v: string): Date {
  return new Date(`${v.slice(0, 10)}T23:59:59.999Z`);
}

export function erpFilter() {
  return { $or: [{ products: "ERP" }, { products: { $exists: false } }, { products: { $size: 0 } }] };
}

// ── List ────────────────────────────────────────────────────────────────────

export async function orgListFilter(sp: URLSearchParams): Promise<Record<string, unknown>> {
  const and: Record<string, unknown>[] = [];
  const now = new Date();

  const q = sp.get("q")?.trim();
  if (q) {
    if (Types.ObjectId.isValid(q) && q.length === 24) {
      and.push({ _id: new Types.ObjectId(q) });
    } else {
      const rx = { $regex: escapeRegex(q), $options: "i" };
      // Owners matched by name or login email too.
      const owners = await User.find({ $or: [{ name: rx }, { email: rx }] }, { businessId: 1 }).limit(500).lean();
      and.push({
        $or: [
          { legalName: rx },
          { tradeName: rx },
          { email: rx },
          { domain: rx },
          { phone: rx },
          { gstin: rx },
          { _id: { $in: [...new Set(owners.map((o) => String(o.businessId)))].map((id) => new Types.ObjectId(id)) } },
        ],
      });
    }
  }

  const status = sp.get("status");
  if (status === "ACTIVE" || status === "SUSPENDED" || status === "PENDING_VERIFICATION") and.push({ status });

  switch (sp.get("lifecycle")) {
    case "trial":
      and.push({ plan: "TRIAL" });
      break;
    case "expired":
      and.push({ subscriptionEndsAt: { $ne: null, $lt: now } });
      break;
    case "expiring":
      and.push({ subscriptionEndsAt: { $gte: now, $lte: new Date(now.getTime() + EXPIRING_WITHIN_DAYS * DAY) } });
      break;
  }

  switch (sp.get("product")) {
    case "ERP":
      and.push(erpFilter(), { products: { $ne: "HRMS" } });
      break;
    case "HRMS":
      and.push({ products: "HRMS" }, { products: { $ne: "ERP" } });
      break;
    case "BOTH":
      and.push({ products: { $all: ["ERP", "HRMS"] } });
      break;
    case "ANY_ERP":
      and.push(erpFilter());
      break;
    case "ANY_HRMS":
      and.push({ products: "HRMS" });
      break;
  }

  const plan = sp.get("plan")?.trim();
  if (plan) and.push({ plan: plan.toUpperCase() });
  const country = sp.get("country")?.trim();
  if (country) and.push({ country: { $regex: `^${escapeRegex(country)}$`, $options: "i" } });

  const registered = dateFilter(sp.get("registeredFrom"), sp.get("registeredTo"));
  if (registered) and.push({ createdAt: registered });
  const renewal = dateFilter(sp.get("renewalFrom"), sp.get("renewalTo"));
  if (renewal) and.push({ subscriptionEndsAt: renewal });

  const tag = sp.get("tag")?.trim();
  const manager = sp.get("accountManagerId");
  if (tag || (manager && Types.ObjectId.isValid(manager))) {
    const pf: Record<string, unknown> = {};
    if (tag) pf.tags = tag.toLowerCase();
    if (manager && Types.ObjectId.isValid(manager)) pf.accountManagerId = new Types.ObjectId(manager);
    const ids = await PlatformOrgProfile.find(pf, { businessId: 1 }).lean();
    and.push({ _id: { $in: ids.map((p) => p.businessId) } });
  }

  return and.length ? { $and: and } : {};
}

const SORTS: Record<string, Record<string, 1 | -1>> = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  name: { legalName: 1 },
  renewal: { subscriptionEndsAt: 1, createdAt: -1 },
};

export function orgSort(sp: URLSearchParams) {
  return SORTS[sp.get("sort") ?? "newest"] ?? SORTS.newest;
}

/** Counts, owners, last sign-in and tags for a page of businesses. */
export async function decorateOrgs(businesses: AnyDoc[]) {
  const ids = businesses.map((b) => b._id as Types.ObjectId);
  const [users, employees, ownerRoles, profiles] = await Promise.all([
    User.aggregate<{ _id: Types.ObjectId; n: number; last: Date | null }>([
      { $match: { businessId: { $in: ids } } },
      { $group: { _id: "$businessId", n: { $sum: 1 }, last: { $max: "$lastLoginAt" } } },
    ]),
    Employee.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { businessId: { $in: ids }, deletedAt: null, employmentStatus: { $in: [...WORKING_STATUSES] } } },
      { $group: { _id: "$businessId", n: { $sum: 1 } } },
    ]),
    Role.find({ businessId: { $in: ids }, name: OWNER_ROLE_NAME }, { _id: 1, businessId: 1 }).lean<{ _id: Types.ObjectId; businessId: Types.ObjectId }[]>(),
    PlatformOrgProfile.find({ businessId: { $in: ids } }).lean(),
  ]);
  const owners = await User.find({ roleId: { $in: ownerRoles.map((r) => r._id) } }, { businessId: 1, name: 1, email: 1, phone: 1, createdAt: 1 })
    .sort({ createdAt: 1 })
    .lean<AnyDoc[]>();
  const ownerBy = new Map<string, AnyDoc>();
  for (const o of owners) if (!ownerBy.has(String(o.businessId))) ownerBy.set(String(o.businessId), o);
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  const empBy = new Map(employees.map((e) => [String(e._id), e.n]));
  const profBy = new Map(profiles.map((p) => [String(p.businessId), p]));
  const now = Date.now();

  return businesses.map((b) => {
    const id = String(b._id);
    const owner = ownerBy.get(id);
    const ends: Date | null = b.subscriptionEndsAt ?? null;
    return {
      id,
      legalName: b.legalName,
      tradeName: b.tradeName,
      domain: b.domain,
      logoUrl: b.logoUrl || null,
      email: b.email,
      phone: b.phone,
      country: b.country,
      state: b.state ?? "",
      city: b.city ?? "",
      status: b.status,
      products: normalizeProducts(b.products),
      plan: b.plan ?? null,
      maxEmployees: b.maxEmployees ?? null,
      subscriptionEndsAt: ends,
      expired: Boolean(ends && ends.getTime() < now),
      daysLeft: ends ? Math.ceil((ends.getTime() - now) / DAY) : null,
      provisionedBy: b.provisionedBy ?? "SELF",
      createdAt: b.createdAt,
      ownerName: owner?.name ?? null,
      ownerEmail: owner?.email ?? b.email,
      ownerPhone: owner?.phone ?? b.phone ?? null,
      userCount: userBy.get(id)?.n ?? 0,
      employeeCount: empBy.get(id) ?? 0,
      lastActivityAt: userBy.get(id)?.last ?? null,
      tags: profBy.get(id)?.tags ?? [],
    };
  });
}

export async function orgCounts() {
  const now = new Date();
  const [row] = await Business.aggregate<Record<string, number>>([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        active: { $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] } },
        suspended: { $sum: { $cond: [{ $eq: ["$status", "SUSPENDED"] }, 1, 0] } },
        pending: { $sum: { $cond: [{ $eq: ["$status", "PENDING_VERIFICATION"] }, 1, 0] } },
        trial: { $sum: { $cond: [{ $eq: ["$plan", "TRIAL"] }, 1, 0] } },
        expired: { $sum: { $cond: [{ $and: [{ $ne: ["$subscriptionEndsAt", null] }, { $lt: ["$subscriptionEndsAt", now] }] }, 1, 0] } },
        expiring: {
          $sum: {
            $cond: [
              { $and: [{ $gte: ["$subscriptionEndsAt", now] }, { $lte: ["$subscriptionEndsAt", new Date(now.getTime() + EXPIRING_WITHIN_DAYS * DAY)] }] },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);
  return { total: 0, active: 0, suspended: 0, pending: 0, trial: 0, expired: 0, expiring: 0, ...(row ?? {}) };
}

// ── One organization ────────────────────────────────────────────────────────

async function businessOr404(id: string) {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Organization not found");
  const b = await Business.findById(id).lean<AnyDoc>();
  if (!b) throw AppError.notFound("Organization not found");
  return b;
}

export async function getOrganization(id: string) {
  const b = await businessOr404(id);
  const [row] = await decorateOrgs([b]);
  const profile = await PlatformOrgProfile.findOne({ businessId: b._id }).lean();
  const manager = profile?.accountManagerId ? await PlatformAdmin.findById(profile.accountManagerId, { name: 1, email: 1 }).lean() : null;
  const ownerRole = await Role.findOne({ businessId: b._id, name: OWNER_ROLE_NAME }, { _id: 1 }).lean<{ _id: Types.ObjectId }>();
  const owner = ownerRole
    ? await User.findOne({ businessId: b._id, roleId: ownerRole._id }, { name: 1, email: 1, phone: 1, status: 1, lastLoginAt: 1, isEmailVerified: 1, mustChangePassword: 1 })
        .sort({ createdAt: 1 })
        .lean<AnyDoc>()
    : null;
  return {
    ...row,
    businessType: b.businessType,
    address: b.address ?? "",
    gstin: b.gstin ?? null,
    registrationNumber: b.registrationNumber ?? null,
    currency: b.currency,
    timeZone: b.timeZone,
    financialYearStartMonth: b.financialYearStartMonth,
    updatedAt: b.updatedAt,
    accountManager: manager ? { id: manager._id.toString(), name: manager.name, email: manager.email } : null,
    owner: owner
      ? {
          name: owner.name,
          email: owner.email,
          phone: owner.phone ?? null,
          status: owner.status,
          lastLoginAt: owner.lastLoginAt ?? null,
          emailVerified: Boolean(owner.isEmailVerified),
          mustChangePassword: Boolean(owner.mustChangePassword),
        }
      : null,
  };
}

export interface OrgUpdate {
  details?: {
    legalName?: string;
    tradeName?: string;
    businessType?: string;
    email?: string;
    phone?: string;
    country?: string;
    state?: string;
    city?: string;
    address?: string;
    gstin?: string | null;
    registrationNumber?: string | null;
  };
  subscription?: {
    products?: Product[];
    plan?: string;
    maxEmployees?: number | null;
    /** "yyyy-mm-dd" or null for no expiry. */
    subscriptionEndsAt?: string | null;
    /** Start a trial: plan TRIAL ending this many days from today. */
    trialDays?: number;
    /** Push the end date out by this many days (from today if already lapsed). */
    extendDays?: number;
  };
  status?: { status: "ACTIVE" | "SUSPENDED"; reason?: string };
}

function subscriptionFields(b: AnyDoc) {
  return {
    products: normalizeProducts(b.products),
    plan: b.plan ?? null,
    maxEmployees: b.maxEmployees ?? null,
    subscriptionEndsAt: b.subscriptionEndsAt ? new Date(b.subscriptionEndsAt).toISOString() : null,
  };
}

/**
 * Applies one kind of change (details, subscription or status) in a
 * transaction with its side effects (HR starter setup when HRMS is turned on,
 * owner activation on verification) and both logs.
 */
export async function updateOrganization(ctx: PlatformCtx, id: string, input: OrgUpdate) {
  const before = await businessOr404(id);
  const set: Record<string, unknown> = {};
  let action = "org.updated";

  if (input.details) {
    for (const [k, v] of Object.entries(input.details)) if (v !== undefined) set[k] = v === "" && (k === "gstin" || k === "registrationNumber") ? null : v;
    action = "org.details-changed";
  }

  if (input.subscription) {
    const s = input.subscription;
    if (s.products) set.products = [...new Set(s.products)];
    if (s.plan) set.plan = s.plan.toUpperCase();
    if (s.maxEmployees !== undefined) set.maxEmployees = s.maxEmployees;
    if (s.subscriptionEndsAt !== undefined) set.subscriptionEndsAt = s.subscriptionEndsAt ? endOfDay(s.subscriptionEndsAt) : null;
    if (s.trialDays) {
      set.plan = "TRIAL";
      set.subscriptionEndsAt = endOfDay(new Date(Date.now() + s.trialDays * DAY).toISOString());
      action = "subscription.trial-set";
    }
    if (s.extendDays) {
      const current: Date | null = before.subscriptionEndsAt ? new Date(before.subscriptionEndsAt) : null;
      if (!current) throw AppError.badRequest("This subscription has no end date to extend.", "SA_NO_END_DATE");
      const from = current.getTime() < Date.now() ? Date.now() : current.getTime();
      set.subscriptionEndsAt = endOfDay(new Date(from + s.extendDays * DAY).toISOString());
      action = "subscription.extended";
    }
    if (action === "org.updated") action = "subscription.changed";
  }

  let verifyOwner = false;
  if (input.status) {
    if (input.status.status === "SUSPENDED" && !input.status.reason?.trim()) {
      throw AppError.badRequest("Give a reason for the suspension.", "SA_REASON_REQUIRED");
    }
    set.status = input.status.status;
    verifyOwner = input.status.status === "ACTIVE" && before.status === "PENDING_VERIFICATION";
    action = input.status.status === "SUSPENDED" ? "org.suspended" : verifyOwner ? "org.verified" : "org.activated";
  }

  if (Object.keys(set).length === 0) throw AppError.badRequest("Nothing to update", "NOTHING_TO_UPDATE");

  const session = await mongoose.startSession();
  let after: AnyDoc;
  try {
    await session.withTransaction(async () => {
      after = await Business.findByIdAndUpdate(before._id, { $set: set }, { returnDocument: "after", session, runValidators: true }).lean<AnyDoc>();
      if (!after) throw AppError.notFound("Organization not found");
      const hadHr = normalizeProducts(before.products).includes("HRMS");
      if (!hadHr && normalizeProducts(after.products).includes("HRMS")) await seedHrDefaults(after._id, session);
      if (verifyOwner) {
        const ownerRole = await Role.findOne({ businessId: after._id, name: OWNER_ROLE_NAME }, { _id: 1 }, { session }).lean<{ _id: Types.ObjectId }>();
        if (ownerRole) {
          await User.updateMany(
            { businessId: after._id, roleId: ownerRole._id, status: "PENDING_VERIFICATION" },
            { $set: { status: "ACTIVE", isEmailVerified: true } },
            { session }
          );
        }
      }
    });
  } finally {
    await session.endSession();
  }

  const fields = Object.keys(set);
  const pick = (doc: AnyDoc) => {
    const full = { ...doc, ...subscriptionFields(doc) };
    return Object.fromEntries(fields.map((k) => [k, full[k] ?? null]));
  };
  const diff = diffFields(pick(before), pick(after));
  await recordPlatformAudit(ctx, {
    action,
    targetType: "Business",
    targetId: before._id,
    targetLabel: before.legalName,
    businessId: before._id,
    before: diff.before,
    after: diff.after,
    message: input.status?.reason?.trim() || undefined,
  });
  // The workspace's own activity log keeps showing changes made by the product owner, as before.
  await recordAudit({
    businessId: before._id,
    userId: null,
    action: "UPDATE",
    module: "superadmin",
    documentType: "Business",
    documentId: before._id,
    oldValue: diff.before,
    newValue: diff.after,
    reason: input.status?.status === "SUSPENDED" ? "Suspended by the product owner" : "Changed by the product owner",
  });
  return getOrganization(id);
}

// ── Internal profile: tags, account manager, notes ──────────────────────────

export async function updateOrgProfile(ctx: PlatformCtx, id: string, input: { tags?: string[]; accountManagerId?: string | null }) {
  const b = await businessOr404(id);
  const prev = await PlatformOrgProfile.findOne({ businessId: b._id }).lean();
  const set: Record<string, unknown> = {};
  if (input.tags) set.tags = [...new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  if (input.accountManagerId !== undefined) {
    if (input.accountManagerId) {
      if (!Types.ObjectId.isValid(input.accountManagerId) || !(await PlatformAdmin.exists({ _id: input.accountManagerId, status: "ACTIVE" }))) {
        throw AppError.badRequest("Choose an active administrator.", "SA_BAD_MANAGER");
      }
      set.accountManagerId = new Types.ObjectId(input.accountManagerId);
    } else set.accountManagerId = null;
  }
  await PlatformOrgProfile.updateOne({ businessId: b._id }, { $set: set }, { upsert: true });
  const diff = diffFields(
    { tags: prev?.tags ?? [], accountManagerId: prev?.accountManagerId ? String(prev.accountManagerId) : null },
    { tags: set.tags ?? prev?.tags ?? [], accountManagerId: set.accountManagerId !== undefined ? (set.accountManagerId ? String(set.accountManagerId) : null) : prev?.accountManagerId ? String(prev.accountManagerId) : null }
  );
  if (diff.changed.length) {
    await recordPlatformAudit(ctx, {
      action: diff.changed.includes("tags") ? "org.tags-changed" : "org.account-manager-changed",
      targetType: "Business",
      targetId: b._id,
      targetLabel: b.legalName,
      businessId: b._id,
      before: diff.before,
      after: diff.after,
    });
  }
}

export async function listNotes(id: string) {
  const b = await businessOr404(id);
  const notes = await PlatformOrgNote.find({ businessId: b._id, deletedAt: null }).sort({ pinned: -1, createdAt: -1 }).limit(200).lean();
  return notes.map((n) => ({ id: n._id.toString(), body: n.body, pinned: n.pinned, authorName: n.authorName, authorId: n.authorId.toString(), createdAt: n.createdAt }));
}

export async function addNote(ctx: PlatformCtx, id: string, body: string, pinned = false) {
  const b = await businessOr404(id);
  const note = await PlatformOrgNote.create({ businessId: b._id, authorId: ctx.adminId, authorName: ctx.name, body: body.trim(), pinned });
  await recordPlatformAudit(ctx, { action: "org.note-added", targetType: "Business", targetId: b._id, targetLabel: b.legalName, businessId: b._id, after: { noteId: note._id.toString() } });
  return { id: note._id.toString() };
}

export async function changeNote(ctx: PlatformCtx, id: string, noteId: string, change: { pinned?: boolean; delete?: boolean }) {
  const b = await businessOr404(id);
  if (!Types.ObjectId.isValid(noteId)) throw AppError.notFound("Note not found");
  const note = await PlatformOrgNote.findOne({ _id: noteId, businessId: b._id, deletedAt: null });
  if (!note) throw AppError.notFound("Note not found");
  if (change.delete) {
    if (!note.authorId.equals(ctx.adminId) && !ctx.isOwner) throw AppError.forbidden("Only the author can delete a note.", "SA_NOT_AUTHOR");
    note.deletedAt = new Date();
    await note.save();
    await recordPlatformAudit(ctx, { action: "org.note-deleted", targetType: "Business", targetId: b._id, targetLabel: b.legalName, businessId: b._id, before: { body: note.body } });
    return;
  }
  if (change.pinned !== undefined) {
    note.pinned = change.pinned;
    await note.save();
  }
}

// ── Usage, sign-in security, users ──────────────────────────────────────────

export async function orgUsage(id: string) {
  const b = await businessOr404(id);
  const since30 = new Date(Date.now() - 30 * DAY);
  const sixMonthsAgo = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 5, 1));
  const [usersByStatus, roles, employees, storage, activeUsers, monthly] = await Promise.all([
    User.aggregate<{ _id: string; n: number }>([{ $match: { businessId: b._id } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Role.countDocuments({ businessId: b._id }),
    Employee.countDocuments({ businessId: b._id, deletedAt: null, employmentStatus: { $in: [...WORKING_STATUSES] } }),
    StoredFile.aggregate<{ _id: null; bytes: number; files: number }>([
      { $match: { businessId: b._id } },
      { $group: { _id: null, bytes: { $sum: "$size" }, files: { $sum: 1 } } },
    ]),
    LoginHistory.distinct("userId", { businessId: b._id, event: "LOGIN_SUCCESS", createdAt: { $gte: since30 } }),
    LoginHistory.aggregate<{ _id: { y: number; m: number }; logins: number; users: Types.ObjectId[] }>([
      { $match: { businessId: b._id, event: "LOGIN_SUCCESS", createdAt: { $gte: sixMonthsAgo } } },
      { $group: { _id: { y: { $year: "$createdAt" }, m: { $month: "$createdAt" } }, logins: { $sum: 1 }, users: { $addToSet: "$userId" } } },
    ]),
  ]);
  const months: { month: string; logins: number; activeUsers: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - i, 1));
    const hit = monthly.find((m) => m._id.y === d.getUTCFullYear() && m._id.m === d.getUTCMonth() + 1);
    months.push({ month: d.toISOString().slice(0, 7), logins: hit?.logins ?? 0, activeUsers: hit?.users.length ?? 0 });
  }
  const statusCount = Object.fromEntries(usersByStatus.map((u) => [u._id, u.n]));
  return {
    users: { total: usersByStatus.reduce((t, u) => t + u.n, 0), byStatus: statusCount, activeLast30Days: activeUsers.length },
    roles,
    employees: { active: employees, limit: b.maxEmployees ?? null },
    storage: { bytes: storage[0]?.bytes ?? 0, files: storage[0]?.files ?? 0 },
    products: normalizeProducts(b.products),
    months,
  };
}

export async function orgSecurity(id: string) {
  const b = await businessOr404(id);
  const since7 = new Date(Date.now() - 7 * DAY);
  const since30 = new Date(Date.now() - 30 * DAY);
  const [failed7, failed30, lockedUsers, events] = await Promise.all([
    LoginHistory.countDocuments({ businessId: b._id, event: "LOGIN_FAILED", createdAt: { $gte: since7 } }),
    LoginHistory.countDocuments({ businessId: b._id, event: "LOGIN_FAILED", createdAt: { $gte: since30 } }),
    User.countDocuments({ businessId: b._id, $or: [{ status: "LOCKED" }, { lockedUntil: { $gt: new Date() } }] }),
    LoginHistory.find({ businessId: b._id }).sort({ createdAt: -1 }).limit(30).lean<AnyDoc[]>(),
  ]);
  const users = await User.find({ _id: { $in: [...new Set(events.map((e) => String(e.userId)))] } }, { email: 1, name: 1 }).lean<AnyDoc[]>();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return {
    failedLogins7d: failed7,
    failedLogins30d: failed30,
    lockedUsers,
    events: events.map((e) => ({
      id: String(e._id),
      user: byId.get(String(e.userId))?.email ?? "",
      event: e.event,
      reason: e.reason ?? null,
      ip: e.ip ?? null,
      createdAt: e.createdAt,
    })),
  };
}

export async function orgUsers(id: string) {
  const b = await businessOr404(id);
  const [users, roles] = await Promise.all([
    User.find({ businessId: b._id }).select("name email status roleId lastLoginAt createdAt lockedUntil").sort({ createdAt: 1 }).lean<AnyDoc[]>(),
    Role.find({ businessId: b._id }).select("_id name").lean<AnyDoc[]>(),
  ]);
  const roleMap = new Map(roles.map((r) => [String(r._id), r.name as string]));
  return users.map((u) => ({
    id: String(u._id),
    name: u.name,
    email: u.email,
    status: u.status,
    group: u.roleId ? (roleMap.get(String(u.roleId)) ?? null) : null,
    lastLoginAt: u.lastLoginAt ?? null,
    locked: Boolean(u.lockedUntil && new Date(u.lockedUntil).getTime() > Date.now()),
    createdAt: u.createdAt,
  }));
}
