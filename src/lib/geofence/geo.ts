/**
 * Geofence geometry, independent of any map library. Pure functions: the
 * server's detection, the API validation and the tests all use these, and
 * the Staffloom app carries the same formulas (lib/features/geofence/domain/geo.dart).
 *
 * Coordinates are WGS84 degrees, distances metres. Polygons are small (an
 * office, a site, a campus), so edges are measured on a local flat
 * projection around the point (error well under a metre at that size);
 * circles use the haversine great-circle distance.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface CircleShape {
  type: "CIRCLE";
  latitude: number;
  longitude: number;
  radius: number;
}

export interface PolygonShape {
  type: "POLYGON";
  polygon: LatLng[];
}

export type Shape = CircleShape | PolygonShape;

export interface BBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

/** Mean Earth radius (IUGG), metres. */
export const EARTH_RADIUS_M = 6_371_008.8;
export const MIN_RADIUS_M = 10;
export const MAX_RADIUS_M = 50_000;
export const MAX_POLYGON_POINTS = 200;
/** A polygon smaller than this (m²) can't be told apart from GPS noise. */
export const MIN_POLYGON_AREA_M2 = 50;

const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance between two points, metres (haversine). */
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Local east/north metres of `p` from `origin` (equirectangular). */
function project(origin: LatLng, p: LatLng): { x: number; y: number } {
  let dLng = p.lng - origin.lng;
  if (dLng > 180) dLng -= 360;
  if (dLng < -180) dLng += 360;
  return { x: rad(dLng) * Math.cos(rad(origin.lat)) * EARTH_RADIUS_M, y: rad(p.lat - origin.lat) * EARTH_RADIUS_M };
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Ray casting (even–odd rule). Points on an edge count as inside. */
export function pointInPolygon(p: LatLng, polygon: LatLng[]): boolean {
  if (polygon.length < 3) return false;
  const pts = polygon.map((q) => project(p, q));
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (segmentDistance(0, 0, a.x, a.y, b.x, b.y) < 1e-6) return true;
    if (a.y > 0 !== b.y > 0 && 0 < ((b.x - a.x) * (0 - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Metres from `p` to the nearest polygon edge (always ≥ 0). */
export function distanceToPolygonEdge(p: LatLng, polygon: LatLng[]): number {
  const pts = polygon.map((q) => project(p, q));
  let best = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) best = Math.min(best, segmentDistance(0, 0, pts[j].x, pts[j].y, pts[i].x, pts[i].y));
  return best;
}

/**
 * Signed distance to the boundary, metres: negative inside (how deep),
 * positive outside (how far). The one number the detector works from.
 */
export function signedDistance(shape: Shape, p: LatLng): number {
  if (shape.type === "CIRCLE") return haversine({ lat: shape.latitude, lng: shape.longitude }, p) - shape.radius;
  const d = distanceToPolygonEdge(p, shape.polygon);
  return pointInPolygon(p, shape.polygon) ? -d : d;
}

export function isInside(shape: Shape, p: LatLng): boolean {
  return signedDistance(shape, p) <= 0;
}

export function polygonBBox(polygon: LatLng[]): BBox {
  return {
    minLat: Math.min(...polygon.map((p) => p.lat)),
    maxLat: Math.max(...polygon.map((p) => p.lat)),
    minLng: Math.min(...polygon.map((p) => p.lng)),
    maxLng: Math.max(...polygon.map((p) => p.lng)),
  };
}

export function circleBBox(c: LatLng, radius: number): BBox {
  const dLat = (radius / EARTH_RADIUS_M) * (180 / Math.PI);
  const dLng = dLat / Math.max(0.01, Math.cos(rad(c.lat)));
  return { minLat: c.lat - dLat, maxLat: c.lat + dLat, minLng: c.lng - dLng, maxLng: c.lng + dLng };
}

export function shapeBBox(shape: Shape): BBox {
  return shape.type === "CIRCLE" ? circleBBox({ lat: shape.latitude, lng: shape.longitude }, shape.radius) : polygonBBox(shape.polygon);
}

/** Area (m²) and area-weighted centroid of a simple polygon. */
export function polygonAreaCentroid(polygon: LatLng[]): { area: number; centroid: LatLng } {
  const origin = polygon[0];
  const pts = polygon.map((q) => project(origin, q));
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const cross = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    a += cross;
    cx += (pts[j].x + pts[i].x) * cross;
    cy += (pts[j].y + pts[i].y) * cross;
  }
  a /= 2;
  if (Math.abs(a) < 1e-9) {
    const lat = polygon.reduce((s, p) => s + p.lat, 0) / polygon.length;
    const lng = polygon.reduce((s, p) => s + p.lng, 0) / polygon.length;
    return { area: 0, centroid: { lat, lng } };
  }
  cx /= 6 * a;
  cy /= 6 * a;
  const lat = origin.lat + (cy / EARTH_RADIUS_M) * (180 / Math.PI);
  const lng = origin.lng + (cx / (EARTH_RADIUS_M * Math.cos(rad(origin.lat)))) * (180 / Math.PI);
  return { area: Math.abs(a), centroid: { lat, lng } };
}

function segmentsCross(p1: LatLng, p2: LatLng, p3: LatLng, p4: LatLng, origin: LatLng): boolean {
  const a = project(origin, p1);
  const b = project(origin, p2);
  const c = project(origin, p3);
  const d = project(origin, p4);
  const o = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) => Math.sign((q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y));
  const o1 = o(a, b, c);
  const o2 = o(a, b, d);
  const o3 = o(c, d, a);
  const o4 = o(c, d, b);
  return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
}

/** Whether any two non-adjacent edges cross (a "bow-tie"). */
export function polygonSelfIntersects(polygon: LatLng[]): boolean {
  const n = polygon.length;
  const origin = polygon[0];
  for (let i = 0; i < n; i++) {
    const a1 = polygon[i];
    const a2 = polygon[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsCross(a1, a2, polygon[j], polygon[(j + 1) % n], origin)) return true;
    }
  }
  return false;
}

/** A coordinate that can be a real reading: in range, finite, and not the 0,0 a broken GPS reports. */
export function validCoordinate(p: { lat: number; lng: number }): boolean {
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !(p.lat === 0 && p.lng === 0);
}

/** Drops a repeated closing point and consecutive duplicates. */
export function normalizePolygon(polygon: LatLng[]): LatLng[] {
  const out: LatLng[] = [];
  for (const p of polygon) {
    const q = { lat: Number(p.lat.toFixed(7)), lng: Number(p.lng.toFixed(7)) };
    const last = out[out.length - 1];
    if (!last || last.lat !== q.lat || last.lng !== q.lng) out.push(q);
  }
  if (out.length > 1 && out[0].lat === out[out.length - 1].lat && out[0].lng === out[out.length - 1].lng) out.pop();
  return out;
}

/** Why a shape can't be saved, or null when it can. */
export function shapeProblem(shape: Shape): string | null {
  if (shape.type === "CIRCLE") {
    if (!validCoordinate({ lat: shape.latitude, lng: shape.longitude })) return "Pick the centre of the circle on the map.";
    if (!(shape.radius >= MIN_RADIUS_M)) return `The radius must be at least ${MIN_RADIUS_M} m.`;
    if (shape.radius > MAX_RADIUS_M) return `The radius can be at most ${MAX_RADIUS_M / 1000} km.`;
    return null;
  }
  const pts = shape.polygon;
  if (pts.length < 3) return "A polygon needs at least 3 points.";
  if (pts.length > MAX_POLYGON_POINTS) return `A polygon can have at most ${MAX_POLYGON_POINTS} points.`;
  if (pts.some((p) => !validCoordinate(p))) return "One of the polygon's points is not a valid location.";
  if (polygonSelfIntersects(pts)) return "The polygon's edges cross each other. Move the points so the boundary doesn't cross itself.";
  const { area } = polygonAreaCentroid(pts);
  if (area < MIN_POLYGON_AREA_M2) return `The polygon is too small (under ${MIN_POLYGON_AREA_M2} m²) to detect reliably.`;
  const bbox = polygonBBox(pts);
  if (haversine({ lat: bbox.minLat, lng: bbox.minLng }, { lat: bbox.maxLat, lng: bbox.maxLng }) > 2 * MAX_RADIUS_M) return "The polygon is too large (over 100 km across).";
  return null;
}

/** Whether `p` is within `margin` metres of the bounding box: a cheap pre-check before the exact distance. */
export function nearBBox(b: BBox, p: LatLng, margin: number): boolean {
  const dLat = (margin / EARTH_RADIUS_M) * (180 / Math.PI);
  const dLng = dLat / Math.max(0.01, Math.cos(rad(p.lat)));
  return p.lat >= b.minLat - dLat && p.lat <= b.maxLat + dLat && p.lng >= b.minLng - dLng && p.lng <= b.maxLng + dLng;
}
