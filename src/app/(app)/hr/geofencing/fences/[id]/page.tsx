"use client";

import { use } from "react";
import GeofenceDetail from "@/components/geofence/GeofenceDetail";

export default function GeofenceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <GeofenceDetail id={id} />;
}
