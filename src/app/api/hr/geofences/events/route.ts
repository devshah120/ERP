import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { getAuthContext, requirePermission } from "@/lib/auth/context";
import "@/models";
import { buildExportResponse } from "@/lib/export/exporter";
import { resolveFormat } from "@/lib/export/shared";
import { GeofenceEvent } from "@/models/geofence";
import { AppError } from "@/lib/errors/AppError";
import { eventFilter, eventRows, eventsSchema, listEvents } from "@/lib/geofence/monitor";
import { businessTimeZone } from "@/lib/geofence/common";

/** Entry / exit log with filters (?format=xlsx|csv downloads the filtered list). */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = getAuthContext(req);
  requirePermission(ctx, "hr-geofence-events.view");
  const raw = Object.fromEntries(req.nextUrl.searchParams);
  const params = eventsSchema.parse(raw);
  if (!raw.format) return ok(await listEvents(ctx, params));
  const tz = await businessTimeZone(ctx.businessId);
  const { filter, range } = await eventFilter(ctx, params, tz);
  const total = await GeofenceEvent.countDocuments(filter);
  if (total > 50_000) throw AppError.badRequest("More than 50,000 events: choose a shorter period to export.", "EXPORT_TOO_LARGE");
  const rows = await eventRows(ctx.businessId, await GeofenceEvent.find(filter).sort({ occurredAt: -1 }).lean(), tz);
  return buildExportResponse(
    {
      title: "Geofence Events",
      filterNote: `${range.fromDay} to ${range.toDay}`,
      columns: [
        { key: "day", label: "Date", type: "date" },
        { key: "time", label: "Time" },
        { key: "eventType", label: "Event" },
        { key: "employeeCode", label: "Code" },
        { key: "employeeName", label: "Employee" },
        { key: "department", label: "Department" },
        { key: "geofenceCode", label: "Geofence code" },
        { key: "geofenceName", label: "Geofence" },
        { key: "branchName", label: "Branch" },
        { key: "latitude", label: "Latitude", type: "number" },
        { key: "longitude", label: "Longitude", type: "number" },
        { key: "accuracy", label: "Accuracy (m)", type: "number" },
        { key: "receivedTime", label: "Received" },
        { key: "note", label: "Note" },
      ],
      rows: rows.map((r) => ({ ...r, eventType: r.eventType === "ENTRY" ? "Entry" : "Exit", note: [r.initial ? "Tracking started inside" : "", r.delayed ? "Sent late (offline)" : "", r.withinSchedule ? "" : "Outside working hours"].filter(Boolean).join("; ") })),
    },
    resolveFormat(raw.format)
  );
});
