import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform } from "@/lib/platform/auth";
import { executiveDashboard, resolveRange } from "@/lib/platform/dashboard";
import "@/models";

export const GET = withApiHandler(async (req: NextRequest) => {
  await requirePlatform(req, "overview.view");
  const sp = new URL(req.url).searchParams;
  const range = resolveRange(sp.get("range"), sp.get("from"), sp.get("to"));
  const data = await executiveDashboard(range);
  return ok({ range: { key: range.key, start: range.start, end: range.end }, ...data });
});
