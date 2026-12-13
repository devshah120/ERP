"use client";

import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import "leaflet/dist/leaflet.css";
import { haversine } from "@/lib/geofence/geo";
import { GOOGLE_MAPS_KEY, addGoogleLayers } from "./googleTiles";

/*
 * The one map of the Geofencing screens, drawn by Leaflet. Leaflet only
 * draws; whether someone is inside is decided on the server.
 *
 * Base map: Google Maps (Map / Satellite) when NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
 * is set (see googleTiles.ts), else, or when Google refuses the key,
 * NEXT_PUBLIC_MAP_TILE_URL (default: the OpenStreetMap tile servers, which
 * allow light use with attribution). The attribution is always shown.
 */

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION || '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';
const TILE_MAX_ZOOM = Number(process.env.NEXT_PUBLIC_MAP_MAX_ZOOM || 19);
/**
 * Where the map opens when there is nothing to fit yet: NEXT_PUBLIC_MAP_CENTER
 * as "lat,lng" or "lat,lng,zoom" (zoom 16 when left out), else all of India.
 */
const DEFAULT_VIEW: [number, number, number] = (() => {
  const [lat, lng, zoom] = (process.env.NEXT_PUBLIC_MAP_CENTER || "").split(",").map((v) => Number(v.trim()));
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return [lat, lng, Number.isFinite(zoom) && zoom >= 1 && zoom <= 21 ? zoom : 16];
  return [22.5, 78.9, 5];
})();

export interface LatLngLite {
  lat: number;
  lng: number;
}

export interface MapFence {
  id: string;
  name: string;
  type: "CIRCLE" | "POLYGON";
  latitude: number;
  longitude: number;
  radius: number;
  polygon: LatLngLite[];
  status: string;
  purpose?: string;
  /** Small count shown in the label (people inside). */
  badge?: number;
}

export interface MapPerson {
  id: string;
  name: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  state: "INSIDE" | "OUTSIDE" | "UNKNOWN";
  health?: "LIVE" | "STALE" | "OFF" | "NEVER";
  detail?: string;
}

export interface MapTrail {
  points: (LatLngLite & { time?: string })[];
  events?: (LatLngLite & { eventType: "ENTRY" | "EXIT"; label: string })[];
}

export type EditShape = { type: "CIRCLE"; center: LatLngLite | null; radius: number } | { type: "POLYGON"; polygon: LatLngLite[] };

export interface GeoMapProps {
  fences?: MapFence[];
  people?: MapPerson[];
  trail?: MapTrail | null;
  /** Draw / edit one shape. */
  editor?: { shape: EditShape; onChange: (shape: EditShape) => void } | null;
  /** Fences drawn faintly behind the one being edited. */
  height?: number | string;
  selectedFenceId?: string | null;
  selectedPersonId?: string | null;
  onFenceClick?: (id: string) => void;
  onPersonClick?: (id: string) => void;
  /** Change it to fit the map to everything again. */
  fitKey?: string | number;
  /** Fly to a point (search result, picked person). */
  focus?: (LatLngLite & { zoom?: number; key: number }) | null;
  className?: string;
}

