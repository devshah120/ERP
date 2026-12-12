import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { updateOrgProfile } from "@/lib/platform/orgs";

const schema = z.object({
  tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
  accountManagerId: z.string().nullable().optional(),
});

/** Internal tags and account manager: never shown to the workspace. */
export const PUT = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "orgs.edit");
  const { id } = await params;
  await updateOrgProfile(ctx, id, schema.parse(await req.json()));
  return ok(null, "Saved");
});
