import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok, created } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { listNotes, addNote } from "@/lib/platform/orgs";

export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.view");
  const { id } = await params;
  return ok({ items: await listNotes(id) });
});

const schema = z.object({ body: z.string().trim().min(1, "Write the note").max(4000), pinned: z.boolean().optional() });

export const POST = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "orgs.edit");
  const { id } = await params;
  const input = schema.parse(await req.json());
  return created(await addNote(ctx, id, input.body, input.pinned), "Note added");
});
