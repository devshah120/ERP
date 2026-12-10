import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { assignContractorStructure, contractorStructureAssignSchema, contractorStructureListSchema, contractorStructures } from "@/lib/hr/contractorStructures";

/** Contractors with the salary structure each is on, and the structures to choose from. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-contractor-salary-structure.view");
  return ok(await contractorStructures(ctx, contractorStructureListSchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
});

/** Puts the chosen contractors on a structure (or off one); goes through its approval scheme, if any. */
export const PUT = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-contractor-salary-structure.edit");
  return okOrHeld(await assignContractorStructure(ctx, contractorStructureAssignSchema.parse(await req.json())), "Salary structure assigned");
});
