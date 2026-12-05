// Bike Wala — geo helpers: OpenStreetMap (Nominatim + OSRM), free, no key.
//
// - geo.search: Nominatim place search (Pakistan only).
// - geo.route: OSRM driving route; fail ho to haversine fallback.
// - haversineKm: seedha fasla (straight-line), road distance ka andaza
//   lagane ke liye 1.35 se multiply kiya jata hai (Lahore sheher ki
//   galiyan seedhi nahi hoti).
// - suggestFare: server-side fare formula (settings se).
//
// Sab bahari calls par 5 second timeout hai; koi bhi failure khaali
// result / fallback deta hai, kabhi crash nahi.

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const OSRM_URL = "https://router.project-osrm.org/route/v1/driving";
const USER_AGENT = "BikeWala/1.0 (Lahore ride app)";
const TIMEOUT_MS = 5000;
// Sheher mein average bike speed — ETA ke liye.
export const AVG_SPEED_KMH = 28;

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371; // km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Road distance ka andaza: haversine * 1.35. */
export function roadDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  return haversineKm(lat1, lng1, lat2, lng2) * 1.35;
}

export function etaMin(distanceKm: number): number {
  return Math.round((distanceKm / AVG_SPEED_KMH) * 60);
}

export interface GeoPlace {
  label: string;
  lat: number;
  lng: number;
}

export async function nominatimSearch(q: string): Promise<GeoPlace[]> {
  try {
    const url = `${NOMINATIM_URL}?${new URLSearchParams({
      q,
      format: "json",
      limit: "5",
      countrycodes: "pk",
    })}`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const rows: unknown = await res.json();
    if (!Array.isArray(rows)) return [];
    const out: GeoPlace[] = [];
    for (const r of rows) {
      const row = r as { display_name?: unknown; lat?: unknown; lon?: unknown };
      const lat = Number(row.lat);
      const lng = Number(row.lon);
      if (typeof row.display_name !== "string" || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      out.push({ label: row.display_name, lat, lng });
    }
    return out;
  } catch {
    return [];
  }
}

export interface RouteResult {
  distanceKm: number;
  durationMin: number;
  source: "osrm" | "haversine";
}

export async function osrmRoute(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
): Promise<RouteResult> {
  const fallback = (): RouteResult => {
    const distanceKm = roadDistanceKm(fromLat, fromLng, toLat, toLng);
    return { distanceKm, durationMin: etaMin(distanceKm), source: "haversine" };
  };
  try {
    const url = `${OSRM_URL}/${fromLng},${fromLat};${toLng},${toLat}?overview=false`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return fallback();
    const data: unknown = await res.json();
    const route = (data as { routes?: { distance?: unknown; duration?: unknown }[] })
      .routes?.[0];
    const distanceM = Number(route?.distance);
    const durationS = Number(route?.duration);
    if (!Number.isFinite(distanceM) || !Number.isFinite(durationS) || distanceM <= 0) {
      return fallback();
    }
    return {
      distanceKm: distanceM / 1000,
      durationMin: Math.round(durationS / 60),
      source: "osrm",
    };
  } catch {
    return fallback();
  }
}

/** Fare formula: max(min, base + round(distance * perKm)). */
export function suggestFare(
  distanceKm: number,
  fareBaseRs: number,
  farePerKmRs: number,
  fareMinRs: number,
): number {
  return Math.max(fareMinRs, fareBaseRs + Math.round(distanceKm * farePerKmRs));
}
