import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { updateRole, deleteRole } from "@/lib/platform/admins";

const schema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  permissions: z.array(z.string()).max(200).optional(),
});

export const PATCH = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "roles.manage");
  const { key } = await params;
  await updateRole(ctx, key.toUpperCase(), schema.parse(await req.json()));
  return ok(null, "Role saved");
});

export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "roles.manage");
  const { key } = await params;
  await deleteRole(ctx, key.toUpperCase());
  return ok(null, "Role deleted");
});
