import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { Appel } from "../guertech/types";
import { clearGeocodeCache, geocodeAppels } from "./geocode";

function appel(id: string, adresse: string): Appel {
  return {
    id,
    type: "preventif",
    magasin: "Site",
    adresse,
    ville: "Sault Ste. Marie",
    region: "Nord de l'Ontario — P6",
    equipement: "Espresso",
    equipementId: 2,
    netsuiteId: id,
    planifie: false,
    heure: "",
    techId: "",
    openedAt: "2026-11-01",
  };
}

const ADDRESS = "849 SECOND LINE EAST, SAULT STE. MARIE ON P6B 4K5";

afterEach(() => {
  clearGeocodeCache();
});

describe("géocodage", () => {
  it("ne fait rien sans clé", async () => {
    let called = 0;
    const result = await geocodeAppels([appel("1", ADDRESS)], {}, async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    });
    assert.equal(called, 0);
    assert.equal(result[0]?.lat, undefined);
  });

  it("met le point en cache et ignore un échec", async () => {
    let called = 0;
    const fetchImpl: typeof fetch = async () => {
      called += 1;
      return new Response(
        JSON.stringify({
          status: "OK",
          results: [{ geometry: { location: { lat: 46.51, lng: -84.33 } } }],
        }),
        { status: 200 },
      );
    };
    const env = { GOOGLE_MAPS_SERVER_API_KEY: "test-key" };
    const first = await geocodeAppels(
      [appel("1", ADDRESS), appel("2", ADDRESS)],
      env,
      fetchImpl,
    );
    assert.equal(called, 1);
    assert.equal(first[0]?.lat, 46.51);
    assert.equal(first[1]?.lng, -84.33);
    assert.equal(first[0]?.adresse.includes("test-key"), false);

    const again = await geocodeAppels([appel("3", ADDRESS)], env, fetchImpl);
    assert.equal(called, 1);
    assert.equal(again[0]?.lat, 46.51);

    clearGeocodeCache();
    const failed = await geocodeAppels([appel("4", ADDRESS)], env, async () => {
      throw new Error("réseau indisponible");
    });
    assert.equal(failed[0]?.lat, undefined);
    assert.equal(failed[0]?.ville, "Sault Ste. Marie");
  });

  it("ne remplace pas des coordonnées déjà fournies", async () => {
    let called = 0;
    const seeded = { ...appel("1", ADDRESS), lat: 45.5, lng: -73.5 };
    const result = await geocodeAppels(
      [seeded],
      { NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: "browser-key" },
      async () => {
        called += 1;
        return new Response("{}", { status: 200 });
      },
    );
    assert.equal(called, 0);
    assert.equal(result[0]?.lat, 45.5);
  });

  it("relit le cache disque après un redémarrage", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "geocode-"));
    const file = path.join(directory, "geocode.json");
    const env = {
      GOOGLE_MAPS_SERVER_API_KEY: "test-key",
      GEOCODE_CACHE_PATH: file,
    };
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: "OK",
          results: [{ geometry: { location: { lat: 46.51, lng: -84.33 } } }],
        }),
        { status: 200 },
      );
    await geocodeAppels([appel("1", ADDRESS)], env, fetchImpl);
    clearGeocodeCache();
    let called = 0;
    const again = await geocodeAppels([appel("2", ADDRESS)], env, async () => {
      called += 1;
      throw new Error("processus relancé");
    });
    assert.equal(called, 0);
    assert.equal(again[0]?.lat, 46.51);
    assert.equal(again[0]?.lng, -84.33);
    await rm(directory, { recursive: true, force: true });
  });
});

describe("géocodage sans Google", () => {
  it("construit des requêtes Nominatim sans « Canada » ni numéro de local", async () => {
    const { nominatimQueries } = await import("./geocode");
    const queries = nominatimQueries("2207 Rue King Ouest #310\r\nSherbrooke QC J1J 2G2\r\nCanada");
    assert.equal(queries[0], "2207 Rue King Ouest, Sherbrooke QC J1J 2G2");
    assert.equal(queries[1], "2207 Rue King Ouest, Sherbrooke QC");
  });

  it("passe à Nominatim quand Google refuse et ne rappelle pas Google 10 min", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      urls.push(url.host);
      if (url.host === "maps.googleapis.com") {
        return new Response(JSON.stringify({ status: "REQUEST_DENIED", results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([{ lat: "45.4036", lon: "-71.8929" }]), { status: 200 });
    };
    const env = {
      GOOGLE_MAPS_SERVER_API_KEY: "test-key",
      GEOCODE_NOMINATIM_URL: "https://nominatim.example.org",
      GEOCODE_CACHE_DISABLE: "1",
    };
    const result = await geocodeAppels([appel("1", ADDRESS)], env, fetchImpl);
    assert.equal(result[0]?.lat, 45.4036);
    assert.equal(result[0]?.lng, -71.8929);
    assert.deepEqual(urls, ["maps.googleapis.com", "nominatim.example.org"]);
    urls.length = 0;
    // Google reste bloqué : seulement Nominatim au prochain appel
    await geocodeAppels([appel("2", "1 RUE DU TEST, SHERBROOKE QC J1H 1A1")], env, fetchImpl);
    assert.deepEqual(urls, ["nominatim.example.org"]);
  });

  it("Nominatim seul, sans clé Google", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      assert.equal(new URL(String(input)).host, "nominatim.example.org");
      return new Response(JSON.stringify([{ lat: "45.4", lon: "-71.9" }]), { status: 200 });
    };
    const result = await geocodeAppels(
      [appel("1", ADDRESS)],
      { GEOCODE_NOMINATIM_URL: "https://nominatim.example.org", GEOCODE_CACHE_DISABLE: "1" },
      fetchImpl,
    );
    assert.equal(result[0]?.lat, 45.4);
  });
});
