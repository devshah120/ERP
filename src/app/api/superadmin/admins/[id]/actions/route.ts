import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { adminAction } from "@/lib/platform/admins";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reset-password"), password: z.string().min(1).max(200) }),
  z.object({ action: z.literal("reset-mfa") }),
  z.object({ action: z.literal("unlock") }),
  z.object({ action: z.literal("logout") }),
]);

/** Password reset, MFA reset, unlock and "end all sessions" for one administrator. */
export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const input = schema.parse(await req.json());
  const ctx = await requirePlatform(req, input.action === "logout" ? ["admins.manage", "security.manage"] : "admins.manage");
  const { id } = await params;
  const { message } = await adminAction(ctx, id, input);
  return ok(null, message);
});
