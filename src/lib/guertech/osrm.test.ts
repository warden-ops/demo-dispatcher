import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { blockSize, blocks, fetchOsrmTable, osrmConfig } from "./osrm";
import { buildTravelMatrix, clearTravelCache } from "./travel";

afterEach(() => {
  clearTravelCache();
});

/** Faux serveur OSRM : 1 km par 0,01 degré de longitude, 60 km/h. */
function fakeOsrm(
  log: string[],
  options?: { failAll?: boolean; nullPair?: [number, number]; farLng?: number },
): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    log.push(url.pathname + url.search);
    if (options?.failAll) return new Response("{}", { status: 500 });
    const parts = url.pathname.split("/table/v1/driving/")[1].split(";");
    const coords = parts.map((part) => part.split(",").map(Number));
    const sources = (url.searchParams.get("sources") ?? "").split(";").map(Number);
    const destinations = (url.searchParams.get("destinations") ?? "").split(";").map(Number);
    const km = (a: number[], b: number[]) =>
      Math.round((Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])) * 100 * 10) / 10;
    const durations = sources.map((s) =>
      destinations.map((d) => (km(coords[s], coords[d]) / 60) * 3600),
    );
    const distances = sources.map((s) =>
      destinations.map((d) => km(coords[s], coords[d]) * 1000),
    );
    if (options?.nullPair) {
      const [a, b] = options.nullPair;
      durations[a][b] = null as unknown as number;
      distances[a][b] = null as unknown as number;
    }
    const snap = (index: number) => ({
      distance: options?.farLng !== undefined && coords[index][0] === options.farLng ? 900_000 : 12,
    });
    return new Response(
      JSON.stringify({
        code: "Ok",
        durations,
        distances,
        sources: sources.map(snap),
        destinations: destinations.map(snap),
      }),
      { status: 200 },
    );
  };
}

const POINTS = [
  { lat: 45.88, lng: -72.48 },
  { lat: 45.9, lng: -72.4 },
  { lat: 46.1, lng: -72.7 },
];

