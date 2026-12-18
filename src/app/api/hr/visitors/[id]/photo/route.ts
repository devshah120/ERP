import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { readVisitorFile, setVisitorFile } from "@/lib/hr/visitors";
import { attachmentResponse } from "@/lib/hr/claimAttachment";

/** The visitor's photo: the desk sees every one, a host their own visitors' (checked in readVisitorFile). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id } = await params;
  return attachmentResponse(await readVisitorFile(ctx, id, "PHOTO"), Boolean(req.nextUrl.searchParams.get("download")));
});

/** multipart/form-data: file. Adds or replaces the photo while the pass is open. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.create");
  const { id } = await params;
  return ok(await setVisitorFile(ctx, id, "PHOTO", (await req.formData()).get("file")), "Photo saved");
});
