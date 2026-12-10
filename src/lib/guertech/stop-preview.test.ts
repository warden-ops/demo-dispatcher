import assert from "node:assert/strict";
import test from "node:test";
import {
  mapPoints,
  NO_MACHINE_LABEL,
  shortTitle,
  splitMachines,
  stopPreview,
  stopsDirectionsUrl,
  stopTooltip,
  typeLabel,
  workSummary,
} from "./stop-preview";
import type { Appel } from "./types";

function appel(patch: Partial<Appel> = {}): Appel {
  return {
    id: "1",
    type: "preventif",
    magasin: "Sur place 552952 COUCHE-TARD INC - LAVAL : CT525 | Site",
    adresse: "2115 Rue Canadien\r\nDRUMMONDVILLE QC J2C 7V9\r\nCanada",
    ville: "Drummondville",
    region: "Québec",
    equipement: "Site",
    equipementId: 1,
    netsuiteId: "552952",
    planifie: false,
    heure: "",
    techId: "",
    openedAt: "2026-12-01",
    ...patch,
  };
}

test("typeLabel : PM pour préventif, Appel pour réactif", () => {
  assert.equal(typeLabel("preventif").short, "PM");
  assert.equal(typeLabel("reactif").short, "Appel");
  assert.match(typeLabel("reactif").long, /réactif/);
});

test("splitMachines sépare plusieurs machines sans couper un modèle", () => {
  assert.deepEqual(splitMachines("Espresso · BW3 · BW136145"), [
    "Espresso · BW3 · BW136145",
  ]);
  assert.deepEqual(
    splitMachines(
      "Café filtre · D500GT52 · 13283929, Café filtre · D500GTH · 12958060",
    ),
    ["Café filtre · D500GT52 · 13283929", "Café filtre · D500GTH · 12958060"],
  );
  assert.deepEqual(splitMachines(undefined), []);
  assert.deepEqual(splitMachines("  "), []);
});

test("shortTitle retire « Sur place 123 » et « | Site »", () => {
  assert.equal(
    shortTitle("Sur place 552952 COUCHE-TARD INC - LAVAL : CT525 | Site"),
    "COUCHE-TARD INC - LAVAL : CT525",
  );
  assert.equal(shortTitle("Client sans préfixe"), "Client sans préfixe");
});

test("workSummary condense et tronque sans rien ajouter", () => {
  assert.equal(workSummary(undefined), "");
  assert.equal(
    workSummary("** AVOIR EN MAIN **\nProcéder à l'installation"),
    "AVOIR EN MAIN Procéder à l'installation",
  );
  const long = workSummary("a".repeat(300), 50);
  assert.equal(long.length, 50);
  assert.ok(long.endsWith("…"));
});

test("stopPreview garde le descriptif complet et l'adresse sur une ligne", () => {
  const p = stopPreview(
    appel({
      type: "reactif",
      numeroCas: "CASE18821",
      details: "Réchaud : ampoules brûlées\r\nEnvoyer les pièces",
      equipementDetail: "Réchaud · CT HAT-GRHW-1SGDS · 9134761644",
    }),
  );
  assert.equal(p.typeShort, "Appel");
  assert.equal(p.address, "2115 Rue Canadien, DRUMMONDVILLE QC J2C 7V9");
  assert.equal(p.work, "Réchaud : ampoules brûlées\nEnvoyer les pièces");
  assert.deepEqual(p.machines, ["Réchaud · CT HAT-GRHW-1SGDS · 9134761644"]);
  assert.match(p.mapsUrl, /^https:\/\/www\.google\.com\/maps\/search\//);
});

test("stopTooltip signale une machine absente sans l'inventer", () => {
  const text = stopTooltip(appel({ details: "Filtre annuel" }), "09:00 à 10:00");
  assert.match(text, /PM \(préventif\)/);
  assert.ok(text.includes(NO_MACHINE_LABEL));
  assert.match(text, /Travaux : Filtre annuel/);
});

test("mapPoints écarte les arrêts sans coordonnées", () => {
  const { points, missing } = mapPoints([
    { appel: appel({ id: "a", lat: 45.8, lng: -72.4 }) },
    { appel: appel({ id: "b" }) },
  ]);
  assert.equal(points.length, 1);
  assert.equal(points[0].label, "1");
  assert.equal(missing.length, 1);
});

test("stopsDirectionsUrl liste les adresses comme étapes", () => {
  const url = stopsDirectionsUrl("Drummondville QC", "Drummondville QC", [
    { appel: appel() },
  ]);
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("origin"), "Drummondville QC");
  assert.equal(
    parsed.searchParams.get("waypoints"),
    "2115 Rue Canadien, DRUMMONDVILLE QC J2C 7V9",
  );
});
