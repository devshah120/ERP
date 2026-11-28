import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { PayrollArrear } from "@/models/hr";
import { cancelArrear, ARREAR_MODULE } from "@/lib/hr/arrears";

/** Cancels a pending day or DA arrear; needs the edit right of that arrear's own sub-menu. */
export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = getAuthContext(req);
  const { id } = await params;
  const arrear = Types.ObjectId.isValid(id) ? await PayrollArrear.findOne({ _id: id, businessId: ctx.businessId }, { kind: 1 }).lean<{ kind: keyof typeof ARREAR_MODULE }>() : null;
  requirePermission(ctx, `${ARREAR_MODULE[arrear?.kind ?? "DAY"]}.edit`);
  return ok(await cancelArrear(ctx, id), "Arrear cancelled");
});
