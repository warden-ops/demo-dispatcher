import type { Appel, CallType } from "./types";

/** Adresse NetSuite sur une ligne, sans « Canada » final. */
export function oneLineAddress(value: string): string {
  return value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part && !/^canada$/i.test(part))
    .join(", ");
}

/**
 * Type vu par le technicien : « PM » pour un préventif (cas Maintenance),
 * « Appel » pour un réactif (cas Réparation).
 */
export function typeLabel(type: CallType): { short: string; long: string } {
  return type === "preventif"
    ? { short: "PM", long: "PM (préventif)" }
    : { short: "Appel", long: "Appel (réactif)" };
}

/**
 * Le champ Équipements du cas peut lister plusieurs machines, séparées par
 * une virgule. Chaque machine est « type · modèle · numéro de série ».
 */
export function splitMachines(value: string | undefined): string[] {
  const text = (value ?? "").trim();
  if (!text) return [];
  return text
    .split(/,\s+(?=[^,·]+\s·\s)/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Titre de tâche NetSuite sans le bruit « Sur place 552952 » et « | Site ». */
export function shortTitle(magasin: string): string {
  const cleaned = magasin
    .replace(/^Sur place\s+\d+\s+/i, "")
    .replace(/\s*\|\s*Site\s*$/i, "")
    .trim();
  return cleaned || magasin;
}

/** Descriptif du travail sur une ligne, tronqué. Aucun texte ajouté. */
export function workSummary(details: string | undefined, max = 110): string {
  const flat = (details ?? "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

export const NO_MACHINE_LABEL = "Machine non liée à l'appel dans NetSuite";
export const NO_WORK_LABEL = "Aucun descriptif dans NetSuite";

export type StopPreview = {
  type: CallType;
  typeShort: string;
  typeLong: string;
  title: string;
  caseNumber: string;
  machines: string[];
  work: string;
  workShort: string;
  address: string;
  mapsUrl: string;
};

export function stopPreview(appel: Appel): StopPreview {
  const label = typeLabel(appel.type);
  const address = oneLineAddress(appel.adresse ?? "");
  return {
    type: appel.type,
    typeShort: label.short,
    typeLong: label.long,
    title: shortTitle(appel.magasin),
    caseNumber: appel.numeroCas ?? "",
    machines: splitMachines(appel.equipementDetail),
    work: (appel.details ?? "").replace(/\r\n?/g, "\n").trim(),
    workShort: workSummary(appel.details),
    address,
    mapsUrl: address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
      : "",
  };
}

/** Texte complet pour l'info-bulle d'un arrêt (survol). */
export function stopTooltip(appel: Appel, timeLabel?: string): string {
  const p = stopPreview(appel);
  return [
    [timeLabel, p.typeLong, p.caseNumber].filter(Boolean).join(" · "),
    p.title,
    p.machines.length > 0 ? `Machine : ${p.machines.join(" ; ")}` : NO_MACHINE_LABEL,
    p.work ? `Travaux : ${p.work}` : NO_WORK_LABEL,
    p.address ? `Adresse : ${p.address}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export type MapPoint = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  type: CallType;
  popup: string;
};

/** Points de la carte : seuls les arrêts avec des coordonnées connues. */
export function mapPoints(stops: Array<{ appel: Appel }>): {
  points: MapPoint[];
  missing: string[];
} {
  const points: MapPoint[] = [];
  const missing: string[] = [];
  stops.forEach(({ appel }, index) => {
    if (
      typeof appel.lat === "number" &&
      typeof appel.lng === "number" &&
      Number.isFinite(appel.lat) &&
      Number.isFinite(appel.lng)
    ) {
      points.push({
        id: appel.id,
        label: String(index + 1),
        lat: appel.lat,
        lng: appel.lng,
        type: appel.type,
        popup: stopTooltip(appel),
      });
    } else {
      missing.push(shortTitle(appel.magasin));
    }
  });
  return { points, missing };
}

/** Lien Google Maps d'itinéraire, sans appel d'API (aucune facturation). */
export function stopsDirectionsUrl(
  start: string,
  end: string,
  stops: Array<{ appel: Appel }>,
): string {
  const waypoints = stops
    .map(({ appel }) => oneLineAddress(appel.adresse ?? ""))
    .filter(Boolean);
  const params = new URLSearchParams({
    api: "1",
    origin: start,
    destination: end || start,
    travelmode: "driving",
  });
  if (waypoints.length > 0) params.set("waypoints", waypoints.join("|"));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
