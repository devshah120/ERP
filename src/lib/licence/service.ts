import crypto from "node:crypto";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { PRODUCTS, normalizeProducts, type Product } from "@/lib/products";
import { LICENCE_MODULES, withDependencies, allHrModules, type LicenceModule } from "@/lib/licence/modules";
import { encryptStored, decryptStored, makeKeyText, readKeyText, wrapKeyText } from "@/lib/licence/crypto";
import { recordAudit } from "@/lib/services/auditService";
import { seedHrDefaults } from "@/lib/hr/setup";
import { Business } from "@/models/Business";
import { License } from "@/models/License";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDoc = any;

/**
 * Licences: what a company bought (products, modules, seat limits) and for
 * how long, carried by a signed and encrypted key the product owner issues and
 * the company's owner enters. The same code runs hosted and on-premise.
 *
 * A workspace with no stored licence (everything sold before licences
 * existed) is read as a "legacy" licence made from its Business fields, so it
 * behaves exactly as before until a real key is activated.
 */

/** Keys the Super Admin sells; a TRIAL key is only made by the trial functions (`trial.ts`). */
export const PAID_LICENCE_TYPES = ["NEW", "RENEWAL", "UPGRADE"] as const;
export const LICENCE_TYPES = [...PAID_LICENCE_TYPES, "TRIAL"] as const;
export type LicenceType = (typeof LICENCE_TYPES)[number];
export const DEPLOYMENTS = ["HOSTED", "ONPREM"] as const;
export type LicenceStatus = "ISSUED" | "ACTIVE" | "SUPERSEDED" | "REVOKED";

const limit = z.number().int().min(0).max(1_000_000).nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-mm-dd");

/** What a licence key says. */
export const licencePayloadSchema = z.object({
  v: z.literal(1),
  id: z.string().min(8),
  type: z.enum(LICENCE_TYPES),
  company: z.object({ name: z.string().min(1).max(200), email: z.string().email() }),
  deployment: z.enum(DEPLOYMENTS),
  plan: z.string().min(1).max(40),
  products: z.array(z.enum(PRODUCTS)).min(1),
  modules: z.array(z.enum(LICENCE_MODULES)),
  limits: z.object({ employees: limit, contractors: limit, contractWorkers: limit }),
  validFrom: day,
  validTo: day,
  issuedAt: z.string(),
});
export type LicencePayload = z.infer<typeof licencePayloadSchema>;
export type LicenceLimits = LicencePayload["limits"];

/** A stored licence: the key's contents plus what happened to it on this server. */
export interface LicenceRecord extends LicencePayload {
  key: string;
  status: LicenceStatus;
  issuedBy: string;
  notes: string;
  activatedAt: string | null;
  activatedBy: string | null;
  revokedAt: string | null;
  revokeReason: string;
}

/** What a workspace is allowed right now. */
export interface EffectiveLicence {
  source: "KEY" | "LEGACY";
  /** The kind of key in force (a TRIAL is a free, time-boxed licence); absent for a legacy workspace. */
  type?: LicenceType;
  licenceId: string | null;
  plan: string;
  products: Product[];
  modules: LicenceModule[];
  limits: LicenceLimits;
  validFrom: string | null;
  /** Last licensed day, yyyy-mm-dd; null = no end date. */
  validTo: string | null;
  /** The instant access ends; null = no end date. */
  expiresAt: Date | null;
  expired: boolean;
}

