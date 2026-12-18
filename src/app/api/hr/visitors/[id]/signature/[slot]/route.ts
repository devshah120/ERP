import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { getAuthContext } from "@/lib/auth/context";
import { AppError } from "@/lib/errors/AppError";
import "@/models";
import { readVisitorFile } from "@/lib/hr/visitors";
import { attachmentResponse } from "@/lib/hr/claimAttachment";

const SLOTS = { security: "SECURITY_SIGN", host: "HOST_SIGN" } as const;

/** /signature/security or /signature/host: the signature copied onto the pass (desk, or the pass's host). */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id, slot } = await params;
  const kind = SLOTS[slot as keyof typeof SLOTS];
  if (!kind) throw AppError.notFound("Signature not found");
  return attachmentResponse(await readVisitorFile(ctx, id, kind), false);
});
