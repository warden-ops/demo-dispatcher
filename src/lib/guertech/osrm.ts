import type { LatLng } from "./territory";
import { readEnvValue, type EnvMap } from "../netsuite/config";

/**
 * Temps et distances sur route avec OSRM (OpenStreetMap), sans Google.
 * Service Table : `/table/v1/driving/{lng,lat;...}?sources=..&destinations=..`.
 *
 * OSRM_URL : adresse du serveur. Un OSRM auto-hébergé (ex. http://127.0.0.1:5000)
 * reçoit la matrice exacte. Le serveur public https://router.project-osrm.org
 * est une démo (100 coordonnées par requête, environ une requête par seconde,
 * aucune garantie) : on y envoie des secteurs, pas chaque adresse.
 */
export const OSRM_PUBLIC_HOST = "router.project-osrm.org";
export const OSRM_UNAVAILABLE = "Temps estimés, OSRM indisponible";

export type OsrmConfig = {
  baseUrl: string;
  /** Serveur de démonstration public : lots de 100, une requête par seconde. */
  publicServer: boolean;
  /** Coordonnées maximales par requête (sources + destinations). */
  maxCoords: number;
  concurrency: number;
  minGapMs: number;
  timeoutMs: number;
  /** Temps total accordé à la matrice. */
  budgetMs: number;
  /**
   * Un point plus loin que ça du réseau routier de l'extrait (ex. un appel en
   * Ontario ou au Nouveau-Brunswick avec un extrait du Québec) n'est pas
   * routé par OSRM : il garde l'estimation à vol d'oiseau.
   */
  maxSnapM: number;
};

export function osrmConfig(env: EnvMap): OsrmConfig | null {
  const raw = readEnvValue(env, "OSRM_URL");
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const publicServer = url.hostname === OSRM_PUBLIC_HOST;
  const maxCoordsEnv = Number(readEnvValue(env, "OSRM_MAX_COORDS"));
  return {
    baseUrl,
    publicServer,
    maxCoords:
      Number.isFinite(maxCoordsEnv) && maxCoordsEnv >= 2
        ? Math.floor(maxCoordsEnv)
        : publicServer
          ? 100
          : 200,
    concurrency: publicServer ? 1 : 4,
    minGapMs: publicServer ? 1_100 : 0,
    timeoutMs: publicServer ? 10_000 : 5_000,
    budgetMs: publicServer ? 25_000 : 10_000,
    maxSnapM: Number(readEnvValue(env, "OSRM_MAX_SNAP_M")) || 5_000,
  };
}

export type OsrmCell = { minutes: number; km: number };

function coord(point: LatLng): string {
  return `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`;
}

type TablePayload = {
  code?: string;
  sources?: Array<{ distance?: number } | null>;
  destinations?: Array<{ distance?: number } | null>;
  durations?: Array<Array<number | null>>;
  distances?: Array<Array<number | null>>;
};

/**
 * Une requête Table : renvoie, pour chaque source et chaque destination, les
 * minutes et les km, ou null quand OSRM ne trouve pas de route (point loin
 * du réseau routier, île, réseau non relié). Lance une erreur si le serveur
 * ne répond pas ou refuse la requête.
 */
export async function fetchOsrmTable(options: {
  config: OsrmConfig;
  sources: LatLng[];
  destinations: LatLng[];
  fetchImpl?: typeof fetch;
}): Promise<Array<Array<OsrmCell | null>>> {
  const { config, sources, destinations } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  if (sources.length + destinations.length > config.maxCoords) {
    throw new Error("Trop de coordonnées pour une requête OSRM.");
  }
  const coords = [...sources, ...destinations].map(coord).join(";");
  const url = new URL(`${config.baseUrl}/table/v1/driving/${coords}`);
  url.searchParams.set(
    "sources",
    sources.map((_, index) => index).join(";"),
  );
  url.searchParams.set(
    "destinations",
    destinations.map((_, index) => sources.length + index).join(";"),
  );
  url.searchParams.set("annotations", "duration,distance");
  const response = await fetchImpl(url, {
    cache: "no-store",
    headers: { "User-Agent": "guertech-dispatch/1.0" },
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) throw new Error(`OSRM ${response.status}`);
  const payload = (await response.json()) as TablePayload;
  if (payload.code !== "Ok" || !payload.durations || !payload.distances) {
    throw new Error(`OSRM ${payload.code ?? "réponse vide"}`);
  }
  const tooFar = (
    list: Array<{ distance?: number } | null> | undefined,
    index: number,
  ): boolean => {
    const snapped = list?.[index]?.distance;
    return typeof snapped === "number" && snapped > config.maxSnapM;
  };
  return sources.map((_, row) =>
    destinations.map((__, column) => {
      if (tooFar(payload.sources, row) || tooFar(payload.destinations, column)) {
        return null;
      }
      const seconds = payload.durations?.[row]?.[column];
      const meters = payload.distances?.[row]?.[column];
      if (seconds == null || meters == null) return null;
      if (!Number.isFinite(seconds) || !Number.isFinite(meters)) return null;
      return {
        minutes: seconds / 60,
        km: meters / 1000,
      };
    }),
  );
}

/** Découpe 0..count en blocs de `size` indices. */
export function blocks(count: number, size: number): number[][] {
  const out: number[][] = [];
  for (let start = 0; start < count; start += size) {
    out.push(
      Array.from({ length: Math.min(size, count - start) }, (_, i) => start + i),
    );
  }
  return out;
}

/** Plus petit nombre de blocs source/destination qui respecte maxCoords. */
export function blockSize(maxCoords: number): number {
  return Math.max(1, Math.floor(maxCoords / 2));
}
