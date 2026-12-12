import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { orgUsers } from "@/lib/platform/orgs";
import "@/models";

/** The workspace's logins: view only. The console never edits a customer's users. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.view");
  const { id } = await params;
  const items = await orgUsers(id);
  return ok({ items, total: items.length });
});
