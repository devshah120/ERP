import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext } from "@/lib/auth/context";
import "@/models";
import { mySignatureInfo, readMySignature, removeMySignature, saveMySignature } from "@/lib/auth/signature";
import { attachmentResponse } from "@/lib/hr/claimAttachment";

/** The signed-in user's own signature: ?info=1 says whether there is one, otherwise the image. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  if (req.nextUrl.searchParams.get("info")) return ok(await mySignatureInfo(ctx));
  return attachmentResponse(await readMySignature(ctx), false);
});

/** multipart/form-data: file (PNG drawn on the screen, or an uploaded JPG / PNG). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  return ok(await saveMySignature(ctx, (await req.formData()).get("file")), "Signature saved");
});

export const DELETE = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  return ok(await removeMySignature(ctx), "Signature removed");
});
