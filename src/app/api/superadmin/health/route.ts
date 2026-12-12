import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { healthSnapshot } from "@/lib/platform/health";

/** Live readings of this server and its database (no credentials, no hostnames). */
export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "overview.view");
  return ok(await healthSnapshot());
});
