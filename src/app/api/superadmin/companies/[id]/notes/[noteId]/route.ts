import { NextRequest } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { changeNote } from "@/lib/platform/orgs";

const schema = z.object({ pinned: z.boolean().optional(), delete: z.boolean().optional() });

export const PATCH = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, "orgs.edit");
  const { id, noteId } = await params;
  await changeNote(ctx, id, noteId, schema.parse(await req.json()));
  return ok(null, "Note updated");
});
