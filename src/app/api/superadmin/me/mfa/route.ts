import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { startMfaSetup, confirmMfaSetup, disableOwnMfa, regenerateRecoveryCodes } from "@/lib/platform/account";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(8) }),
  z.object({ action: z.literal("recovery-codes"), code: z.string().trim().min(6).max(8) }),
  z.object({ action: z.literal("disable"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(8) }),
]);

/** Two-step verification for the signed-in administrator. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, undefined, { allowPending: true });
  const input = schema.parse(await req.json());
  switch (input.action) {
    case "start":
      return ok(await startMfaSetup(ctx));
    case "confirm":
      return ok(await confirmMfaSetup(ctx, input.code), "Two-step verification is on");
    case "recovery-codes":
      return ok(await regenerateRecoveryCodes(ctx, input.code), "New recovery codes");
    case "disable":
      await disableOwnMfa(ctx, input.password, input.code);
      return ok(null, "Two-step verification is off");
  }
});
