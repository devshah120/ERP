"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";

/** Client-side shapes of the geofencing API (src/lib/geofence/*). */

export interface LatLngLite {
  lat: number;
  lng: number;
}

export interface Schedule {
  days: number[];
  start: string;
  end: string;
}

export interface NotifyConfig {
  onEntry: boolean;
  onExit: boolean;
  employee: boolean;
  manager: boolean;
  userIds: string[];
  outsideAfterMinutes: number;
}

export interface GeofenceRow {
  id: string;
  code: string;
  name: string;
  description: string;
  type: "CIRCLE" | "POLYGON";
  purpose: "WORKPLACE" | "RESTRICTED";
  latitude: number;
  longitude: number;
  radius: number;
  polygon: LatLngLite[];
  address: string;
  branchId: string | null;
  branchName?: string;
  status: "ACTIVE" | "INACTIVE";
  entryEnabled: boolean;
  exitEnabled: boolean;
  schedule: Schedule | null;
  notify: NotifyConfig;
  createdAt: string;
  updatedAt: string;
  assignedCount?: number;
  insideCount?: number;
  notifyUsers?: { id: string; name: string }[];
  createdByName?: string;
}

export interface EventRow {
  id: string;
  eventType: "ENTRY" | "EXIT";
  occurredAt: string;
  day: string;
  time: string;
  receivedTime: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  geofenceId: string;
  geofenceCode: string;
  geofenceName: string;
  purpose: string;
  branchName: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  distance: number | null;
  delayed: boolean;
  initial: boolean;
  withinSchedule: boolean;
  clockSkewMinutes: number;
}

export interface Options {
  branches: { id: string; name: string }[];
  employees: { id: string; code: string; name: string; department: string; branchId: string | null; hasLogin: boolean }[];
  users: { id: string; name: string; email: string }[];
}

export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function scheduleText(s: Schedule | null | undefined): string {
  if (!s || !s.days.length) return "Always";
  const days = [...s.days].sort((a, b) => a - b);
  const run = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  const dayText = days.length === 7 ? "Every day" : run ? `${DAY_SHORT[days[0]]}–${DAY_SHORT[days[days.length - 1]]}` : days.map((d) => DAY_SHORT[d]).join(", ");
  return `${dayText} · ${s.start}–${s.end}`;
}

export function distanceText(m: number | null | undefined): string {
  if (m == null || !Number.isFinite(m)) return "—";
  const a = Math.abs(m);
  const t = a >= 1000 ? `${(a / 1000).toFixed(a >= 10_000 ? 0 : 1)} km` : `${Math.round(a)} m`;
  return m <= 0 ? `${t} inside` : `${t} away`;
}

export function sizeText(g: Pick<GeofenceRow, "type" | "radius" | "polygon">): string {
  if (g.type === "CIRCLE") return g.radius >= 1000 ? `${(g.radius / 1000).toFixed(2)} km radius` : `${g.radius} m radius`;
  return `${g.polygon.length} points`;
}

/** "12 Dec 2026, 14:05" in the browser's zone. */
export function dateTimeText(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function dayText(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "just now", "4 min ago", "3 h ago", "2 days ago". */
export function agoText(v: string | Date | null | undefined, now = Date.now()): string {
  if (!v) return "never";
  const ms = now - new Date(v).getTime();
  if (ms < 45_000) return "just now";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function StateBadge({ state }: { state: string }) {
  const label = state === "INSIDE" ? "Inside" : state === "OUTSIDE" ? "Outside" : "Not known yet";
  return (
    <span className="gfState" data-state={state}>
      <span className="gfDot" aria-hidden />
      {label}
    </span>
  );
}

export function HealthBadge({ health }: { health: string }) {
  const label = health === "LIVE" ? "Live" : health === "STALE" ? "No recent update" : health === "OFF" ? "Location off" : "Never connected";
  return (
    <span className="gfHealth" data-health={health}>
      <span className="gfDot" aria-hidden />
      {label}
    </span>
  );
}

export function EventBadge({ type }: { type: string }) {
  return (
    <span className="gfEvent" data-type={type}>
      {type === "ENTRY" ? "Entry" : "Exit"}
    </span>
  );
}

export function PurposeBadge({ purpose }: { purpose: string }) {
  return purpose === "RESTRICTED" ? <span className="badge badgeDanger">Restricted</span> : <span className="badge badgeInfo">Workplace</span>;
}

/** Branches, employees and users for the pickers, loaded once per screen. */
export function useGeofenceOptions(): Options | null {
  const [opts, setOpts] = useState<Options | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<Options>("/api/hr/geofences/options")
      .then((o) => !cancelled && setOpts(o))
      .catch(() => !cancelled && setOpts({ branches: [], employees: [], users: [] }));
    return () => {
      cancelled = true;
    };
  }, []);
  return opts;
}

export function toMapFence(g: GeofenceRow & { insideCount?: number }) {
  return { id: g.id, name: g.name, type: g.type, latitude: g.latitude, longitude: g.longitude, radius: g.radius, polygon: g.polygon, status: g.status, purpose: g.purpose, badge: g.insideCount };
}
