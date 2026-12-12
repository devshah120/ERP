import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { optionalPhoneSchema } from "@/lib/validation/phone";
import { gstinSchema } from "@/lib/validation/gstin";
import { PRODUCTS } from "@/lib/products";
import { requirePlatform } from "@/lib/platform/auth";
import { getOrganization, updateOrganization } from "@/lib/platform/orgs";
import "@/models";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.view");
  const { id } = await params;
  return ok(await getOrganization(id));
});

const ymd = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");

const patchSchema = z.union([
  z.object({
    details: z
      .object({
        legalName: z.string().trim().min(2, "Enter the company name").max(200).optional(),
        tradeName: z.string().trim().min(1).max(200).optional(),
        businessType: z.string().trim().min(1).max(80).optional(),
        email: z.string().trim().toLowerCase().email("Enter a valid email").optional(),
        phone: optionalPhoneSchema(),
        country: z.string().trim().min(2).max(100).optional(),
        state: z.string().trim().max(100).optional(),
        city: z.string().trim().max(100).optional(),
        address: z.string().trim().max(300).optional(),
        gstin: gstinSchema,
        registrationNumber: z.string().trim().max(60).optional().or(z.literal("")),
      })
      .strict(),
  }),
  z.object({
    subscription: z
      .object({
        products: z.array(z.enum(PRODUCTS)).min(1, "Keep at least one product").optional(),
        plan: z.string().trim().min(1).max(40).optional(),
        maxEmployees: z.coerce.number().int().min(1).max(100000).nullable().optional(),
        subscriptionEndsAt: ymd.nullable().optional(),
        trialDays: z.coerce.number().int().min(1).max(365).optional(),
        extendDays: z.coerce.number().int().min(1).max(3660).optional(),
      })
      .strict(),
  }),
  z.object({
    status: z.object({ status: z.enum(["ACTIVE", "SUSPENDED"]), reason: z.string().trim().max(500).optional() }),
  }),
]);

/** One kind of change per call, each behind its own permission: details, subscription or status. */
export const PATCH = withApiHandler(async (req: NextRequest, { params }) => {
  const input = patchSchema.parse(await req.json());
  const permission = "details" in input ? "orgs.edit" : "subscription" in input ? "orgs.subscription" : "orgs.suspend";
  const ctx = await requirePlatform(req, permission);
  const { id } = await params;
  return ok(await updateOrganization(ctx, id, input), "Organization updated");
});
