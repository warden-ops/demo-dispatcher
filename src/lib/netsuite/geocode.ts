import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Appel } from "../guertech/types";
import type { EnvMap } from "./config";
import { readEnvValue } from "./config";

const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
const REQUEST_BUDGET_MS = 8_000;
const MAX_LOOKUPS = 40;
const CONCURRENCY = 4;
const GOOGLE_BLOCK_MS = 10 * 60 * 1000;
/** Nominatim public : une requête par seconde au plus, adresses en cache. */
const NOMINATIM_GAP_MS = 1_100;
const NOMINATIM_BUDGET_MS = 3_500;
const NOMINATIM_POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let googleBlockedUntil = 0;

type CacheEntry = {
  lat: number | null;
  lng: number | null;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
let loadedFrom = "";
let diskDirty = false;

export function clearGeocodeCache(): void {
  googleBlockedUntil = 0;
  cache.clear();
  loadedFrom = "";
  diskDirty = false;
}

function diskFile(env: EnvMap): string | null {
  if (readEnvValue(env, "GEOCODE_CACHE_DISABLE") === "1") return null;
  const configured = readEnvValue(env, "GEOCODE_CACHE_PATH");
  if (configured) return configured;
  if (process.env.NODE_TEST_CONTEXT) return null;
  return path.join(process.cwd(), ".cache", "geocode.json");
}

async function ensureDisk(env: EnvMap, now: number): Promise<void> {
  const file = diskFile(env);
  if (!file || loadedFrom === file) return;
  loadedFrom = file;
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as { entries?: Record<string, CacheEntry> };
    for (const [key, entry] of Object.entries(parsed.entries ?? {})) {
      if (!entry || entry.expiresAt <= now) continue;
      cache.set(key, entry);
    }
  } catch {
    // fichier absent ou illisible : on recommence en mémoire
  }
}

async function persistDisk(env: EnvMap): Promise<void> {
  const file = diskFile(env);
  if (!file || !diskDirty) return;
  const entries: Record<string, CacheEntry> = {};
  for (const [key, entry] of cache) entries[key] = entry;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ entries }), "utf8");
    diskDirty = false;
  } catch {
    // le cache mémoire reste valide pour la requête en cours
  }
}

function mapsKey(env: EnvMap): string {
  return (
    readEnvValue(env, "GOOGLE_MAPS_SERVER_API_KEY") ||
    readEnvValue(env, "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY")
  );
}

function cacheKey(address: string): string {
  return address.trim().toLowerCase().replace(/\s+/g, " ");
}

function queryAddress(address: string): string {
  return address.replace(/\r\n|\n|\r/g, ", ").replace(/\s+/g, " ").trim();
}

function readHit(
  address: string,
  now: number,
): { lat: number; lng: number } | null | undefined {
  const entry = cache.get(cacheKey(address));
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(cacheKey(address));
    return undefined;
  }
  if (entry.lat == null || entry.lng == null) return null;
  return { lat: entry.lat, lng: entry.lng };
}

function writeHit(
  address: string,
  point: { lat: number; lng: number } | null,
  now: number,
): void {
  cache.set(cacheKey(address), {
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    expiresAt: now + (point ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
  });
  diskDirty = true;
}

type LookupResult = { lat: number; lng: number } | null | "blocked";

async function lookup(
  address: string,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<LookupResult> {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", queryAddress(address));
  url.searchParams.set("components", "country:CA");
  url.searchParams.set("region", "ca");
  url.searchParams.set("key", apiKey);
  try {
    const response = await fetchImpl(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(2_500),
    });
    if (response.status === 403 || response.status === 429) return "blocked";
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      status?: string;
      results?: { geometry?: { location?: { lat?: number; lng?: number } } }[];
    };
    if (
      payload.status === "REQUEST_DENIED" ||
      payload.status === "OVER_QUERY_LIMIT" ||
      payload.status === "OVER_DAILY_LIMIT"
    ) {
      return "blocked";
    }
    const location = payload.results?.[0]?.geometry?.location;
    if (
      payload.status !== "OK" ||
      location?.lat == null ||
      location.lng == null ||
      !Number.isFinite(location.lat) ||
      !Number.isFinite(location.lng)
    ) {
      return null;
    }
    return { lat: location.lat, lng: location.lng };
  } catch {
    return null;
  }
}

/** Adresse NetSuite sans « Canada » ni numéro de local, pour Nominatim. */
export function nominatimQueries(address: string): string[] {
  const lines = address
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part && !/^canada$/i.test(part));
  const full = lines.join(", ").replace(/\s+/g, " ");
  const noUnit = full
    .replace(/\s*(?:#|local|suite|bureau|app\.?)\s*[\w-]+/gi, "")
    .replace(/\s+,/g, ",")
    .trim();
  const noPostal = noUnit
    .replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/i, "")
    .replace(/\s+,/g, ",")
    .replace(/,\s*$/, "")
    .trim();
  return [...new Set([noUnit, noPostal].filter((value) => value.length >= 8))];
}

