import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { listRoles, createRole } from "@/lib/platform/admins";
import { PLATFORM_PERMISSIONS } from "@/lib/platform/permissions";

export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "admins.view");
  return ok({ items: await listRoles(), catalog: PLATFORM_PERMISSIONS });
});

const schema = z.object({
  name: z.string().trim().min(2, "Name the role").max(80),
  description: z.string().trim().max(300).optional(),
  permissions: z.array(z.string()).max(200),
});

export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "roles.manage");
  return created(await createRole(ctx, schema.parse(await req.json())), "Role created");
});
