import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { orgSecurity } from "@/lib/platform/orgs";
import "@/models";

/** Sign-in health of the workspace: failed sign-ins, locked logins, recent sign-in events. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  await requirePlatform(req, "orgs.security");
  const { id } = await params;
  return ok(await orgSecurity(id));
});
