import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getRequestMeta } from "@/lib/http/requestMeta";
import { enforceRateLimit } from "@/lib/http/rateLimit";
import { renewWithKey } from "@/lib/licence/service";
import "@/models";

const schema = z.object({ key: z.string().trim().min(20, "Paste the licence key").max(20000) });

/** Public: a company whose licence ran out enters its renewal key here, without signing in. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const { ip } = getRequestMeta(req);
  enforceRateLimit(`licence-renew:${ip ?? "unknown"}`, 10, 60_000);
  const { key } = schema.parse(await req.json().catch(() => ({})));
  const result = await renewWithKey(key);
  return ok(result, "Licence renewed. You can sign in now.");
});
