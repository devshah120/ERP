import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { okOrHeld } from "@/lib/approvals/http";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { labourIncentive, postLabourIncentive, labourIncentiveQuery, labourIncentivePostSchema } from "@/lib/hr/labourIncentive";
import { buildExportResponse } from "@/lib/export/exporter";
import { screenColumns } from "@/lib/export/shared";

/** ?matrixId=&year=&month=[&payYear=&payMonth=&contractorId=]: each worker's days and extra wages; ?format=xlsx|csv downloads it. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-incentive.view");
  const sp = req.nextUrl.searchParams;
  const get = (k: string) => sp.get(k) || undefined;
  const result = await labourIncentive(
    ctx,
    labourIncentiveQuery.parse({ matrixId: get("matrixId") ?? "", year: get("year"), month: get("month"), payYear: get("payYear"), payMonth: get("payMonth"), contractorId: get("contractorId") })
  );

  const format = sp.get("format");
  if (format === "xlsx" || format === "csv") {
    return buildExportResponse(
      {
        title: `Labour Incentive ${result.period.label}`,
        filterNote: `${result.matrix.name}: ${result.matrix.slabs.map((s) => `${s.minValue}${result.matrix.basis === "PERCENT" ? "%" : " days"} → ${s.incentiveDays} day(s)' wages`).join(", ")}. Paid with ${result.payout.label} wages.`,
        // `view`: the column on screen, so the file has the columns chosen there.
        columns: screenColumns(
          [
          { key: "contractor", label: "Contractor" },
          { key: "workerCode", label: "Worker code", view: "worker" },
          { key: "name", label: "Worker", view: "worker" },
          { key: "presentDays", label: "Present", type: "number" },
          { key: "halfDays", label: "Half days", type: "number" },
          { key: "weeklyOffs", label: "Weekly offs", type: "number" },
          { key: "holidays", label: "Holidays", type: "number" },
          { key: "daysCounted", label: "Days counted", type: "number" },
          { key: "incentiveDays", label: "Incentive days", type: "number" },
          { key: "dayWage", label: "Day wage", type: "money" },
          { key: "amount", label: "Incentive", type: "money" },
          { key: "postedAmount", label: "In wages", type: "money", view: "posted" },
          { key: "postedIn", label: "Wages month", view: "posted" },
          ],
          sp
        ),
        rows: result.rows.map((r) => ({ ...r, postedAmount: r.posted?.amount ?? "", postedIn: r.posted?.label ?? "" })),
        totals: { amount: result.totals.amount, postedAmount: result.totals.posted },
      },
      format
    );
  }
  return ok(result);
});

/** Adds the incentive to the chosen month's labour wages, or removes it ({ remove: true }). */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-labour-incentive.process");
  const result = await postLabourIncentive(ctx, labourIncentivePostSchema.parse(await req.json()));
  return okOrHeld(result, (r) => (r.added > 0 ? `Incentive added to ${r.payout} wages for ${r.added} worker(s)` : `Incentive removed for ${r.removed} worker(s)`));
});