function token(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function palette() {
  return {
    accent: token("--accent", "#0a7bbf"),
    danger: token("--danger-solid", "#dc2626"),
    success: token("--success-solid", "#16a34a"),
    warning: token("--warning-solid", "#d97706"),
    muted: token("--text-tertiary", "#94a3b8"),
    text: token("--text", "#111827"),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function radiusLabel(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10_000 ? 1 : 2)} km` : `${Math.round(m)} m`;
}

export default function GeoMap({ fences = [], people = [], trail = null, editor = null, height = 420, selectedFenceId, selectedPersonId, onFenceClick, onPersonClick, fitKey, focus, className = "" }: GeoMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layers = useRef<{ fences?: Leaflet.LayerGroup; people?: Leaflet.LayerGroup; trail?: Leaflet.LayerGroup; editor?: Leaflet.LayerGroup }>({});
  const [ready, setReady] = useState(false);
  const fitted = useRef<string | number | undefined>(undefined);
  // Latest callbacks without re-binding Leaflet handlers.
  const cb = useRef({ onFenceClick, onPersonClick, editor });
  useEffect(() => {
    cb.current = { onFenceClick, onPersonClick, editor };
  });

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const mod = await import("leaflet");
      const lib = (mod as unknown as { default?: typeof Leaflet }).default ?? (mod as unknown as typeof Leaflet);
      if (cancelled || !el.current || map.current) return;
      L.current = lib;
      const m = lib.map(el.current, { zoomControl: true, attributionControl: true, worldCopyJump: true }).setView([DEFAULT_VIEW[0], DEFAULT_VIEW[1]], DEFAULT_VIEW[2]);
      // Only the map data's credit is shown (Google's or OpenStreetMap's), not Leaflet's own link.
      m.attributionControl.setPrefix(false);
      const osm = () => lib.tileLayer(TILE_URL, { maxZoom: TILE_MAX_ZOOM, attribution: TILE_ATTRIBUTION, crossOrigin: true }).addTo(m);
      if (GOOGLE_MAPS_KEY)
        addGoogleLayers(lib, m, () => map.current === m).catch((err) => {
          console.warn("Google Maps unavailable, showing OpenStreetMap instead.", err);
          if (map.current === m) osm();
        });
      else osm();
      lib.control.scale({ imperial: false }).addTo(m);
      layers.current = { fences: lib.layerGroup().addTo(m), trail: lib.layerGroup().addTo(m), people: lib.layerGroup().addTo(m), editor: lib.layerGroup().addTo(m) };
      m.on("click", (e: Leaflet.LeafletMouseEvent) => {
        const ed = cb.current.editor;
        if (!ed) return;
        const p = { lat: Number(e.latlng.lat.toFixed(7)), lng: Number(e.latlng.lng.toFixed(7)) };
        if (ed.shape.type === "CIRCLE") ed.onChange({ ...ed.shape, center: p, radius: ed.shape.radius || 100 });
        else ed.onChange({ type: "POLYGON", polygon: [...ed.shape.polygon, p] });
      });
      map.current = m;
      // The container may have been laid out after the map read its size.
      setTimeout(() => m.invalidateSize(), 50);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // Keep the map sized to its box (sidebar collapse, split panes).
  useEffect(() => {
    if (!ready || !el.current) return;
    const ro = new ResizeObserver(() => map.current?.invalidateSize());
    ro.observe(el.current);
    return () => ro.disconnect();
  }, [ready]);

  // Fences.
  useEffect(() => {
    const lib = L.current;
    const group = layers.current.fences;
    if (!ready || !lib || !group) return;
    group.clearLayers();
    const c = palette();
    for (const f of fences) {
      const restricted = f.purpose === "RESTRICTED";
      const inactive = f.status !== "ACTIVE";
      const selected = f.id === selectedFenceId;
      const color = inactive ? c.muted : restricted ? c.danger : c.accent;
      const style: Leaflet.PathOptions = {
        color,
        weight: selected ? 3.5 : 2,
        opacity: editor ? 0.5 : 0.95,
        fillColor: color,
        fillOpacity: inactive ? 0.04 : selected ? 0.22 : 0.12,
        dashArray: inactive ? "6 6" : restricted ? "2 6" : undefined,
      };
      const shape =
        f.type === "CIRCLE" ? lib.circle([f.latitude, f.longitude], { ...style, radius: f.radius }) : f.polygon.length >= 3 ? lib.polygon(f.polygon.map((p) => [p.lat, p.lng] as [number, number]), style) : null;
      if (!shape) continue;
      const label = `<strong>${esc(f.name)}</strong>${f.badge ? ` <span class="gfMapBadge">${f.badge}</span>` : ""}`;
      shape.bindTooltip(label, { direction: "top", sticky: true, className: "gfMapTip" });
      shape.on("click", () => cb.current.onFenceClick?.(f.id));
      shape.addTo(group);
    }
  }, [ready, fences, selectedFenceId, editor]);

  // People.
  useEffect(() => {
    const lib = L.current;
    const group = layers.current.people;
    if (!ready || !lib || !group) return;
    group.clearLayers();
    const c = palette();
    for (const p of people) {
      const color = p.health === "OFF" || p.health === "STALE" || p.health === "NEVER" ? c.muted : p.state === "INSIDE" ? c.success : p.state === "OUTSIDE" ? c.warning : c.muted;
      if (p.accuracy && p.accuracy > 5 && p.accuracy < 2000) lib.circle([p.lat, p.lng], { radius: p.accuracy, color, weight: 1, opacity: 0.4, fillOpacity: 0.07, interactive: false }).addTo(group);
      const selected = p.id === selectedPersonId;
      const initials = p.name
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0] ?? "")
        .join("")
        .toUpperCase();
      const icon = lib.divIcon({
        className: "gfPinWrap",
        html: `<span class="gfPin" data-state="${p.state}" data-health="${p.health ?? ""}" data-selected="${selected}">${esc(initials)}</span>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      lib
        .marker([p.lat, p.lng], { icon, title: p.name, zIndexOffset: selected ? 1000 : 0, keyboard: true })
        .bindTooltip(`<strong>${esc(p.name)}</strong>${p.detail ? `<br/>${esc(p.detail)}` : ""}`, { direction: "top", offset: [0, -14], className: "gfMapTip" })
        .on("click", () => cb.current.onPersonClick?.(p.id))
        .addTo(group);
    }
  }, [ready, people, selectedPersonId]);

  // Trail.
  useEffect(() => {
    const lib = L.current;
    const group = layers.current.trail;
    if (!ready || !lib || !group) return;
    group.clearLayers();
    if (!trail || !trail.points.length) return;
    const c = palette();
    const pts = trail.points.map((p) => [p.lat, p.lng] as [number, number]);
    lib.polyline(pts, { color: c.accent, weight: 3, opacity: 0.8 }).addTo(group);
    trail.points.forEach((p, i) => {
      if (i % Math.max(1, Math.floor(trail.points.length / 40)) !== 0 && i !== trail.points.length - 1) return;
      lib.circleMarker([p.lat, p.lng], { radius: 3, color: c.accent, weight: 1, fillOpacity: 0.9 }).bindTooltip(p.time ?? "", { className: "gfMapTip" }).addTo(group);
    });
    for (const e of trail.events ?? []) {
      const icon = lib.divIcon({ className: "gfPinWrap", html: `<span class="gfEventPin" data-type="${e.eventType}">${e.eventType === "ENTRY" ? "IN" : "OUT"}</span>`, iconSize: [34, 20], iconAnchor: [17, 10] });
      lib.marker([e.lat, e.lng], { icon }).bindTooltip(esc(e.label), { className: "gfMapTip" }).addTo(group);
    }
  }, [ready, trail]);

  // Editor.
  useEffect(() => {
    const lib = L.current;
    const group = layers.current.editor;
    const m = map.current;
    if (!ready || !lib || !group || !m) return;
    group.clearLayers();
    if (!editor) {
      m.getContainer().style.cursor = "";
      return;
    }
    m.getContainer().style.cursor = "crosshair";
    const c = palette();
    const style: Leaflet.PathOptions = { color: c.accent, weight: 3, fillColor: c.accent, fillOpacity: 0.16 };
    const handle = (kind: string) => lib.divIcon({ className: "gfPinWrap", html: `<span class="gfHandle" data-kind="${kind}"></span>`, iconSize: [18, 18], iconAnchor: [9, 9] });
    const shape = editor.shape;

    if (shape.type === "CIRCLE") {
      if (!shape.center) return;
      const center = shape.center;
      const circle = lib.circle([center.lat, center.lng], { ...style, radius: shape.radius }).addTo(group);
      const label = () => circle.bindTooltip(radiusLabel(circle.getRadius()), { permanent: true, direction: "center", className: "gfRadiusTip" }).openTooltip();
      label();
      // Radius handle due east of the centre.
      const east = (lat: number, lng: number, r: number) => lib.latLng(lat, lng + (r / (6_371_008.8 * Math.cos((lat * Math.PI) / 180))) * (180 / Math.PI));
      const centreMarker = lib.marker([center.lat, center.lng], { icon: handle("centre"), draggable: true, title: "Drag to move the circle" }).addTo(group);
      const radiusMarker = lib.marker(east(center.lat, center.lng, shape.radius), { icon: handle("radius"), draggable: true, title: "Drag to resize" }).addTo(group);
      centreMarker.on("drag", () => {
        const p = centreMarker.getLatLng();
        circle.setLatLng(p);
        radiusMarker.setLatLng(east(p.lat, p.lng, circle.getRadius()));
      });
      centreMarker.on("dragend", () => {
        const p = centreMarker.getLatLng();
        cb.current.editor?.onChange({ type: "CIRCLE", center: { lat: Number(p.lat.toFixed(7)), lng: Number(p.lng.toFixed(7)) }, radius: Math.round(circle.getRadius()) });
      });
      radiusMarker.on("drag", () => {
        const r = Math.max(10, haversine({ lat: circle.getLatLng().lat, lng: circle.getLatLng().lng }, { lat: radiusMarker.getLatLng().lat, lng: radiusMarker.getLatLng().lng }));
        circle.setRadius(r);
        circle.setTooltipContent(radiusLabel(r));
      });
      radiusMarker.on("dragend", () => {
        const p = circle.getLatLng();
        cb.current.editor?.onChange({ type: "CIRCLE", center: { lat: Number(p.lat.toFixed(7)), lng: Number(p.lng.toFixed(7)) }, radius: Math.round(circle.getRadius()) });
      });
      return;
    }

    const pts = shape.polygon;
    if (!pts.length) return;
    const latlngs = pts.map((p) => [p.lat, p.lng] as [number, number]);
    const outline = pts.length >= 3 ? lib.polygon(latlngs, style).addTo(group) : lib.polyline(latlngs, { ...style, dashArray: "6 6" }).addTo(group);
    const emit = (next: LatLngLite[]) => cb.current.editor?.onChange({ type: "POLYGON", polygon: next.map((p) => ({ lat: Number(p.lat.toFixed(7)), lng: Number(p.lng.toFixed(7)) })) });
    pts.forEach((p, i) => {
      const vm = lib.marker([p.lat, p.lng], { icon: handle(i === 0 ? "first" : "vertex"), draggable: true, title: `Point ${i + 1}: drag to move, click to remove` }).addTo(group);
      vm.on("drag", () => {
        const next = latlngs.slice();
        next[i] = [vm.getLatLng().lat, vm.getLatLng().lng];
        outline.setLatLngs(next);
      });
      vm.on("dragend", () => emit(pts.map((q, j) => (j === i ? { lat: vm.getLatLng().lat, lng: vm.getLatLng().lng } : q))));
      vm.on("click", (ev: Leaflet.LeafletMouseEvent) => {
        lib.DomEvent.stopPropagation(ev);
        emit(pts.filter((_, j) => j !== i));
      });
    });
    // Midpoints: drag or click one to add a point on that edge.
    if (pts.length >= 2) {
      const edges = pts.length >= 3 ? pts.length : 1;
      for (let i = 0; i < edges; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
        const mm = lib.marker([mid.lat, mid.lng], { icon: handle("mid"), draggable: true, title: "Drag or click to add a point here", opacity: 0.85 }).addTo(group);
        const insert = (p: LatLngLite) => emit([...pts.slice(0, i + 1), p, ...pts.slice(i + 1)]);
        mm.on("dragend", () => insert({ lat: mm.getLatLng().lat, lng: mm.getLatLng().lng }));
        mm.on("click", (ev: Leaflet.LeafletMouseEvent) => {
          lib.DomEvent.stopPropagation(ev);
          insert(mid);
        });
      }
    }
  }, [ready, editor]);

  // Fit to what is shown when asked (first data, filter change).
  useEffect(() => {
    const lib = L.current;
    const m = map.current;
    if (!ready || !lib || !m) return;
    const key = fitKey ?? "init";
    if (fitted.current === key) return;
    const b = lib.latLngBounds([]);
    if (editor) {
      // Drawing: follow the shape being drawn only (the other fences are just
      // shown behind it); nothing placed yet = stay at the opening view.
      const s = editor.shape;
      if (s.type === "CIRCLE" && s.center) b.extend(lib.latLng(s.center.lat, s.center.lng).toBounds(s.radius * 2.4));
      if (s.type === "POLYGON") s.polygon.forEach((p) => b.extend([p.lat, p.lng]));
    } else {
      for (const f of fences) {
        if (f.type === "CIRCLE") b.extend(lib.latLng(f.latitude, f.longitude).toBounds(f.radius * 2));
        else f.polygon.forEach((p) => b.extend([p.lat, p.lng]));
      }
      for (const p of people) b.extend([p.lat, p.lng]);
      for (const p of trail?.points ?? []) b.extend([p.lat, p.lng]);
    }
    if (!b.isValid()) return;
    fitted.current = key;
    m.fitBounds(b, { padding: [36, 36], maxZoom: 17, animate: false });
  }, [ready, fitKey, fences, people, trail, editor]);

  useEffect(() => {
    if (!ready || !focus || !map.current) return;
    map.current.flyTo([focus.lat, focus.lng], focus.zoom ?? Math.max(map.current.getZoom(), 16), { duration: 0.6 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus key moves the map
  }, [ready, focus?.key]);

  return (
    <div className={`gfMap ${className}`} style={{ height }}>
      <div ref={el} className="gfMapCanvas" role="application" aria-label="Map" />
      {!ready && <div className="gfMapLoading">Loading map…</div>}
    </div>
  );
}
