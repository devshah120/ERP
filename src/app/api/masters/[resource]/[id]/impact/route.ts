import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { AppError } from "@/lib/errors/AppError";
import { getResource } from "@/lib/resources/registry";
import { impactHandler } from "@/lib/resources/handlers";
import "@/models";

/** What deleting this record would affect, for the confirmation dialog. */
export const GET = withApiHandler(async (req: NextRequest, { params }) => {
  const { resource, id } = await params;
  const def = getResource(resource);
  if (!def) throw AppError.notFound("Unknown resource");

  return impactHandler(def)(req, id);
});
