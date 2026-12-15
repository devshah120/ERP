"use client";

import { Suspense } from "react";
import LiveMonitor from "@/components/geofence/LiveMonitor";

export default function LiveMonitorPage() {
  return (
    <Suspense>
      <LiveMonitor />
    </Suspense>
  );
}
