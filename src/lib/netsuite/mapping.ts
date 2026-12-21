import {
  ALL_SKILL_IDS,
  DRUMMONDVILLE_HQ,
  EQUIPMENT,
} from "../guertech/constants";
import { TECH_HOME_BASES } from "../guertech/tech-home-bases";
import type { Appel, CallType, Tech } from "../guertech/types";
import {
  deriveRegion,
  formatPlaceName,
  normalizeLookup,
  normalizePostal,
  normalizeProvince,
  parseAddressText,
  villeFromAddress,
} from "./address";

export { normalizeLookup, villeFromAddress };

/**
 * Comptes génériques, pas des techniciens sur la route :
 * 35274 « Technicien Guertech », 228238 « Technicien Laval ».
 * La synchro prod vers sandbox met 35274 quand la tâche prod n'a personne
 * (Assigned est obligatoire à l'écriture), d'où la règle ci-dessous.
 * 133 : compte de préparation observé sur le sandbox (tâches « Préparation »
 * à 07:00, absent de la liste des techniciens mobiles). Une tâche qui lui
 * est attribuée n'est pas un vrai rendez-vous de route.
 */
export const PLACEHOLDER_TECH_IDS = new Set(["35274", "228238", "133"]);

export type TaskExclusion = "sous-traitant" | "atelier";

/**
 * Règle « tâche non affectée » (vérifiée sur la prod le 2026-11-17) :
 * - cas sous-traité (case à cocher Subcontractor case ou sous-traitant FSM
 *   renseigné) : la tâche est donnée à un sous-traitant, on l'exclut ;
 * - client « Atelier » (production interne) : exclu ;
 * - sinon, personne ou un compte générique : non affectée, à planifier ;
 * - sinon, un vrai technicien Guertech : rendez-vous déjà attribué (fixe).
 */
export function classifyTaskRow(row: Record<string, unknown>): TaskExclusion | null {
  const flag = cell(row, "subcontractor_case").toUpperCase();
  if (flag === "T" || flag === "TRUE" || plainId(cell(row, "subcontractor_id"))) {
    return "sous-traitant";
  }
  if (isAtelierCustomer(cell(row, "customer"), cell(row, "site"))) return "atelier";
  return null;
}

export function isAtelierCustomer(customer: string, site: string): boolean {
  if (normalizeLookup(customer) === "atelier") return true;
  return /(^|\s)atelier\s*\|\s*site\s*$/i.test(site.trim());
}

/** Texte brut du champ Détails (NetSuite renvoie du HTML léger). */
export function cleanDetails(value: string): string {
  return value
    .replace(/^\[Synchro prod[^\]]*\]\s*/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export const TECH_DEPARTMENTS = [
  "Technique",
  "Technicien mobile",
  "Atelier",
] as const;

export type NetsuiteCustomer = {
  id: string;
  name: string;
  email: string;
};

export type NetsuiteItem = {
  id: string;
  name: string;
  itemType: string;
};

export function cell(row: Record<string, unknown>, key: string): string {
  const direct = row[key] ?? row[key.toLowerCase()] ?? row[key.toUpperCase()];
  if (direct == null) return "";
  return String(direct).trim();
}

export function normalizeHeure(value: string): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return "";
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function plainId(value: string): string {
  if (/^\d+$/.test(value)) return value;
  if (/^\d+\.0+$/.test(value)) return value.replace(/\.0+$/, "");
  return value;
}

function firstFilled(...values: string[]): string {
  return values.find((value) => value.trim())?.trim() ?? "";
}

function readLatLng(lat: string, lng: string): { lat: number; lng: number } | null {
  if (!lat || !lng) return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude === 0 && longitude === 0) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { lat: latitude, lng: longitude };
}

export function matchEquipment(name: string): {
  equipement: string;
  equipementId: number;
} {
  const label = name.trim();
  if (!label) return { equipement: "Équipement non précisé", equipementId: 0 };
  const normalized = normalizeLookup(label);
  const exact = EQUIPMENT.find(
    (item) => normalizeLookup(item.name) === normalized,
  );
  if (exact) return { equipement: exact.name, equipementId: exact.id };
  const partial = EQUIPMENT.find((item) => {
    const needle = normalizeLookup(item.name);
    return needle.length >= 4 && normalized.includes(needle);
  });
  if (partial) return { equipement: partial.name, equipementId: partial.id };
  return { equipement: label, equipementId: 0 };
}

function caseType(value: string): CallType | null {
  const code = Number(value);
  if (code === 6) return "preventif";
  if (code === 7) return "reactif";
  return null;
}