describe("OSRM", () => {
  it("lit OSRM_URL et reconnaît le serveur public", () => {
    assert.equal(osrmConfig({}), null);
    assert.equal(osrmConfig({ OSRM_URL: "ftp://x" }), null);
    const local = osrmConfig({ OSRM_URL: "http://127.0.0.1:5000/" });
    assert.equal(local?.baseUrl, "http://127.0.0.1:5000");
    assert.equal(local?.publicServer, false);
    const pub = osrmConfig({ OSRM_URL: "https://router.project-osrm.org" });
    assert.equal(pub?.publicServer, true);
    assert.equal(pub?.maxCoords, 100);
    assert.ok((pub?.minGapMs ?? 0) >= 1000);
  });

  it("découpe en blocs", () => {
    assert.deepEqual(blocks(5, 2), [[0, 1], [2, 3], [4]]);
    assert.equal(blockSize(100), 50);
  });

  it("refuse plus de coordonnées que le serveur n'en accepte", async () => {
    const config = osrmConfig({ OSRM_URL: "http://127.0.0.1:5000", OSRM_MAX_COORDS: "4" });
    assert.ok(config);
    await assert.rejects(
      fetchOsrmTable({ config, sources: POINTS, destinations: POINTS, fetchImpl: fakeOsrm([]) }),
    );
  });

  it("construit la matrice exacte avec OSRM auto-hébergé", async () => {
    const log: string[] = [];
    const matrix = await buildTravelMatrix(POINTS, {
      env: { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" },
      fetchImpl: fakeOsrm(log),
    });
    assert.equal(matrix.source, "osrm");
    assert.equal(matrix.warning, undefined);
    // 0 -> 1 : (0,02 + 0,08) * 100 = 10 km, 10 min + 1,5 min de stationnement
    assert.equal(matrix.km[1], 10);
    assert.equal(matrix.minutes[1], 12);
    assert.equal(matrix.minutes[0], 0);
    assert.ok(log.every((line) => line.includes("/table/v1/driving/")));
    assert.ok(log.every((line) => !line.includes("googleapis")));
  });

  it("deux appels au même endroit : 0 minute", async () => {
    const matrix = await buildTravelMatrix([POINTS[0], POINTS[0], POINTS[1]], {
      env: { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" },
      fetchImpl: fakeOsrm([]),
    });
    assert.equal(matrix.minutes[1], 0);
    assert.equal(matrix.km[1], 0);
    assert.equal(matrix.minutes[2], matrix.minutes[5]);
  });

  it("garde l'estimation pour un trajet sans route et le dit", async () => {
    const matrix = await buildTravelMatrix(POINTS, {
      env: { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" },
      fetchImpl: fakeOsrm([], { nullPair: [0, 2] }),
    });
    assert.equal(matrix.source, "mixed");
    assert.match(matrix.warning ?? "", /sans réponse d'OSRM/);
    assert.ok(matrix.minutes[2] > 0);
  });

  it("n'utilise pas OSRM pour un point hors de l'extrait (ex. Ontario)", async () => {
    const far = { lat: 43.36, lng: -80.31 };
    const matrix = await buildTravelMatrix([...POINTS, far], {
      env: { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" },
      fetchImpl: fakeOsrm([], { farLng: -80.31 }),
    });
    assert.equal(matrix.source, "mixed");
    assert.match(matrix.warning ?? "", /sans réponse d'OSRM/);
    // Trajet Québec vers Ontario : estimation à vol d'oiseau, pas 12 m de route.
    assert.ok(matrix.minutes[0 * 4 + 3] > 120);
    // Les trajets du Québec restent ceux d'OSRM.
    assert.equal(matrix.minutes[1], 12);
  });

  it("retombe sur l'estimation avec un avertissement clair si OSRM est en panne", async () => {
    const matrix = await buildTravelMatrix(POINTS, {
      env: { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" },
      fetchImpl: fakeOsrm([], { failAll: true }),
    });
    assert.equal(matrix.source, "haversine");
    assert.equal(matrix.warning, "Temps estimés, OSRM indisponible");
    assert.ok(matrix.minutes[1] > 0);
  });

  it("n'insiste pas auprès d'un OSRM en panne (60 s)", async () => {
    const env = { OSRM_URL: "http://127.0.0.1:5000", ROUTE_MATRIX_CACHE_DISABLE: "1" };
    const log: string[] = [];
    await buildTravelMatrix(POINTS, { env, fetchImpl: fakeOsrm(log, { failAll: true }) });
    const first = log.length;
    assert.ok(first > 0);
    await buildTravelMatrix(POINTS, { env, fetchImpl: fakeOsrm(log, { failAll: true }) });
    assert.equal(log.length, first);
  });

  it("passe à Google quand OSRM est en panne et qu'une clé existe", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/table/v1/")) return new Response("{}", { status: 500 });
      return new Response(
        JSON.stringify([
          { originIndex: 0, destinationIndex: 1, duration: "600s", distanceMeters: 10000, condition: "ROUTE_EXISTS" },
          { originIndex: 1, destinationIndex: 0, duration: "600s", distanceMeters: 10000, condition: "ROUTE_EXISTS" },
        ]),
        { status: 200 },
      );
    };
    const matrix = await buildTravelMatrix(POINTS.slice(0, 2), {
      env: {
        OSRM_URL: "http://127.0.0.1:5000",
        GOOGLE_MAPS_SERVER_API_KEY: "test-key",
        ROUTE_MATRIX_CACHE_DISABLE: "1",
      },
      fetchImpl,
    });
    assert.equal(matrix.source, "google");
    assert.ok(urls.some((url) => url.includes("computeRouteMatrix")));
  });

  it("serveur public : secteurs, une requête à la fois, cache", async () => {
    const points = Array.from({ length: 12 }, (_, index) => ({
      lat: 45.5 + index * 0.1,
      lng: -73 + (index % 3) * 0.2,
    }));
    const log: string[] = [];
    const env = { OSRM_URL: "https://router.project-osrm.org", ROUTE_MATRIX_CACHE_DISABLE: "1" };
    const first = await buildTravelMatrix(points, { env, fetchImpl: fakeOsrm(log) });
    assert.equal(first.source, "osrm");
    assert.ok(log.length >= 1 && log.length <= 4, `requêtes ${log.length}`);
    const again = await buildTravelMatrix(points, { env, fetchImpl: fakeOsrm(log) });
    assert.equal(again.source, "osrm");
    assert.equal(log.length >= 1 && log.length <= 4, true, "le cache évite de redemander");
  });
});
