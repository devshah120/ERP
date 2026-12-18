import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { buildExportResponse } from "@/lib/export/exporter";
import { screenColumns } from "@/lib/export/shared";
import { createVisitorPass, listVisitorPasses, readVisitorForm, visitorListSchema } from "@/lib/hr/visitors";

/** ?status=&query=&from=&to=&page=&pageSize=: the visitor register with today's counts; ?format=xlsx|csv downloads it. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.view");
  const sp = req.nextUrl.searchParams;
  const params = visitorListSchema.parse(Object.fromEntries(sp));
  const format = sp.get("format");
  if (format === "xlsx" || format === "csv") {
    const result = await listVisitorPasses(ctx, params, { columns: sp, all: true });
    return buildExportResponse(
      {
        title: "Visitor Register",
        filterNote: params.from || params.to ? `Check-in ${params.from ?? "…"} to ${params.to ?? "…"}` : undefined,
        // `view`: the column on screen, so the file has the columns chosen there.
        columns: screenColumns(
          [
            { key: "passNumber", label: "Pass no." },
            { key: "visitorName", label: "Visitor" },
            { key: "mobile", label: "Mobile", view: "visitorName" },
            { key: "idProofType", label: "ID proof", view: "visitorName" },
            { key: "idProofNumber", label: "ID proof no.", view: "visitorName" },
            { key: "city", label: "City", view: "visitorName" },
            { key: "state", label: "State", view: "visitorName" },
            { key: "fullAddress", label: "Address", view: "visitorName" },
            { key: "companyName", label: "Company" },
            { key: "vehicleNumber", label: "Vehicle no.", view: "companyName" },
            { key: "hostName", label: "Whom to meet", view: "host" },
            { key: "hostDepartment", label: "Department", view: "host" },
            { key: "purpose", label: "Purpose" },
            { key: "personCount", label: "Persons", type: "number" },
            { key: "checkInAt", label: "Check in", type: "datetime" },
            { key: "checkOutAt", label: "Check out", type: "datetime" },
            { key: "status", label: "Status" },
            { key: "decidedByName", label: "Decided by", view: "status" },
            { key: "decisionNote", label: "Note", view: "status" },
          ],
          sp
        ),
        rows: result.items,
      },
      format
    );
  }
  return ok(await listVisitorPasses(ctx, params, { columns: sp }));
});

/** multipart/form-data: `data` (JSON of the visitor) plus optional `photo` and `idProof` files. */
export const POST = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-visitors.create");
  const { input, photo, idProof } = await readVisitorForm(await req.formData());
  const pass = await createVisitorPass(ctx, input, { photo, idProof });
  return ok(pass, `${pass.passNumber} sent to ${pass.hostName} for approval`, 201);
});
