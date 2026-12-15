"use client";

import { Suspense } from "react";
import EventsLog from "@/components/geofence/EventsLog";

export default function GeofenceEventsPage() {
  return (
    <Suspense>
      <EventsLog />
    </Suspense>
  );
}
