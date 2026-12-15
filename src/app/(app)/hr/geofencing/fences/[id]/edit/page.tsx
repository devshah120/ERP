"use client";

import { use } from "react";
import GeofenceForm from "@/components/geofence/GeofenceForm";

export default function EditGeofencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <GeofenceForm id={id} />;
}