/** Géocodage OpenStreetMap (Nominatim ou Photon compatible), sans Google. */
async function lookupNominatim(
  address: string,
  baseUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ lat: number; lng: number } | null> {
  const queries = nominatimQueries(address);
  for (let index = 0; index < queries.length; index += 1) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, NOMINATIM_GAP_MS));
    const url = new URL(`${baseUrl}/search`);
    url.searchParams.set("q", queries[index]);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("countrycodes", "ca");
    try {
      const response = await fetchImpl(url, {
        cache: "no-store",
        headers: { "User-Agent": "guertech-dispatch/1.0 (dispatch.codesurmesure.ca)" },
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) return null;
      const rows = (await response.json()) as Array<{ lat?: string; lon?: string }>;
      const lat = Number(rows[0]?.lat);
      const lng = Number(rows[0]?.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng) && rows[0]) {
        return { lat, lng };
      }
    } catch {
      return null;
    }
  }
  return null;
}

function nominatimBase(env: EnvMap): string {
  const raw = readEnvValue(env, "GEOCODE_NOMINATIM_URL");
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

/**
 * Complète lat/lng quand NetSuite n'en a pas (il en a presque toujours).
 * Ordre : Google (si une clé existe et répond), puis Nominatim si
 * GEOCODE_NOMINATIM_URL est défini. Sans fournisseur, les appels reviennent
 * inchangés. Le résultat est mis en cache en mémoire et sur disque.
 */
export async function geocodeAppels(
  appels: Appel[],
  env: EnvMap,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  limits?: { maxLookups?: number; budgetMs?: number },
): Promise<Appel[]> {
  await ensureDisk(env, now);
  const apiKey = mapsKey(env);
  const nominatim = nominatimBase(env);
  const maxLookups = limits?.maxLookups ?? MAX_LOOKUPS;
  const budgetMs = limits?.budgetMs ?? REQUEST_BUDGET_MS;
  const resolved = new Map<string, { lat: number; lng: number } | null>();
  const needsLookup: string[] = [];
  const seen = new Set<string>();

  for (const appel of appels) {
    if (appel.lat != null && appel.lng != null) continue;
    const address = appel.adresse.trim();
    if (address.length < 8) continue;
    const key = cacheKey(address);
    if (seen.has(key)) continue;
    seen.add(key);
    const hit = readHit(address, now);
    if (hit !== undefined) {
      resolved.set(key, hit);
      continue;
    }
    if (apiKey || nominatim) needsLookup.push(address);
  }

  if (needsLookup.length > 0) {
    const deadline = Date.now() + budgetMs;
    let lookedUp = 0;
    const retry: string[] = [];
    const useGoogle = Boolean(apiKey) && googleBlockedUntil <= Date.now();
    for (
      let index = 0;
      useGoogle &&
      index < needsLookup.length &&
      lookedUp < maxLookups &&
      Date.now() < deadline;
      index += CONCURRENCY
    ) {
      const batch = needsLookup.slice(index, index + CONCURRENCY);
      const points = await Promise.all(
        batch.map((address) => lookup(address, apiKey, fetchImpl)),
      );
      batch.forEach((address, batchIndex) => {
        const point = points[batchIndex] ?? null;
        if (point === "blocked") {
          googleBlockedUntil = Date.now() + GOOGLE_BLOCK_MS;
          retry.push(address);
          return;
        }
        if (point === null && nominatim) {
          retry.push(address);
          return;
        }
        writeHit(address, point, Date.now());
        resolved.set(cacheKey(address), point);
      });
      lookedUp += batch.length;
      if (googleBlockedUntil > Date.now()) {
        retry.push(...needsLookup.slice(index + CONCURRENCY));
        break;
      }
    }
    const rest = useGoogle
      ? retry
      : needsLookup;
    if (nominatim && rest.length > 0) {
      const nominatimDeadline = Date.now() + Math.max(budgetMs, NOMINATIM_BUDGET_MS);
      let done = 0;
      for (const address of [...new Set(rest)]) {
        if (done >= maxLookups || Date.now() >= nominatimDeadline) break;
        if (done > 0) await new Promise((resolve) => setTimeout(resolve, NOMINATIM_GAP_MS));
        const point = await lookupNominatim(address, nominatim, fetchImpl);
        const now = Date.now();
        cache.set(cacheKey(address), {
          lat: point?.lat ?? null,
          lng: point?.lng ?? null,
          expiresAt: now + (point ? NOMINATIM_POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
        });
        diskDirty = true;
        resolved.set(cacheKey(address), point);
        done += 1;
      }
    }
    await persistDisk(env);
  }

  return appels.map((appel) => {
    if (appel.lat != null && appel.lng != null) return appel;
    const point = resolved.get(cacheKey(appel.adresse));
    if (!point) return appel;
    return { ...appel, lat: point.lat, lng: point.lng };
  });
}