function coordinateAddress(lat: string, lng: string): string {
  if (!lat || !lng) return "";
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return "";
  return `${lat},${lng}`;
}

export function mapAppelRow(row: Record<string, unknown>): Appel | null {
  const taskId = plainId(cell(row, "task_id"));
  const type = caseType(cell(row, "case_type"));
  if (!/^\d+$/.test(taskId) || !type) return null;
  if (classifyTaskRow(row)) return null;

  const caseId = plainId(cell(row, "case_id"));
  const caseNumber = cell(row, "casenumber");
  const site = cell(row, "site") || cell(row, "customer") || "Site sans nom";
  const address =
    cell(row, "address") ||
    coordinateAddress(cell(row, "lat"), cell(row, "lng"));
  const parsed = parseAddressText(address);
  const ville = formatPlaceName(
    firstFilled(
      cell(row, "site_city"),
      cell(row, "customer_city"),
      cell(row, "city"),
      parsed.ville,
    ),
  );
  const province =
    normalizeProvince(
      firstFilled(
        cell(row, "site_state"),
        cell(row, "customer_state"),
        cell(row, "state"),
      ),
    ) || parsed.province;
  const postal =
    normalizePostal(
      firstFilled(
        cell(row, "site_zip"),
        cell(row, "customer_zip"),
        cell(row, "zip"),
      ),
    ) || parsed.postal;
  const coords = readLatLng(cell(row, "lat"), cell(row, "lng"));
  const equipment = matchEquipment(cell(row, "asset"));
  const rawTech = plainId(cell(row, "tech_id"));
  const techId =
    rawTech && !PLACEHOLDER_TECH_IDS.has(rawTech) && /^\d+$/.test(rawTech)
      ? rawTech
      : "";
  const heure = normalizeHeure(cell(row, "start_time"));
  const scheduledOn = cell(row, "start_date");
  const openedAt = cell(row, "opened_at") || scheduledOn;
  const title = cell(row, "task_title");
  const equipementDetail = cell(row, "equipment").replace(/\s*\|\s*/g, " · ");
  const details = cleanDetails(cell(row, "details"));
  const statutCas = cell(row, "case_status");
  const priorite = cell(row, "priority_label");

  return {
    id: taskId,
    type,
    magasin: title || (caseNumber ? `${caseNumber} · ${site}` : site),
    adresse: address,
    ville,
    region: deriveRegion({ ville, province, postal }),
    ...(coords ?? {}),
    equipement: equipment.equipement,
    equipementId: equipment.equipementId,
    netsuiteId: /^\d+$/.test(caseId) ? caseId : caseNumber || taskId,
    planifie: Boolean(techId),
    heure,
    techId,
    openedAt,
    ...(scheduledOn ? { scheduledOn } : {}),
    ...(caseNumber ? { numeroCas: caseNumber } : {}),
    site,
    ...(statutCas ? { statutCas } : {}),
    ...(priorite ? { priorite } : {}),
    ...(equipementDetail ? { equipementDetail } : {}),
    ...(details ? { details } : {}),
  };
}

export type AppelExclusions = Record<TaskExclusion, number>;

export function countExclusions(rows: Record<string, unknown>[]): AppelExclusions {
  const counts: AppelExclusions = { "sous-traitant": 0, atelier: 0 };
  const seen = new Set<string>();
  for (const row of rows) {
    const id = plainId(cell(row, "task_id"));
    if (seen.has(id)) continue;
    seen.add(id);
    const reason = classifyTaskRow(row);
    if (reason) counts[reason] += 1;
  }
  return counts;
}

export function mapAppelRows(rows: Record<string, unknown>[]): Appel[] {
  const seen = new Set<string>();
  const appels: Appel[] = [];
  for (const row of rows) {
    const appel = mapAppelRow(row);
    if (!appel || seen.has(appel.id)) continue;
    seen.add(appel.id);
    appels.push(appel);
  }
  return dedupeAppelsByCase(appels);
}

/**
 * Deux tâches « Sur place » NOTSTART sur le même cas (même machine) ne
 * doivent produire qu'un seul appel. Sinon le planificateur place le même
 * travail deux fois, parfois chez deux techniciens le même jour.
 *
 * On garde les deux tâches seulement si elles portent des équipements
 * distincts, ou si ce sont deux rendez-vous déjà attribués à de vrais
 * techniciens à plus d'un jour d'écart (deux visites).
 */
