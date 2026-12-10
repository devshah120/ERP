import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { loadBusinessLogo, removeBusinessLogo, saveBusinessLogo } from "@/lib/business/logo";
import "@/models";

/** The workspace's logo image, for anyone signed in to it (payslips are seen by employees too). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  const logo = await loadBusinessLogo(ctx.businessId);
  if (!logo) throw AppError.notFound("No logo uploaded");
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      "Content-Type": logo.mimeType,
      "Content-Length": String(logo.bytes.length),
      "X-Content-Type-Options": "nosniff",
      // The URL changes with every upload (?v=…), so the browser may keep it.
      "Cache-Control": "private, max-age=86400",
    },
  });
});

/** multipart/form-data: file (PNG or JPG, up to 1 MB). Replaces the current logo. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "settings.edit");
  const form = await req.formData();
  return ok(await saveBusinessLogo(form.get("file"), ctx, getRequestMeta(req).ip), "Logo saved");
});

export const DELETE = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "settings.edit");
  await removeBusinessLogo(ctx, getRequestMeta(req).ip);
  return ok({ logoUrl: "" }, "Logo removed");
});
