import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { PRODUCTS, type Product } from "@/lib/products";
import { LICENCE_MODULES, type LicenceModule } from "@/lib/licence/modules";
import { addDays, activateLicence, effectiveLicence, issueLicence, licenceRecords, todayIst, type Actor, type LicenceRecord } from "@/lib/licence/service";
import { isPasswordStrongEnough } from "@/lib/auth/password";
import { provisionWorkspace } from "@/lib/services/provisioningService";
import { Business } from "@/models/Business";

/**
 * Free trials: a company the Super Admin lets a prospect try for a short time.
 * A trial is an ordinary licence key of type TRIAL, so expiry, seat limits,
 * module gating and the Renew screen work exactly as for a paid key. Only the
 * Super Admin makes trials (and extends them); a paid key replaces the trial.
 */

export const TRIAL_DEFAULTS = {
  days: 7,
  employees: 20,
  contractors: 2,
  contractWorkers: 10,
  /** How many times one trial may be extended. */
  maxExtensions: 2,
  /** Longest first trial and longest single extension, in days. */
  maxDays: 60,
  maxExtensionDays: 30,
} as const;

/** A trial always has seat limits: "no limit" is for paid licences only. */
const limit = z.number().int().min(0).max(1_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-mm-dd");

export const startTrialSchema = z
  .object({
    legalName: z.string().trim().min(2, "Enter the company name").max(200),
    ownerName: z.string().trim().min(2, "Enter the owner's name").max(120),
    email: z.string().trim().toLowerCase().email("Enter a valid email"),
    phone: z.string().trim().max(20).optional().or(z.literal("")),
    password: z.string().min(8, "At least 8 characters").refine(isPasswordStrongEnough, "Include an uppercase letter, lowercase letter, digit and symbol"),
    products: z.array(z.enum(PRODUCTS)).min(1, "Choose at least one product"),
    /** Unticked = every module; ticked = only the modules listed (dependencies are added). */
    moduleWise: z.boolean().default(false),
    modules: z.array(z.enum(LICENCE_MODULES)).default([]),
    limits: z
      .object({
        employees: limit.default(TRIAL_DEFAULTS.employees),
        contractors: limit.default(TRIAL_DEFAULTS.contractors),
        contractWorkers: limit.default(TRIAL_DEFAULTS.contractWorkers),
      })
      .default({ employees: TRIAL_DEFAULTS.employees, contractors: TRIAL_DEFAULTS.contractors, contractWorkers: TRIAL_DEFAULTS.contractWorkers }),
    /** Last trial day; or `days` counted from today (today included). */
    validTo: day.optional(),
    days: z.number().int().min(2).max(TRIAL_DEFAULTS.maxDays).optional(),
    notes: z.string().trim().max(500).default(""),
  })
  .superRefine((v, ctx) => {
    if (v.products.includes("HRMS") && v.moduleWise && v.modules.length === 0) {
      ctx.addIssue({ code: "custom", path: ["modules"], message: "Choose at least one HRMS module" });
    }
  });
export type StartTrialInput = z.infer<typeof startTrialSchema>;

/** Where a company stands: on a trial or not, and how many extensions are left. */
export async function trialState(businessId: Types.ObjectId | string) {
  const [licence, records] = await Promise.all([effectiveLicence(businessId), licenceRecords(businessId)]);
  const applied = records.map((r) => r.record).filter((r) => r.type === "TRIAL" && (r.status === "ACTIVE" || r.status === "SUPERSEDED"));
  const extensionsUsed = Math.max(0, applied.length - 1);
  return {
    isTrial: licence.source === "KEY" && licence.type === "TRIAL",
    extensionsUsed,
    extensionsLeft: Math.max(0, TRIAL_DEFAULTS.maxExtensions - extensionsUsed),
    maxExtensions: TRIAL_DEFAULTS.maxExtensions,
  };
}

/**
 * Creates the workspace and its trial key in one step. Everything is checked
 * before the workspace exists; if the key still can't be applied the workspace
 * is closed rather than left running without limits.
 */
export async function startTrial(input: StartTrialInput, actor: Actor, opts: { today?: string } = {}) {
  const today = opts.today ?? todayIst();
  const validTo = input.validTo ?? addDays(today, (input.days ?? TRIAL_DEFAULTS.days) - 1);
  if (validTo <= today) throw AppError.badRequest("The trial must end after today.", "TRIAL_DATES");
  if (validTo > addDays(today, TRIAL_DEFAULTS.maxDays - 1)) {
    throw AppError.badRequest(`A trial can run for at most ${TRIAL_DEFAULTS.maxDays} days. Longer use needs a paid key.`, "TRIAL_TOO_LONG");
  }
  const taken = await Business.exists({ email: input.email });
  if (taken) throw AppError.conflict("A company is already registered with this email. One trial per company.", "TRIAL_ALREADY_EXISTS");

  const products: Product[] = [...new Set(input.products)];
  const created = await provisionWorkspace({
    legalName: input.legalName,
    ownerName: input.ownerName,
    email: input.email,
    phone: input.phone || undefined,
    password: input.password,
    country: "India",
    currency: "INR",
    timeZone: "Asia/Kolkata",
    financialYearStartMonth: 4,
    products,
    plan: "TRIAL",
    maxEmployees: null,
    subscriptionEndsAt: null,
  });
  const businessId = new Types.ObjectId(created.businessId);
  try {
    const issued = await issueLicence(
      {
        businessId: created.businessId,
        deployment: "HOSTED",
        type: "TRIAL",
        plan: "TRIAL",
        products,
        modules: input.moduleWise ? input.modules : [...LICENCE_MODULES],
        limits: input.limits,
        validFrom: today,
        validTo,
        notes: input.notes,
      },
      actor.label,
    );
    await activateLicence(businessId, issued.key, actor);
    return { ...created, licenceId: issued.licenceId, key: issued.key, record: issued.record, validFrom: today, validTo };
  } catch (err) {
    await Business.updateOne({ _id: businessId }, { $set: { subscriptionEndsAt: new Date(Date.now() - 1) } });
    throw err;
  }
}

export const extendTrialSchema = z.object({
  /** New last day, or `days` of extra use counted from the day after the current end (or today if it already ended). */
  validTo: day.optional(),
  days: z.number().int().min(2).max(TRIAL_DEFAULTS.maxExtensionDays).optional(),
  limits: z.object({ employees: limit, contractors: limit, contractWorkers: limit }).optional(),
  notes: z.string().trim().max(500).default(""),
});
export type ExtendTrialInput = z.infer<typeof extendTrialSchema>;

/** Gives a trial more days (at most `maxExtensions` times), optionally with new limits. */
export async function extendTrial(businessId: Types.ObjectId, input: ExtendTrialInput, actor: Actor, opts: { today?: string } = {}) {
  const today = opts.today ?? todayIst();
  const [licence, state] = await Promise.all([effectiveLicence(businessId), trialState(businessId)]);
  if (!state.isTrial) throw AppError.conflict("This company is not on a free trial.", "NOT_A_TRIAL");
  if (state.extensionsLeft <= 0) {
    throw AppError.conflict(`This trial has already been extended ${TRIAL_DEFAULTS.maxExtensions} times. Ask the client to buy a licence.`, "TRIAL_EXTENSION_LIMIT");
  }

  const validFrom = licence.validTo && licence.validTo >= today ? addDays(licence.validTo, 1) : today;
  const validTo = input.validTo ?? addDays(validFrom, (input.days ?? 7) - 1);
  if (validTo <= validFrom) throw AppError.badRequest("The new end date must be after the current end date.", "TRIAL_DATES");
  if (validTo > addDays(validFrom, TRIAL_DEFAULTS.maxExtensionDays - 1)) {
    throw AppError.badRequest(`One extension can add at most ${TRIAL_DEFAULTS.maxExtensionDays} days.`, "TRIAL_TOO_LONG");
  }

  const issued = await issueLicence(
    {
      businessId: String(businessId),
      deployment: "HOSTED",
      type: "TRIAL",
      plan: "TRIAL",
      products: licence.products,
      modules: licence.modules as LicenceModule[],
      limits: input.limits ?? licence.limits,
      validFrom,
      validTo,
      notes: input.notes,
    },
    actor.label,
  );
  await activateLicence(businessId, issued.key, actor);
  return { licenceId: issued.licenceId, key: issued.key, record: issued.record as LicenceRecord, validFrom, validTo, extensionsLeft: state.extensionsLeft - 1 };
}
