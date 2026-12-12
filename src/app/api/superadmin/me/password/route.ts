import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { changeOwnPassword } from "@/lib/platform/account";

const schema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) });

export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, undefined, { allowPending: true });
  const input = schema.parse(await req.json());
  return ok(await changeOwnPassword(ctx, input.currentPassword, input.newPassword), "Password changed");
});
