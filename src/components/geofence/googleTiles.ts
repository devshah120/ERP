import type * as Leaflet from "leaflet";

/*
 * Google Maps base layers for the geofence map, through the Google Map Tiles
 * API (2D tiles), drawn by Leaflet so every shape, handle and marker stays as
 * it is. Used when NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is set (a browser key: in
 * Google Cloud enable "Map Tiles API" and restrict the key to your site's
 * HTTP referrers). Without it, or when Google refuses the key, the map falls
 * back to OpenStreetMap.
 *
 * Google's terms for the Tiles API: show the Google logo on the map and the
 * copyright text of the area in view (read from the viewport endpoint as the
 * map moves); both are done here.
 */

export const GOOGLE_MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "";
const LANGUAGE = process.env.NEXT_PUBLIC_GOOGLE_MAPS_LANGUAGE || "en-IN";
const REGION = process.env.NEXT_PUBLIC_GOOGLE_MAPS_REGION || "IN";
const API = "https://tile.googleapis.com";
const LOGO = "https://maps.gstatic.com/mapfiles/api-3/images/google_white5_hdpi.png";

type Kind = "roadmap" | "hybrid";
interface Session {
  session: string;
  expiry: number; // ms
}

const hiDpi = () => typeof window !== "undefined" && window.devicePixelRatio > 1;
const cacheKey = (kind: Kind) => `gfGoogleTiles:${kind}:${hiDpi() ? 2 : 1}:${GOOGLE_MAPS_KEY.slice(-6)}`;

async function createSession(kind: Kind): Promise<Session> {
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey(kind)) || "null") as Session | null;
    if (cached?.session && cached.expiry > Date.now() + 3600_000) return cached;
  } catch {
    // storage unavailable or corrupt: ask for a new session
  }
  const body: Record<string, unknown> = { mapType: kind === "roadmap" ? "roadmap" : "satellite", language: LANGUAGE, region: REGION, highDpi: hiDpi(), scale: hiDpi() ? "scaleFactor2x" : "scaleFactor1x" };
  if (kind === "hybrid") body.layerTypes = ["layerRoadmap"];
  const res = await fetch(`${API}/v1/createSession?key=${encodeURIComponent(GOOGLE_MAPS_KEY)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Google Map Tiles session refused (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { session: string; expiry: string };
  const s: Session = { session: json.session, expiry: Number(json.expiry) * 1000 };
  try {
    localStorage.setItem(cacheKey(kind), JSON.stringify(s));
  } catch {
    // not cached: a new session next time
  }
  return s;
}

/** A logo control, bottom left, as Google's terms ask. */
function logoControl(lib: typeof Leaflet): Leaflet.Control {
  const C = lib.Control.extend({
    onAdd() {
      const img = lib.DomUtil.create("img", "gfGoogleLogo") as HTMLImageElement;
      img.src = LOGO;
      img.alt = "Google";
      img.width = 66;
      img.height = 26;
      img.draggable = false;
      return img;
    },
  });
  return new C({ position: "bottomleft" });
}

/**
 * Adds Google "Map" and "Satellite" layers with a switcher, the logo and the
 * live copyright line. Throws when Google refuses (the caller then uses OSM).
 */
export async function addGoogleLayers(lib: typeof Leaflet, map: Leaflet.Map, alive: () => boolean): Promise<void> {
  const [road, hybrid] = await Promise.all([createSession("roadmap"), createSession("hybrid")]);
  if (!alive()) return; // the map was closed meanwhile
  const tile = (s: Session, maxNativeZoom: number) =>
    lib.tileLayer(`${API}/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(s.session)}&key=${encodeURIComponent(GOOGLE_MAPS_KEY)}`, {
      maxZoom: 22,
      maxNativeZoom,
      crossOrigin: true,
    });
  const layers = { Map: { layer: tile(road, 22), session: road }, Satellite: { layer: tile(hybrid, 21), session: hybrid } };
  let active: keyof typeof layers = "Map";
  layers.Map.layer.addTo(map);
  lib.control.layers({ Map: layers.Map.layer, Satellite: layers.Satellite.layer }, undefined, { position: "topright", collapsed: false }).addTo(map);
  logoControl(lib).addTo(map);

  let shown = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const setAttribution = (text: string) => {
    const ctl = map.attributionControl;
    if (!ctl) return;
    if (shown) ctl.removeAttribution(shown);
    shown = text;
    if (shown) ctl.addAttribution(shown);
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!alive()) return;
      const b = map.getBounds();
      const s = layers[active].session;
      const n = ++seq;
      const q = new URLSearchParams({
        session: s.session,
        key: GOOGLE_MAPS_KEY,
        zoom: String(Math.round(map.getZoom())),
        north: String(Math.min(85, b.getNorth())),
        south: String(Math.max(-85, b.getSouth())),
        east: String(Math.min(180, b.getEast())),
        west: String(Math.max(-180, b.getWest())),
      });
      try {
        const res = await fetch(`${API}/tile/v1/viewport?${q}`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok || n !== seq) return;
        const { copyright } = (await res.json()) as { copyright?: string };
        const esc = (copyright || "Map data ©Google").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        setAttribution(esc);
      } catch {
        if (n === seq && !shown) setAttribution("Map data ©Google");
      }
    }, 300);
  };
  map.on("baselayerchange", (e: Leaflet.LayersControlEvent) => {
    active = e.name === "Satellite" ? "Satellite" : "Map";
    refresh();
  });
  map.on("moveend", refresh);
  refresh();
}
