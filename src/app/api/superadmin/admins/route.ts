import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { listAdmins, createAdmin } from "@/lib/platform/admins";

export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "admins.view");
  return ok({ items: await listAdmins() });
});

const createSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  name: z.string().trim().min(2, "Enter their name").max(120),
  roleKey: z.string().trim().min(2).max(40),
  password: z.string().min(1).max(200),
});

export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "admins.manage");
  return created(await createAdmin(ctx, createSchema.parse(await req.json())), "Administrator added");
});
