import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { readVisitorFile, setVisitorFile } from "@/lib/hr/visitors";
import { attachmentResponse } from "@/lib/hr/claimAttachment";

/** The visitor's ID proof scan (desk only). ?download=1 saves it. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id } = await params;
  return attachmentResponse(await readVisitorFile(ctx, id, "ID_PROOF"), Boolean(req.nextUrl.searchParams.get("download")));
});

/** multipart/form-data: file. Adds or replaces the scan while the pass is open. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.create");
  const { id } = await params;
  return ok(await setVisitorFile(ctx, id, "ID_PROOF", (await req.formData()).get("file")), "ID proof saved");
});
