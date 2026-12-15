import { NextRequest } from "next/server";
import { z } from "zod";
import { optionalPhoneSchema } from "@/lib/validation/phone";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { isPasswordStrongEnough } from "@/lib/auth/password";
import { gstinSchema } from "@/lib/validation/gstin";
import { provisionWorkspace } from "@/lib/services/provisioningService";
import { PRODUCTS } from "@/lib/products";
import { requirePlatform } from "@/lib/platform/auth";
import { recordPlatformAudit } from "@/lib/platform/audit";
import { pageParams } from "@/lib/platform/query";
import { orgListFilter, orgSort, orgCounts, decorateOrgs, endOfDay } from "@/lib/platform/orgs";
import { Business } from "@/models/Business";
import { PlatformOrgProfile } from "@/models/platform";
import "@/models";

/** Organizations, paged and filtered on the server, with the counts behind the filter chips. */
export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "orgs.view");
  const sp = new URL(req.url).searchParams;
  const { page, limit, skip } = pageParams(sp, 25);
  const filter = await orgListFilter(sp);
  const [rows, total, counts, plans, countries, tags] = await Promise.all([
    Business.find(filter).sort(orgSort(sp)).skip(skip).limit(limit).lean(),
    Business.countDocuments(filter),
    orgCounts(),
    Business.distinct("plan"),
    Business.distinct("country"),
    PlatformOrgProfile.distinct("tags"),
  ]);
  return ok({
    items: await decorateOrgs(rows),
    total,
    page,
    limit,
    counts,
    facets: { plans: plans.filter(Boolean).sort(), countries: countries.filter(Boolean).sort(), tags: tags.sort() },
  });
});

const createSchema = z.object({
  legalName: z.string().trim().min(2, "Enter the company name").max(200),
  tradeName: z.string().trim().max(200).optional().or(z.literal("")),
  ownerName: z.string().trim().min(2, "Enter the owner's name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  phone: optionalPhoneSchema(),
  password: z
    .string()
    .min(8, "At least 8 characters")
    .refine(isPasswordStrongEnough, "Include an uppercase letter, lowercase letter, digit and symbol"),
  country: z.string().trim().min(2).max(100).default("India"),
  state: z.string().trim().max(100).optional().or(z.literal("")),
  city: z.string().trim().max(100).optional().or(z.literal("")),
  address: z.string().trim().max(300).optional().or(z.literal("")),
  gstin: gstinSchema,
  currency: z.string().trim().toUpperCase().length(3).default("INR"),
  timeZone: z.string().trim().min(1).default("Asia/Kolkata"),
  financialYearStartMonth: z.coerce.number().int().min(1).max(12).default(4),
  products: z.array(z.enum(PRODUCTS)).min(1, "Choose at least one product"),
  plan: z.string().trim().min(1).max(40).default("STARTER"),
  maxEmployees: z.coerce.number().int().min(1).max(100000).nullable().optional(),
  subscriptionEndsAt: z.string().trim().optional().or(z.literal("")),
});

/** The product owner creates and sells a workspace: active at once, owner login ready to hand over. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "orgs.create");
  const input = createSchema.parse(await req.json());
  const result = await provisionWorkspace({
    legalName: input.legalName,
    tradeName: input.tradeName || undefined,
    ownerName: input.ownerName,
    email: input.email,
    phone: input.phone || undefined,
    password: input.password,
    country: input.country,
    state: input.state || undefined,
    city: input.city || undefined,
    address: input.address || undefined,
    gstin: input.gstin || undefined,
    currency: input.currency,
    timeZone: input.timeZone,
    financialYearStartMonth: input.financialYearStartMonth,
    products: [...new Set(input.products)],
    plan: input.plan,
    maxEmployees: input.maxEmployees ?? null,
    subscriptionEndsAt: input.subscriptionEndsAt ? endOfDay(input.subscriptionEndsAt) : null,
  });
  await recordPlatformAudit(ctx, {
    action: "org.created",
    targetType: "Business",
    targetId: result.businessId,
    targetLabel: input.legalName,
    businessId: result.businessId,
    after: { email: input.email, products: [...new Set(input.products)], plan: input.plan, maxEmployees: input.maxEmployees ?? null, subscriptionEndsAt: input.subscriptionEndsAt || null },
  });
  return created({ ...result, loginEmail: input.email }, "Workspace created");
});