/* ------------------------------------------------------------------ */
/* Dates (licences run to the end of an Indian day)                     */
/* ------------------------------------------------------------------ */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Today in India as yyyy-mm-dd. */
export function todayIst(now = Date.now()): string {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant a licence's last day ends: 23:59:59.999 in India. */
export function expiryInstant(validTo: string): Date {
  return new Date(`${validTo}T23:59:59.999+05:30`);
}

export function addDays(dayKey: string, days: number): string {
  const d = new Date(`${dayKey}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

const toRecord = (row: AnyDoc): LicenceRecord => decryptStored<LicenceRecord>(row.enc);

/** A workspace's stored licences, newest first. */
export async function licenceRecords(businessId: Types.ObjectId | string): Promise<{ id: string; record: LicenceRecord }[]> {
  const rows = await License.find({ businessId }).sort({ createdAt: -1 }).lean<AnyDoc[]>();
  return rows.map((r) => ({ id: String(r._id), record: toRecord(r) }));
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: EffectiveLicence }>();

/** Forget remembered licences (after activation, revoking, or in tests). */
export function clearLicenceCache(businessId?: Types.ObjectId | string) {
  if (businessId) {
    cache.delete(String(businessId));
    expiryMemo.delete(String(businessId));
  } else {
    cache.clear();
    expiryMemo.clear();
  }
}

/**
 * When a workspace's licence key ends (ms), or null for a workspace with no key
 * (it keeps the subscription date checked at sign-in) or one with no end date.
 * Asked on every API call, so remembered for a minute per workspace.
 */
const expiryMemo = new Map<string, { at: number; expiresAt: number | null }>();
export async function keyExpiry(businessId: Types.ObjectId | string, now = Date.now()): Promise<number | null> {
  const id = String(businessId);
  const hit = expiryMemo.get(id);
  if (hit && now - hit.at < CACHE_MS) return hit.expiresAt;
  const licence = await effectiveLicence(id, now);
  const expiresAt = licence.source === "KEY" && licence.expiresAt ? licence.expiresAt.getTime() : null;
  expiryMemo.set(id, { at: now, expiresAt });
  return expiresAt;
}

function fromRecord(r: LicenceRecord, now: number): EffectiveLicence {
  const expiresAt = expiryInstant(r.validTo);
  return {
    source: "KEY",
    type: r.type,
    licenceId: r.id,
    plan: r.plan,
    products: normalizeProducts(r.products),
    modules: r.products.includes("HRMS") ? withDependencies(r.modules) : [],
    limits: r.limits,
    validFrom: r.validFrom,
    validTo: r.validTo,
    expiresAt,
    expired: expiresAt.getTime() < now,
  };
}

/**
 * What the workspace may use. Remembered for a minute so ordinary API calls
 * don't decrypt anything; activating or revoking clears it at once.
 */
export async function effectiveLicence(businessId: Types.ObjectId | string, now = Date.now()): Promise<EffectiveLicence> {
  const key = String(businessId);
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  const active = (await licenceRecords(key)).map((x) => x.record).filter((r) => r.status === "ACTIVE");
  active.sort((a, b) => b.validTo.localeCompare(a.validTo));

  let value: EffectiveLicence;
  if (active.length > 0) {
    value = fromRecord(active[0], now);
  } else {
    const business = await Business.findById(key, { products: 1, plan: 1, maxEmployees: 1, subscriptionEndsAt: 1 }).lean<AnyDoc>();
    const products = normalizeProducts(business?.products);
    const expiresAt = business?.subscriptionEndsAt ? new Date(business.subscriptionEndsAt) : null;
    value = {
      source: "LEGACY",
      licenceId: null,
      plan: business?.plan ?? "STARTER",
      products,
      modules: products.includes("HRMS") ? allHrModules() : [],
      limits: { employees: business?.maxEmployees ?? null, contractors: null, contractWorkers: null },
      validFrom: null,
      validTo: expiresAt ? todayIst(expiresAt.getTime()) : null,
      expiresAt,
      expired: Boolean(expiresAt && expiresAt.getTime() < now),
    };
  }
  // Only decrypted licences are worth remembering; the legacy read is one cheap lookup and must see edits at once.
  if (value.source === "KEY") cache.set(key, { at: now, value });
  return value;
}

/** Reads a key's contents without storing anything (the company can preview what it is about to activate). */
export function readLicenceKey(text: string): LicencePayload {
  const parsed = licencePayloadSchema.safeParse(readKeyText(text));
  if (!parsed.success) throw AppError.badRequest("This licence key is not valid. Check that it was copied completely.", "LICENCE_INVALID");
  return parsed.data;
}

/* ------------------------------------------------------------------ */
/* Issuing (the product owner's Super Admin)                            */
/* ------------------------------------------------------------------ */

export const issueLicenceSchema = z
  .object({
    /** Hosted company on this server; leave out for an on-premise customer. */
    businessId: z.string().trim().optional(),
    companyName: z.string().trim().min(2).max(200).optional(),
    companyEmail: z.string().trim().toLowerCase().email().optional(),
    deployment: z.enum(DEPLOYMENTS).default("HOSTED"),
    type: z.enum(PAID_LICENCE_TYPES).default("NEW"),
    plan: z.string().trim().min(1).max(40).default("STARTER"),
    products: z.array(z.enum(PRODUCTS)).min(1, "Choose at least one product"),
    modules: z.array(z.enum(LICENCE_MODULES)).default([]),
    limits: z
      .object({ employees: limit.default(null), contractors: limit.default(null), contractWorkers: limit.default(null) })
      .default({ employees: null, contractors: null, contractWorkers: null }),
    validFrom: day.optional(),
    validTo: day,
    notes: z.string().trim().max(500).default(""),
  })
  .superRefine((v, ctx) => {
    if (!v.businessId && (!v.companyName || !v.companyEmail)) {
      ctx.addIssue({ code: "custom", path: ["companyEmail"], message: "Enter the company name and its registered email" });
    }
    if (v.products.includes("HRMS") && v.modules.length === 0) ctx.addIssue({ code: "custom", path: ["modules"], message: "Choose at least one HRMS module" });
    if (v.validFrom && v.validTo <= v.validFrom) ctx.addIssue({ code: "custom", path: ["validTo"], message: "The end date must be after the start date" });
  });

export type IssueLicenceInput = z.infer<typeof issueLicenceSchema>;

/**
 * Creates a signed licence key. For a company on this server it is also kept
 * (status ISSUED) so the key can be shown again and its renewal tracked; for an
 * on-premise customer the row is only a register of what was issued.
 */
export async function issueLicence(input: Omit<IssueLicenceInput, "type"> & { type: LicenceType }, issuedBy = "superadmin") {
  let company = { name: input.companyName ?? "", email: input.companyEmail ?? "" };
  let businessId: Types.ObjectId | null = null;
  if (input.businessId) {
    if (!Types.ObjectId.isValid(input.businessId)) throw AppError.notFound("Company not found");
    const business = await Business.findById(input.businessId, { legalName: 1, email: 1 }).lean<AnyDoc>();
    if (!business) throw AppError.notFound("Company not found");
    businessId = business._id;
    company = { name: business.legalName, email: business.email };
  }

  const hrms = input.products.includes("HRMS");
  const modules = hrms ? withDependencies(input.modules) : [];
  const limits: LicenceLimits = {
    employees: hrms ? input.limits.employees : null,
    contractors: modules.includes("CONTRACT_LABOUR") ? input.limits.contractors : null,
    contractWorkers: modules.includes("CONTRACT_LABOUR") ? input.limits.contractWorkers : null,
  };

  // A renewal bought while the old licence still runs continues from the day after it ends.
  let validFrom = input.validFrom;
  if (!validFrom) {
    validFrom = todayIst();
    if (businessId && input.type === "RENEWAL") {
      const current = await effectiveLicence(businessId);
      if (current.validTo && current.validTo >= validFrom) validFrom = addDays(current.validTo, 1);
    }
  }
  if (input.validTo <= validFrom) throw AppError.badRequest("The end date must be after the start date", "LICENCE_DATES");

  const payload: LicencePayload = {
    v: 1,
    id: crypto.randomUUID(),
    type: input.type,
    company: { name: company.name, email: company.email.toLowerCase() },
    deployment: input.deployment,
    plan: input.plan,
    products: [...new Set(input.products)],
    modules,
    limits,
    validFrom,
    validTo: input.validTo,
    issuedAt: new Date().toISOString(),
  };
  const key = wrapKeyText(makeKeyText(payload));
  const record: LicenceRecord = { ...payload, key, status: "ISSUED", issuedBy, notes: input.notes, activatedAt: null, activatedBy: null, revokedAt: null, revokeReason: "" };
  await License.create({ businessId, enc: encryptStored(record) });
  if (businessId) {
    await recordAudit({ businessId, userId: null, action: "CREATE", module: "licence", documentType: "License", newValue: { licenceId: payload.id, type: payload.type, modules, limits, validTo: payload.validTo }, reason: `Licence issued by ${issuedBy}` });
  }
  return { licenceId: payload.id, key, record };
}

/* ------------------------------------------------------------------ */
/* Activating (the company's owner, or the Super Admin on hosted)       */
/* ------------------------------------------------------------------ */

export interface Actor {
  userId: Types.ObjectId | null;
  label: string;
}

/** The Business fields the rest of the app already reads, kept in line with the active licence. */
function businessCache(r: LicencePayload) {
  return {
    products: r.products,
    plan: r.plan,
    maxEmployees: r.limits.employees,
    subscriptionEndsAt: expiryInstant(r.validTo),
  };
}

/**
 * Activates a licence key for a workspace: checks the signature, that it was
 * issued for this company's registered email, and that it is not expired,
 * revoked, replaced or older than what the company already has. The previous
 * licence becomes SUPERSEDED. Entering the same key twice changes nothing.
 */
export async function activateLicence(businessId: Types.ObjectId, keyText: string, actor: Actor) {
  const payload = readLicenceKey(keyText);

  const business = await Business.findById(businessId, { email: 1, products: 1, status: 1 }).lean<AnyDoc>();
  if (!business) throw AppError.notFound("Company not found");
  if (payload.company.email.toLowerCase() !== String(business.email).toLowerCase()) {
    throw AppError.conflict("This licence key was issued for a different company.", "LICENCE_COMPANY_MISMATCH");
  }
  if (expiryInstant(payload.validTo).getTime() < Date.now()) {
    throw AppError.conflict("This licence key has already expired. Ask your provider for a new key.", "LICENCE_KEY_EXPIRED");
  }

  const rows = await License.find({ businessId }).lean<AnyDoc[]>();
  const stored = rows.map((row) => ({ row, record: toRecord(row) }));
  const same = stored.find((s) => s.record.id === payload.id);
  if (same?.record.status === "REVOKED") throw AppError.conflict("This licence key was withdrawn by your provider.", "LICENCE_REVOKED");
  if (same?.record.status === "SUPERSEDED") throw AppError.conflict("This licence key has been replaced by a newer one.", "LICENCE_SUPERSEDED");
  if (same?.record.status === "ACTIVE") return { licenceId: payload.id, alreadyActive: true, licence: await effectiveLicence(businessId) };

  const current = stored.filter((s) => s.record.status === "ACTIVE").sort((a, b) => b.record.validTo.localeCompare(a.record.validTo))[0];
  if (current && payload.validTo < current.record.validTo) {
    throw AppError.conflict(`This licence key ends on ${payload.validTo}, earlier than the licence you have (${current.record.validTo}).`, "LICENCE_OLDER");
  }

  const hadHr = normalizeProducts(business.products).includes("HRMS");
  const now = new Date().toISOString();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      for (const s of stored.filter((x) => x.record.status === "ACTIVE")) {
        await License.updateOne({ _id: s.row._id }, { $set: { enc: encryptStored({ ...s.record, status: "SUPERSEDED" } satisfies LicenceRecord) } }, { session });
      }
      const record: LicenceRecord = {
        ...(same?.record ?? { ...payload, key: wrapKeyText(keyText.replace(/\s+/g, "")), issuedBy: "key", notes: "", revokedAt: null, revokeReason: "" }),
        status: "ACTIVE",
        activatedAt: now,
        activatedBy: actor.label,
      };
      if (same) await License.updateOne({ _id: same.row._id }, { $set: { enc: encryptStored(record) } }, { session });
      else await License.create([{ businessId, enc: encryptStored(record) }], { session });

      await Business.updateOne({ _id: businessId }, { $set: businessCache(payload) }, { session });
      if (!hadHr && payload.products.includes("HRMS")) await seedHrDefaults(businessId, session);
    });
  } finally {
    await session.endSession();
  }

  clearLicenceCache(businessId);
  await recordAudit({
    businessId,
    userId: actor.userId,
    action: "UPDATE",
    module: "licence",
    documentType: "License",
    newValue: { licenceId: payload.id, type: payload.type, modules: payload.modules, limits: payload.limits, validTo: payload.validTo },
    reason: `Licence activated by ${actor.label}`,
  });
  return { licenceId: payload.id, alreadyActive: false, licence: await effectiveLicence(businessId) };
}

/**
 * Withdraws a licence (hosted only: an on-premise server can't be reached).
 * If it was the active one the workspace's access ends now.
 */
export async function revokeLicence(businessId: Types.ObjectId, licenceId: string, reason: string, actor: Actor) {
  const rows = await License.find({ businessId }).lean<AnyDoc[]>();
  const target = rows.map((row) => ({ row, record: toRecord(row) })).find((s) => s.record.id === licenceId);
  if (!target) throw AppError.notFound("Licence not found");
  if (target.record.status === "REVOKED") return;
  const wasActive = target.record.status === "ACTIVE";

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const record: LicenceRecord = { ...target.record, status: "REVOKED", revokedAt: new Date().toISOString(), revokeReason: reason };
      await License.updateOne({ _id: target.row._id }, { $set: { enc: encryptStored(record) } }, { session });
      if (wasActive) await Business.updateOne({ _id: businessId }, { $set: { subscriptionEndsAt: new Date(Date.now() - 1) } }, { session });
    });
  } finally {
    await session.endSession();
  }
  clearLicenceCache(businessId);
  await recordAudit({ businessId, userId: actor.userId, action: "CANCEL", module: "licence", documentType: "License", newValue: { licenceId, wasActive }, reason: reason || `Licence withdrawn by ${actor.label}` });
}

/**
 * The public Renew screen: nobody is signed in, so the company is found from the
 * registered email inside the key. Only a valid, signed key for that company
 * activates (see activateLicence); every other case gets the same plain answer.
 */
export async function renewWithKey(keyText: string) {
  const payload = readLicenceKey(keyText);
  const rows = await Business.find({ email: payload.company.email.toLowerCase() }, { _id: 1, legalName: 1 }).lean<AnyDoc[]>();
  const business = rows.find((b) => String(b.legalName).trim().toLowerCase() === payload.company.name.trim().toLowerCase()) ?? rows[0];
  if (!business) throw AppError.conflict("This licence key was issued for a different company.", "LICENCE_COMPANY_MISMATCH");
  const result = await activateLicence(business._id, keyText, { userId: null, label: "Company (Renew screen)" });
  return { company: payload.company.name, validTo: result.licence.validTo, alreadyActive: result.alreadyActive };
}
