import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { activateLicence, effectiveLicence, licenceRecords, todayIst } from "@/lib/licence/service";
import { usageFor } from "@/lib/licence/limits";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import "@/models";

/** The workspace's licence: what it allows, what is used, and past licences (never the keys). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "settings-licence.view");
  const [licence, usage, records] = await Promise.all([effectiveLicence(ctx.businessId), usageFor(ctx.businessId), licenceRecords(ctx.businessId)]);
  const today = todayIst();
  const daysLeft = licence.validTo ? Math.round((Date.parse(`${licence.validTo}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
  return ok({
    source: licence.source,
    isTrial: licence.source === "KEY" && licence.type === "TRIAL",
    plan: licence.plan,
    products: licence.products,
    modules: licence.modules,
    limits: licence.limits,
    usage,
    validFrom: licence.validFrom,
    validTo: licence.validTo,
    daysLeft,
    expired: licence.expired,
    history: records
      .filter((r) => r.record.status !== "ISSUED")
      .map(({ record: r }) => ({ id: r.id, type: r.type, status: r.status, validFrom: r.validFrom, validTo: r.validTo, modules: r.modules, limits: r.limits, activatedAt: r.activatedAt, activatedBy: r.activatedBy })),
  });
});

const schema = z.object({ key: z.string().trim().min(20, "Paste the licence key").max(20000) });

/** The Owner (or whoever is granted it) enters a licence key to renew or upgrade. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "settings-licence.activate");
  enforceRateLimit(`licence-activate:${ctx.businessId}`, 10, 60_000);
  const { key } = schema.parse(await req.json().catch(() => ({})));
  const result = await activateLicence(ctx.businessId, key, { userId: ctx.userId, label: "Company owner" });
  return ok({ validTo: result.licence.validTo, alreadyActive: result.alreadyActive }, result.alreadyActive ? "This key is already active." : "Licence activated.");
});
