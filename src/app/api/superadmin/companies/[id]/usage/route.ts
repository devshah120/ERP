import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { orgUsage } from "@/lib/platform/orgs";
import "@/models";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.view");
  const { id } = await params;
  return ok(await orgUsage(id));
});
