import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import "@/models";
import { attendanceImportTemplate } from "@/lib/hr/attendanceImport";
import { importTarget } from "../params";

/** ?kind=daily&date= or ?kind=monthly&year=&month=[&format=csv]: the template for that day or month, Excel by default. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const { ctx, target } = importTarget(req, Object.fromEntries(req.nextUrl.searchParams));
  const csv = req.nextUrl.searchParams.get("format") === "csv";
  const t = await attendanceImportTemplate(ctx, target, csv ? "csv" : "xlsx");
  return new Response(new Uint8Array(t.buffer), {
    headers: { "Content-Type": t.contentType, "Content-Disposition": `attachment; filename="${t.filename}"` },
  });
});
