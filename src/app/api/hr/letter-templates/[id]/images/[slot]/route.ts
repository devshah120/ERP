import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { getAuthContext, requireAnyPermission } from "@/lib/auth/context";
import "@/models";
import { isLetterImageSlot, readTemplateImage, saveTemplateImage, removeTemplateImage } from "@/lib/hr/letters";

/** A letter template's header, stamp, footer or signature image. */
async function target(params: Promise<Record<string, string>>) {
  const { id, slot } = await params;
  if (!isLetterImageSlot(slot)) throw AppError.notFound("Unknown image");
  return { id, slot };
}

/** Whoever designs, generates or reprints letters sees the images; the URL carries ?v=<upload time>. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-letter-templates.view", "hr-letter-generation.view", "hr-letters.view"]);
  const { id, slot } = await target(params);
  const image = await readTemplateImage(ctx, id, slot);
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(image.data.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=86400",
    },
  });
});

/** multipart/form-data: file (JPG or PNG, up to 2 MB). Edit rights, or create rights on a template the caller just added (checked in the service). */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-letter-templates.edit", "hr-letter-templates.create"]);
  const { id, slot } = await target(params);
  const form = await req.formData();
  return ok(await saveTemplateImage(ctx, id, slot, form.get("file")), "Image saved");
});

export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requireAnyPermission(ctx, ["hr-letter-templates.edit", "hr-letter-templates.create"]);
  const { id, slot } = await target(params);
  return ok(await removeTemplateImage(ctx, id, slot), "Image removed");
});
