import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { updateAdmin } from "@/lib/platform/admins";

const schema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    roleKey: z.string().trim().min(2).max(40).optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");

export const PATCH = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "admins.manage");
  const { id } = await params;
  await updateAdmin(ctx, id, schema.parse(await req.json()));
  return ok(null, "Administrator updated");
});
