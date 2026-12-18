"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";

export interface Place {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  site: string;
  address: string;
}

/** Where a check-in / check-out was made: work site, readable address and a map link. */
export default function PunchPlace({ recordId, which, place, selfPunch }: { recordId?: string; which: "in" | "out"; place?: Place | null; selfPunch: boolean }) {
  const [found, setFound] = useState<string | null>(null);
  const missing = Boolean(place && !place.address && recordId);

  useEffect(() => {
    if (!missing) return;
    let live = true;
    apiFetch<{ address: string }>(`/api/hr/attendance/punch-address?id=${recordId}&which=${which}`, undefined, { background: true })
      .then((r) => live && setFound(r.address))
      .catch(() => live && setFound(""));
    return () => {
      live = false;
    };
  }, [missing, recordId, which]);

  if (!place) return selfPunch ? <div className="hrMuted">No location</div> : null;
  const coords = `${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}`;
  const address = place.address || found || (missing && found === null ? "Finding address…" : coords);
  return (
    <div className="hrMuted" style={{ maxWidth: "16rem", whiteSpace: "normal" }}>
      {place.site && <strong>{place.site} · </strong>}
      {address}{" "}
      <a href={`https://www.google.com/maps?q=${place.latitude},${place.longitude}`} target="_blank" rel="noreferrer" title={place.accuracy == null ? undefined : `Accurate to about ${Math.round(place.accuracy)} m`}>
        Map
      </a>
    </div>
  );
}