export function dedupeAppelsByCase(appels: Appel[]): Appel[] {
  const groups = new Map<string, Appel[]>();
  for (const appel of appels) {
    const key = appel.netsuiteId || appel.id;
    const group = groups.get(key);
    if (group) group.push(appel);
    else groups.set(key, [appel]);
  }
  const kept: Appel[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    kept.push(...collapseCaseTasks(group));
  }
  const order = new Map(appels.map((appel, index) => [appel.id, index]));
  kept.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return kept;
}

function equipmentKey(appel: Appel): string {
  return (appel.equipementDetail || appel.equipement || "").trim().toLowerCase();
}

function scheduledDay(appel: Appel): string {
  return (appel.scheduledOn ?? "").slice(0, 10);
}

function daysApart(left: string, right: string): number {
  if (!left || !right) return 0;
  const a = Date.parse(`${left}T12:00:00Z`);
  const b = Date.parse(`${right}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.abs(a - b) / 86_400_000;
}

function isDistinctVisit(left: Appel, right: Appel): boolean {
  const leftEquip = equipmentKey(left);
  const rightEquip = equipmentKey(right);
  if (leftEquip && rightEquip && leftEquip !== rightEquip) return true;
  if (
    left.planifie &&
    right.planifie &&
    left.techId &&
    right.techId &&
    daysApart(scheduledDay(left), scheduledDay(right)) > 1
  ) {
    return true;
  }
  return false;
}

function preferTask(left: Appel, right: Appel): Appel {
  const score = (appel: Appel) => {
    let value = 0;
    if (appel.techId) value += 8;
    if (appel.planifie) value += 4;
    if (appel.heure) value += 2;
    if (appel.scheduledOn) value += 1;
    return value;
  };
  const delta = score(right) - score(left);
  if (delta !== 0) return delta > 0 ? right : left;
  return right.id > left.id ? right : left;
}

function collapseCaseTasks(group: Appel[]): Appel[] {
  const clusters: Appel[][] = [];
  for (const appel of group) {
    const host = clusters.find((cluster) =>
      cluster.every((other) => !isDistinctVisit(appel, other)),
    );
    if (host) host.push(appel);
    else clusters.push([appel]);
  }
  return clusters.map((cluster) => cluster.reduce(preferTask));
}

function departmentAllowed(department: string): boolean {
  const normalized = normalizeLookup(department);
  return TECH_DEPARTMENTS.some(
    (name) => normalizeLookup(name) === normalized,
  );
}

export function mapTechRow(row: Record<string, unknown>): Tech | null {
  const id = plainId(cell(row, "id"));
  if (!/^\d+$/.test(id) || PLACEHOLDER_TECH_IDS.has(id)) return null;
  const department = cell(row, "department");
  if (!departmentAllowed(department)) return null;

  const person =
    [cell(row, "firstname"), cell(row, "lastname")].filter(Boolean).join(" ") ||
    cell(row, "entityid") ||
    `Technicien ${id}`;

  const ville = cell(row, "city");
  const location = cell(row, "location");
  // Domicile fixe confirmé par Guertech, sinon dépôt (départ et retour).
  const home = TECH_HOME_BASES[id];
  return {
    id,
    name: `${person} · ${department}`,
    present: false,
    start: home ? home.address : DRUMMONDVILLE_HQ,
    end: home?.returnsHome ? home.address : DRUMMONDVILLE_HQ,
    startHour: "",
    endHour: "",
    hours: 0,
    region: deriveRegion({
      ville,
      province: cell(row, "state"),
      postal: cell(row, "zip"),
      explicit: location,
    }),
    skills: [...ALL_SKILL_IDS, 0],
  };
}

export function mapTechRows(rows: Record<string, unknown>[]): Tech[] {
  const seen = new Set<string>();
  const techs: Tech[] = [];
  for (const row of rows) {
    const tech = mapTechRow(row);
    if (!tech || seen.has(tech.id)) continue;
    seen.add(tech.id);
    techs.push(tech);
  }
  return techs;
}

export function mapCustomerRows(
  rows: Record<string, unknown>[],
): NetsuiteCustomer[] {
  return rows.flatMap((row) => {
    const id = plainId(cell(row, "id"));
    if (!/^\d+$/.test(id)) return [];
    const name =
      cell(row, "companyname") || cell(row, "entityid") || `Client ${id}`;
    return [{ id, name, email: cell(row, "email") }];
  });
}

export function mapItemRows(rows: Record<string, unknown>[]): NetsuiteItem[] {
  return rows.flatMap((row) => {
    const id = plainId(cell(row, "id"));
    if (!/^\d+$/.test(id)) return [];
    const name =
      cell(row, "displayname") || cell(row, "itemid") || `Article ${id}`;
    return [{ id, name, itemType: cell(row, "itemtype") }];
  });
}
