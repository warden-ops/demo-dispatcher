import { onSiteMinutes, parseMinutes } from "./assign";
import {
  addBusinessDays,
  formatDayLabel,
  formatHoursFr,
  formatKmFr,
  workingDaysFrom,
} from "./calendar";
import { SLA } from "./constants";
import { ROAD_WINDOW } from "./optimize";
import type { TravelMatrix } from "./travel";
import { improveRoutes, type LnsStats } from "./improve";
import { nearestAnchor, zoneSoftPenalty, type ProfileMap } from "./tech-profiles";
import type { Appel, RemoteTrip, Tech, Unassigned } from "./types";

const REMOTE_CLUSTER_MIN = 240;
const OVERNIGHT_ONE_WAY_MIN = 300;
const EARLIEST_DEPART_MIN = 5 * 60;
const ZONE_PENALTY_MIN = 45;
const LOAD_WEIGHT = 0.25;
/** Plancher visé d'appels par technicien et par jour. */
export const FLOOR_PER_TECH_DAY = 5;
const FLOOR_PENALTY = 400;
const FLOOR_PENALTY_QUAD = 2000;
const PREVENTIF_VALUE = 1000;
/** Un réactif doit rester plus cher que le plancher de 5 appels. */
const REACTIF_VALUE = 6000;
const SLA_BONUS = 8000;
/** Saut entre deux arrêts au-delà duquel on pénalise (min). */
const JUMP_MIN = 20;
const JUMP_PENALTY = 60;
/** Deux arrêts à au plus 2 min l'un de l'autre : même site. */
const SITE_NEAR_MIN = 2;
const SITE_BONUS = 45;
const SITE_SPLIT_PENALTY = 180;
const SPREAD_WEIGHT = 1;
/** Au-delà, un aller depuis le domicile est un trajet extrême hors secteur. */
const FAR_ONE_WAY_MIN = 110;
const FAR_CLOSER_GAP_MIN = 25;
const FAR_PENALTY_PER_MIN = 6;
/** Durée de la recherche d'amélioration (ms). Le temps limite, pas le nombre d'itérations. */
export const IMPROVE_MS = 8000;
const IMPROVE_ITERATIONS = 60000;
/** Durée minimale gardée quand deux rendez-vous fixes sont rapprochés (min). */
export const BOOKED_GAP_FLOOR = { reactif: 60, preventif: 30 };

export type PlannedStop = {
  appel: Appel;
  minutesOnSite: number;
  pinned: boolean;
  reason: string;
  driveMin: number;
  driveKm: number;
  arriveMin: number;
  leaveMin: number;
  /** Heure NetSuite d'origine si le rendez-vous a été avancé. */
  originalHeure?: string;
  /** Avertissement si ce rendez-vous impose un retour après 17 h. */
  overtimeWarning?: string;
};

export type PlannedRoute = {
  techId: string;
  date: string;
  stops: PlannedStop[];
  totalDriveMin: number;
  totalDriveKm: number;
  returnDriveMin: number;
  returnDriveKm: number;
  finishMin: number;
  /** Départ du dépôt. Avant 8 h seulement pour arriver à un rendez-vous fixe. */
  departMin: number;
  /** Retour après 17 h imposé par un rendez-vous fixe NetSuite. */
  bookedOvertime?: boolean;
  overtimeWarning?: string;
};

export type SolveResult = {
  days: Array<{ date: string; routes: PlannedRoute[] }>;
  unassigned: Unassigned[];
  remoteTrips: RemoteTrip[];
  stats: {
    driveMin: number;
    driveKm: number;
    served: number;
    reactivesServed: number;
    reactives: number;
    slaMisses: number;
    remoteCalls: number;
    elapsedMs: number;
    overtimeRoutes: number;
    /** Journées qui dépassent seulement à cause de rendez-vous fixes déjà pris. */
    bookedOvertimeRoutes?: number;
    floor?: FloorStats;
  };
};

export type FloorStats = {
  /** Plancher visé par technicien et par jour. */
  target: number;
  techDays: number;
  underFloor: Array<{ techId: string; date: string; count: number; reason: string }>;
  minPerTechDay: number;
  search: LnsStats;
};

export type SolveInput = {
  calls: Appel[];
  techs: Tech[];
  matrix: TravelMatrix;
  startDate: string;
  horizonDays?: number;
  pmQuotaPerDay?: number;
  durations?: { preventif: number; reactif: number };
  allowOvertime?: boolean;
  moveAssigned?: boolean;
  budgetMs?: number;
  /** Secteurs habituels par technicien (pénalité douce). Absent : aucune pénalité. */
  profiles?: ProfileMap;
  /** Techniciens gardés seulement pour les rendez-vous qui leur sont déjà attribués. */
  pinOnlyTechIds?: string[];
  /** Journée de travail (minutes depuis minuit). Défaut 8 h à 17 h, route comprise. */
  workday?: { start: number; end: number };
  /** Plancher visé d'appels par technicien et par jour (défaut 5). */
  floorPerTechDay?: number;
  /** Temps maximal de la recherche d'amélioration (ms). 0 : désactivée. */
  improveMs?: number;
  /** Nombre maximal d'itérations de la recherche (résultat reproductible). */
  improveIterations?: number;
  /** Graine de la recherche (résultat reproductible). */
  improveSeed?: number;
  /**
   * Rendez-vous fixes rapprochés d'un même technicien : la durée sur place du
   * premier est ramenée à l'écart réservé jusqu'au suivant (trajet déduit),
   * sans descendre sous ce plancher. null : durées normales (ancien comportement).
   */
  bookedGapFloor?: { reactif: number; preventif: number } | null;
  floorPenalty?: number;
  floorPenaltyQuad?: number;
  reactifValue?: number;
  /** Valeur ajoutée à un réactif encore dans son délai SLA (le plancher ne doit jamais le faire sauter). */
  slaBonus?: number;
};

type MutableRoute = {
  tech: number;
  day: number;
  stops: number[];
  drive: number;
  driveKm: number;
  finish: number;
  depart: number;
};

function at(values: Float64Array, size: number, from: number, to: number): number {
  return values[from * size + to];
}

export function solveVrp(input: SolveInput): SolveResult {
  const started = Date.now();
  const calls = input.calls;
  const techs = input.techs;
  const callCount = calls.length;
  const techCount = techs.length;
  const days = workingDaysFrom(input.startDate, input.horizonDays ?? 5);
  const quota = input.pmQuotaPerDay ?? 40;
  const durations = input.durations;
  const matrix = input.matrix;
  const size = matrix.size;
  const emptyStats = {
    driveMin: 0,
    driveKm: 0,
    served: 0,
    reactivesServed: 0,
    reactives: 0,
    slaMisses: 0,
    remoteCalls: 0,
    elapsedMs: 0,
    overtimeRoutes: 0,
  };

  if (techCount === 0) {
    return {
      days: [],
      unassigned: calls.map((appel) => ({
        appel,
        reason: "Aucun technicien présent.",
      })),
      remoteTrips: [],
      stats: { ...emptyStats, elapsedMs: Date.now() - started },
    };
  }

  if (days.length === 0 || size < callCount + techCount) {
    return {
      days: [],
      unassigned: calls.map((appel) => ({
        appel,
        reason: "Planification impossible (horizon ou matrice de trajet).",
      })),
      remoteTrips: [],
      stats: { ...emptyStats, elapsedMs: Date.now() - started },
    };
  }

  // Matrice : appels, puis départ de chaque technicien, puis (optionnel) son
  // point d'arrivée. Sans points d'arrivée, le retour se fait au départ.
  const separateEnds = size === callCount + 2 * techCount;
  const startNode = (tech: number) => callCount + tech;
  const endNode = (tech: number) =>
    separateEnds ? callCount + techCount + tech : callCount + tech;

  const dayStart = new Int16Array(techCount);
  const dayEnd = new Int16Array(techCount);
  for (let tech = 0; tech < techCount; tech += 1) {
    const item = techs[tech];
    const dayOpen = input.workday?.start ?? 8 * 60;
    const dayClose = input.workday?.end ?? 17 * 60;
    let start = parseMinutes(item.startHour || ROAD_WINDOW.start);
    start = Math.max(dayOpen, input.workday ? Math.min(start, dayOpen) : start);
    let end = parseMinutes(item.endHour || ROAD_WINDOW.softEnd);
    if (input.allowOvertime) end = Math.max(end, dayClose) + 120;
    else end = input.workday ? dayClose : Math.min(end, dayClose);
    if (end < start + 60) end = start + 60;
    dayStart[tech] = start;
    dayEnd[tech] = end;
  }

  const service = new Int16Array(callCount);
  const heureMin = new Int16Array(callCount);
  const isPinned = new Uint8Array(callCount);
  const locked = new Int16Array(callCount).fill(-1);
  const overdue = new Uint8Array(callCount);
  const deadlineDay = new Int16Array(callCount).fill(days.length - 1);
  const techById = new Map(techs.map((tech, index) => [tech.id, index]));
  const regionIds = new Map<string, number>();
  const regionIdOf = (value: string) => {
    const key = value.trim();
    if (!key) return 0;
    const existing = regionIds.get(key);
    if (existing != null) return existing;
    const id = regionIds.size + 1;
    regionIds.set(key, id);
    return id;
  };
  const techRegion = techs.map((tech) => regionIdOf(tech.region));
  const callRegion = calls.map((appel) => regionIdOf(appel.region));
  const covered = new Uint8Array(regionIds.size + 1);
  for (const region of techRegion) {
    if (region !== 0) covered[region] = 1;
  }

  const pinKind = new Array<"hard" | "replan" | "later" | "none">(callCount).fill(
    "none",
  );
  const pinDay = new Int16Array(callCount).fill(-1);
  for (let index = 0; index < callCount; index += 1) {
    const appel = calls[index];
    service[index] = onSiteMinutes(appel.type, durations);
    const when = (appel.scheduledOn ?? "").slice(0, 10);
    if (appel.planifie && !when) {
      pinKind[index] = "hard";
      pinDay[index] = 0;
    } else if (appel.planifie && when < days[0]) {
      pinKind[index] = "replan";
    } else if (appel.planifie) {
      const day = days.indexOf(when);
      if (day >= 0) {
        pinKind[index] = "hard";
        pinDay[index] = day;
      } else {
        pinKind[index] = "later";
      }
    }
    if (pinKind[index] === "hard" && appel.heure) {
      isPinned[index] = 1;
      heureMin[index] = parseMinutes(appel.heure);
    }
    const due = addBusinessDays(appel.openedAt || input.startDate, SLA.reactif.delayDays);
    if (appel.type === "reactif") {
      if (due < days[0]) overdue[index] = 1;
      else {
        let maxDay = -1;
        for (let day = 0; day < days.length; day += 1) {
          if (days[day] <= due) maxDay = day;
        }
        deadlineDay[index] = maxDay;
      }
    }
    const owner = techById.get(appel.techId);
    // Un rendez-vous fixe reste sur son technicien, sauf si le répartiteur
    // a explicitement demandé de déplacer les tâches déjà attribuées.
    if (pinKind[index] === "hard" && owner != null && !input.moveAssigned) {
      locked[index] = owner;
    } else if (!input.moveAssigned && appel.techId && owner != null && pinKind[index] !== "replan") {
      locked[index] = owner;
    }
  }

  // Filet de sécurité : deux tâches du même cas ne doivent jamais entrer
  // toutes les deux dans le solveur (le mapping déduplique déjà).
  const duplicate = new Uint8Array(callCount);
  const seenCase = new Map<string, number>();
  for (let index = 0; index < callCount; index += 1) {
    const appel = calls[index];
    const key = `${appel.netsuiteId}|${(appel.equipementDetail || appel.equipement || "").trim().toLowerCase()}`;
    if (!appel.netsuiteId) continue;
    const previous = seenCase.get(key);
    if (previous == null) {
      seenCase.set(key, index);
      continue;
    }
    const keep = preferSolverTask(calls[previous], appel) === appel ? index : previous;
    const drop = keep === index ? previous : index;
    duplicate[drop] = 1;
    seenCase.set(key, keep);
  }

  const skillOk = new Uint8Array(techCount * callCount);
  for (let tech = 0; tech < techCount; tech += 1) {
    const skills = techs[tech].skills;
    const open = !skills || skills.length === 0;
    for (let call = 0; call < callCount; call += 1) {
      skillOk[tech * callCount + call] = open || skills.includes(calls[call].equipementId) ? 1 : 0;
    }
  }

  const zoneAllows = (tech: number, call: number): boolean => {
    if (techRegion[tech] === 0) return true;
    if (callRegion[call] === 0) return true;
    return techRegion[tech] === callRegion[call];
  };
  const pinOnly = new Uint8Array(techCount);
  for (const id of input.pinOnlyTechIds ?? []) {
    const index = techById.get(id);
    if (index != null) pinOnly[index] = 1;
  }
  const softZone = new Float32Array(techCount * callCount);
  if (input.profiles) {
    for (let tech = 0; tech < techCount; tech += 1) {
      const profile = input.profiles[techs[tech].id];
      if (!profile) continue;
      for (let call = 0; call < callCount; call += 1) {
        softZone[tech * callCount + call] = zoneSoftPenalty(profile, calls[call]);
      }
    }
  }
  const homeMinutes = (tech: number, call: number) =>
    at(matrix.minutes, size, startNode(tech), call);

  /** Un tech loin ne prend pas un appel si un collègue part nettement plus près. */
  const closerTechExists = (tech: number, call: number): boolean => {
    const mine = homeMinutes(tech, call);
    if (mine <= FAR_ONE_WAY_MIN) return false;
    for (let other = 0; other < techCount; other += 1) {
      if (other === tech || pinOnly[other]) continue;
      if (skillOk[other * callCount + call] !== 1) continue;
      if (!zoneAllows(other, call)) continue;
      if (homeMinutes(other, call) + FAR_CLOSER_GAP_MIN < mine) return true;
    }
    return false;
  };

  const canTake = (tech: number, call: number): boolean =>
    skillOk[tech * callCount + call] === 1 &&
    zoneAllows(tech, call) &&
    (pinOnly[tech] === 0 || locked[call] === tech) &&
    (locked[call] === tech || !closerTechExists(tech, call));

  const remote = new Uint8Array(callCount);
  for (let call = 0; call < callCount; call += 1) {
    if (pinKind[call] === "hard" || pinKind[call] === "later") continue;
    let fits = false;
    for (let tech = 0; tech < techCount; tech += 1) {
      const outbound = at(matrix.minutes, size, startNode(tech), call);
      const inbound = at(matrix.minutes, size, call, endNode(tech));
      if (dayStart[tech] + outbound + service[call] + inbound <= dayEnd[tech]) {
        fits = true;
        break;
      }
    }
    if (!fits) remote[call] = 1;
  }

  // Rendez-vous fixes rapprochés : le répartiteur a déjà réservé l'heure du
  // suivant. Sans ajustement, la durée par défaut (120 min pour un réactif)
  // rend le rendez-vous suivant impossible et il sort du plan.
  const bookedFit = new Uint8Array(callCount);
  const gapFloor =
    input.bookedGapFloor === undefined ? BOOKED_GAP_FLOOR : input.bookedGapFloor;
  if (gapFloor) {
    const groups = new Map<string, number[]>();
    for (let index = 0; index < callCount; index += 1) {
      if (pinKind[index] !== "hard" || !isPinned[index] || heureMin[index] <= 0) continue;
      const tech = techById.get(calls[index].techId);
      if (tech == null) continue;
      const key = `${tech}:${pinDay[index]}`;
      const group = groups.get(key);
      if (group) group.push(index);
      else groups.set(key, [index]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => heureMin[a] - heureMin[b]);
      for (let k = 0; k + 1 < group.length; k += 1) {
        const current = group[k];
        const next = group[k + 1];
        const room = Math.floor(
          heureMin[next] - heureMin[current] - at(matrix.minutes, size, current, next),
        );
        const floor = calls[current].type === "reactif" ? gapFloor.reactif : gapFloor.preventif;
        if (room < service[current] && room >= floor) {
          service[current] = room;
          bookedFit[current] = 1;
        }
      }
    }
  }

  const flexed = new Uint8Array(callCount);
  const timedPin = (id: number) =>
    flexed[id] === 0 && isPinned[id] === 1 && heureMin[id] > 0;

  const siteKeys = calls.map((appel) => {
    const site = (appel.site || "").trim().toLowerCase();
    const ville = (appel.ville || "").trim().toLowerCase();
    if (site) return `site:${site}|${ville}`;
    if (appel.lat != null && appel.lng != null) {
      // 3 décimales ≈ 100 m : assez pour recoller un même magasin géocodé
      // deux fois, trop serré pour fusionner deux commerces d'une même ville.
      return `geo:${appel.lat.toFixed(3)},${appel.lng.toFixed(3)}`;
    }
    const magasin = (appel.magasin || "")
      .replace(/^sur place\s+\d+\s+/i, "")
      .replace(/\s*\|\s*site\s*$/i, "")
      .trim()
      .toLowerCase();
    return magasin || ville ? `name:${magasin}|${ville}` : "";
  });
  const siteKeyOf = (call: number): string => siteKeys[call] ?? "";

  const simulate = (
    stops: number[],
    tech: number,
    depart: number,
  ): {
    driveMin: number;
    driveKm: number;
    finish: number;
    depart: number;
    missedBy: number;
  } | null => {
    const depot = startNode(tech);
    const home = endNode(tech);
    const end = dayEnd[tech];
    if (stops.length === 0) {
      return { driveMin: 0, driveKm: 0, finish: depart, depart, missedBy: 0 };
    }
    let time = depart;
    let prev = depot;
    let driveMin = 0;
    let driveKm = 0;
    let missedBy = 0;
    for (const id of stops) {
      const travel = at(matrix.minutes, size, prev, id);
      const dist = at(matrix.km, size, prev, id);
      let arrival = time + travel;
      driveMin += travel;
      driveKm += dist;
      if (timedPin(id)) {
        const heure = heureMin[id];
        if (arrival > heure) missedBy = Math.max(missedBy, arrival - heure);
        else if (heure > arrival) arrival = heure;
      }
      const leave = arrival + service[id];
      if (!timedPin(id) && leave > end) return null;
      time = leave;
      prev = id;
    }
    const back = at(matrix.minutes, size, prev, home);
    const finish = time + back;
    const last = stops[stops.length - 1];
    if (finish > end && !timedPin(last)) return null;
    return {
      driveMin: driveMin + back,
      driveKm: driveKm + at(matrix.km, size, prev, home),
      finish,
      depart,
      missedBy,
    };
  };

  // Limite de la journée : 8 h à 17 h, ou plus si des rendez-vous fixes
  // (à eux seuls) l'imposent déjà.
  const boundCache = new Map<string, { finish: number; span: number; depart: number }>();
  const workBound = (stops: number[], tech: number) => {
    const normal = { finish: dayEnd[tech], span: dayEnd[tech] - dayStart[tech], depart: dayStart[tech] };
    const pins = stops.filter((id) => timedPin(id));
    if (pins.length === 0) return normal;
    const key = `${tech}:${pins.join(",")}`;
    const cached = boundCache.get(key);
    if (cached) return cached;
    let forced = simulate(pins, tech, dayStart[tech]);
    if (forced && forced.missedBy > 0) {
      forced = simulate(pins, tech, Math.max(EARLIEST_DEPART_MIN, dayStart[tech] - forced.missedBy));
    }
    const bound = forced
      ? {
          finish: Math.max(normal.finish, forced.finish),
          span: Math.max(normal.span, forced.finish - forced.depart),
          depart: Math.min(normal.depart, forced.depart),
        }
      : normal;
    boundCache.set(key, bound);
    return bound;
  };

  const evaluate = (
    stops: number[],
    tech: number,
  ): { driveMin: number; driveKm: number; finish: number; depart: number } | null => {
    const start = dayStart[tech];
    let simulated = simulate(stops, tech, start);
    if (simulated && simulated.missedBy > 0) {
      const earlier = Math.max(EARLIEST_DEPART_MIN, start - simulated.missedBy);
      simulated = simulate(stops, tech, earlier);
    }
    if (!simulated || simulated.missedBy > 0) return null;
    // Journée de travail : dès qu'un appel est ajouté par le planificateur
    // (pas un rendez-vous à heure fixe), retour avant la fin de journée et
    // durée totale au plus égale à la journée normale. Si les rendez-vous
    // fixes à eux seuls dépassent déjà, les appels ajoutés ne doivent pas
    // allonger la journée davantage.
    if (stops.some((id) => !timedPin(id))) {
      const bound = workBound(stops, tech);
      if (simulated.finish > bound.finish + 0.01) return null;
      if (simulated.finish - simulated.depart > bound.span + 0.01) return null;
      // Pas de départ plus tôt que ce que les rendez-vous fixes imposent déjà :
      // un appel ajouté avant 8 h n'est jamais proposé.
      if (simulated.depart < bound.depart - 0.01) return null;
    }
    return simulated;
  };

  const routes: MutableRoute[] = [];
  for (let day = 0; day < days.length; day += 1) {
    for (let tech = 0; tech < techCount; tech += 1) {
      routes.push({
        tech,
        day,
        stops: [],
        drive: 0,
        driveKm: 0,
        finish: dayStart[tech],
        depart: dayStart[tech],
      });
    }
  }
  const routeAt = (day: number, tech: number) => routes[day * techCount + tech];
  const pmCount = new Int16Array(days.length);
  const unassigned: Unassigned[] = [];
  const placed = new Uint8Array(callCount);

  const commit = (
    route: MutableRoute,
    stops: number[],
    evaluated: { driveMin: number; driveKm: number; finish: number; depart: number },
  ) => {
    route.stops = stops;
    route.drive = evaluated.driveMin;
    route.driveKm = evaluated.driveKm;
    route.finish = evaluated.finish;
    route.depart = evaluated.depart;
  };

  const pins = calls
    .map((appel, index) => ({ appel, index }))
    .filter((item) => item.appel.planifie && !remote[item.index] && !duplicate[item.index])
    .sort((a, b) => {
      const heure = parseMinutes(a.appel.heure || "99:00") - parseMinutes(b.appel.heure || "99:00");
      if (heure !== 0) return heure;
      return a.appel.id < b.appel.id ? -1 : 1;
    });

  const placeTimedPin = (index: number, tech: number, day: number) => {
    const route = routeAt(day, tech);
    const next = route.stops.concat(index);
    const evaluated = evaluate(next, tech);
    if (!evaluated) return false;
    commit(route, next, evaluated);
    placed[index] = 1;
    return true;
  };

  for (let index = 0; index < callCount; index += 1) {
    if (!duplicate[index]) continue;
    unassigned.push({
      appel: calls[index],
      reason: "Doublon du même cas : une seule tâche est planifiée.",
    });
    placed[index] = 1;
  }

  for (let index = 0; index < callCount; index += 1) {
    if (pinKind[index] !== "later") continue;
    const when = calls[index].scheduledOn;
    unassigned.push({
      appel: calls[index],
      reason: `Rendez-vous le ${when}, hors de cet horizon.`,
    });
    placed[index] = 1;
  }

  const pinForcesLateReturn = (index: number, tech: number): boolean => {
    const leave = heureMin[index] + service[index];
    const back = at(matrix.minutes, size, index, endNode(tech));
    return leave + back > dayEnd[tech] + 0.01;
  };

  const tryFlexLatePin = (index: number, day: number, named: number | undefined): boolean => {
    const previousLocked = locked[index];
    const previousPinned = isPinned[index];
    flexed[index] = 1;
    isPinned[index] = 0;
    if (named != null && !input.moveAssigned) locked[index] = named;
    const choice = chooseInsertion(index, false, 400, day);
    if (choice) {
      commit(routeAt(choice.day, choice.tech), choice.stops, choice.evaluated);
      placed[index] = 1;
      locked[index] = previousLocked;
      return true;
    }
    flexed[index] = 0;
    isPinned[index] = previousPinned;
    locked[index] = previousLocked;
    return false;
  };

  const bestTimedTech = (index: number, day: number, named: number | undefined): number | null => {
    const candidates: number[] = [];
    if (named != null) candidates.push(named);
    if (input.moveAssigned || named == null) {
      for (let tech = 0; tech < techCount; tech += 1) {
        if (pinOnly[tech] && tech !== named) continue;
        if (!candidates.includes(tech)) candidates.push(tech);
      }
    }
    let best: { tech: number; score: number } | null = null;
    for (const tech of candidates) {
      if (named != null && tech !== named && !canTake(tech, index) && locked[index] !== tech) {
        if (!skillOk[tech * callCount + index] || !zoneAllows(tech, index)) continue;
      }
      if (tech !== named && !canTake(tech, index) && named != null) continue;
      const route = routeAt(day, tech);
      const next = route.stops.concat(index);
      const evaluated = evaluate(next, tech);
      if (!evaluated) continue;
      const score =
        assignmentScore(evaluated.driveMin, evaluated.finish, tech, next, day) +
        homeMinutes(tech, index);
      const namedBias = named != null && tech === named ? -12 : 0;
      const total = score + namedBias;
      if (!best || total < best.score - 0.5) best = { tech, score: total };
    }
    return best?.tech ?? null;
  };

  const dayAllowed = (call: number, day: number): boolean => {
    if (calls[call].type !== "reactif") return true;
    if (overdue[call]) return true;
    return day <= deadlineDay[call];
  };

  const zonePenalty = (tech: number, call: number): number => {
    const soft = softZone[tech * callCount + call];
    const region = callRegion[call];
    if (region === 0 || !covered[region]) return soft;
    return soft + (techRegion[tech] === region ? 0 : ZONE_PENALTY_MIN);
  };

  const jumpPenalty = (stops: number[]): number => {
    let penalty = 0;
    for (let index = 1; index < stops.length; index += 1) {
      const leg = at(matrix.minutes, size, stops[index - 1], stops[index]);
      if (leg > JUMP_MIN) penalty += JUMP_PENALTY;
    }
    return penalty;
  };

  const siteBonus = (stops: number[]): number => {
    let bonus = 0;
    for (let index = 1; index < stops.length; index += 1) {
      const prev = stops[index - 1];
      const id = stops[index];
      const near = at(matrix.minutes, size, prev, id) <= SITE_NEAR_MIN;
      const same = siteKeys[prev] !== "" && siteKeys[prev] === siteKeys[id];
      if (near || same) bonus += SITE_BONUS;
    }
    return bonus;
  };

  const spreadPenalty = (stops: number[]): number => {
    let span = 0;
    for (let index = 1; index < stops.length; index += 1) {
      span = Math.max(span, at(matrix.minutes, size, stops[index - 1], stops[index]));
    }
    return span * SPREAD_WEIGHT;
  };

  const farPenalty = (tech: number, stops: number[]): number => {
    let penalty = 0;
    for (const id of stops) {
      const outbound = homeMinutes(tech, id);
      if (outbound > FAR_ONE_WAY_MIN) {
        penalty += (outbound - FAR_ONE_WAY_MIN) * FAR_PENALTY_PER_MIN;
      }
    }
    return penalty;
  };

  const siteSplitPenalty = (day: number, tech: number, stops: number[]): number => {
    const keys = new Set(stops.map(siteKeyOf).filter(Boolean));
    if (keys.size === 0) return 0;
    let penalty = 0;
    for (let other = 0; other < techCount; other += 1) {
      if (other === tech) continue;
      for (const id of routeAt(day, other).stops) {
        if (keys.has(siteKeyOf(id))) penalty += SITE_SPLIT_PENALTY;
      }
    }
    return penalty;
  };

  const assignmentScore = (
    driveMin: number,
    finish: number,
    tech: number,
    stops: number[],
    day?: number,
  ): number => {
    const load = stops.length === 0 ? 0 : finish - dayStart[tech];
    let zone = 0;
    for (const id of stops) zone += zonePenalty(tech, id);
    return (
      driveMin +
      zone +
      load * LOAD_WEIGHT +
      jumpPenalty(stops) +
      spreadPenalty(stops) +
      farPenalty(tech, stops) -
      siteBonus(stops) +
      (day == null ? 0 : siteSplitPenalty(day, tech, stops))
    );
  };

  type Choice = {
    day: number;
    tech: number;
    pos: number;
    extra: number;
    load: number;
    stops: number[];
    evaluated: { driveMin: number; driveKm: number; finish: number; depart: number };
  };

  const chooseInsertion = (
    call: number,
    asPreventif: boolean,
    dayBias = 4,
    onlyDay?: number,
  ): Choice | null => {
    const choices: Choice[] = [];
    for (let day = 0; day < days.length; day += 1) {
      if (onlyDay != null && day !== onlyDay) continue;
      if (!dayAllowed(call, day)) continue;
      if (asPreventif && pmCount[day] >= quota) continue;
      for (let tech = 0; tech < techCount; tech += 1) {
        if (locked[call] >= 0 && locked[call] !== tech) continue;
        if (!canTake(tech, call)) continue;
        const route = routeAt(day, tech);
        const penalty = overdue[call] ? day * 400 : day * dayBias;
        const currentScore = assignmentScore(
          route.drive,
          route.finish,
          tech,
          route.stops,
          day,
        );
        for (let pos = 0; pos <= route.stops.length; pos += 1) {
          const next = route.stops.slice();
          next.splice(pos, 0, call);
          const evaluated = evaluate(next, tech);
          if (!evaluated) continue;
          choices.push({
            day,
            tech,
            pos,
            extra:
              assignmentScore(evaluated.driveMin, evaluated.finish, tech, next, day) -
              currentScore +
              penalty,
            load: route.stops.length === 0 ? 0 : route.finish - dayStart[tech],
            stops: next,
            evaluated,
          });
        }
      }
    }
    if (choices.length === 0) return null;
    let best = choices[0];
    for (const choice of choices.slice(1)) {
      const better =
        choice.extra < best.extra - 0.5 ||
        (Math.abs(choice.extra - best.extra) <= 0.5 &&
          (choice.load < best.load ||
            (choice.load === best.load &&
              (choice.day < best.day ||
                (choice.day === best.day &&
                  (choice.tech < best.tech ||
                    (choice.tech === best.tech && choice.pos < best.pos)))))));
      if (better) best = choice;
    }
    return best;
  };

  const explainSkip = (call: number, asPreventif: boolean): string => {
    let skilled = false;
    let zoned = false;
    for (let tech = 0; tech < techCount; tech += 1) {
      if (locked[call] >= 0 && locked[call] !== tech) continue;
      if (skillOk[tech * callCount + call] !== 1) continue;
      skilled = true;
      if (zoneAllows(tech, call)) zoned = true;
    }
    if (!skilled) return "Compétence équipement manquante.";
    if (!zoned) {
      return `Hors de la zone des techniciens (${calls[call].region}).`;
    }
    const counts = [...pmCount];
    if (asPreventif && counts.every((count) => count >= quota)) {
      return "Quota de préventifs atteint.";
    }
    if (calls[call].type === "reactif" && overdue[call]) {
      return "Délai SLA déjà dépassé et aucune journée n'a de place avant 17 h.";
    }
    if (calls[call].type === "reactif") {
      return "Aucun créneau avant la fin du délai SLA et avant 17 h.";
    }
    if (asPreventif && counts.some((count) => count >= quota)) {
      return "Journées restantes pleines avant 17 h. Le quota est déjà atteint sur les journées qui avaient encore du temps.";
    }
    return "Aucun créneau avant 17 h, retour au dépôt inclus.";
  };

  for (const pin of pins) {
    if (placed[pin.index]) continue;
    if (pinKind[pin.index] !== "hard" || !pin.appel.heure) continue;
    const named = techById.get(pin.appel.techId);
    const day = pinDay[pin.index];
    if (pin.appel.techId && named == null) {
      unassigned.push({
        appel: pin.appel,
        reason: "Rendez-vous planifié : le technicien n'est pas présent.",
      });
      continue;
    }
    const lateTech = named ?? 0;
    if (pinForcesLateReturn(pin.index, lateTech) && tryFlexLatePin(pin.index, day, named)) {
      continue;
    }
    const chosen = bestTimedTech(pin.index, day, named);
    if (chosen != null && placeTimedPin(pin.index, chosen, day)) continue;
    if (named != null && chosen !== named && placeTimedPin(pin.index, named, day)) continue;
    unassigned.push({
      appel: pin.appel,
      reason: `Rendez-vous planifié incompatible avec un départ dès 5 h et un retour après ${ROAD_WINDOW.softEndLabel}.`,
    });
  }

  const replanOrder = calls
    .map((appel, index) => ({ appel, index }))
    .filter((item) => pinKind[item.index] === "replan" && !placed[item.index] && !remote[item.index] && !duplicate[item.index])
    .sort((a, b) => (a.appel.scheduledOn ?? "").localeCompare(b.appel.scheduledOn ?? "") || (a.appel.id < b.appel.id ? -1 : 1));
  for (const item of replanOrder) {
    const owner = techById.get(item.appel.techId);
    if (owner != null) locked[item.index] = owner;
    let choice = chooseInsertion(item.index, false, 400);
    if (!choice && owner != null) {
      locked[item.index] = -1;
      choice = chooseInsertion(item.index, false, 400);
    }
    if (!choice) {
      unassigned.push({
        appel: item.appel,
        reason: "RDV à replanifier : aucun créneau avant 17 h.",
      });
      continue;
    }
    commit(routeAt(choice.day, choice.tech), choice.stops, choice.evaluated);
    placed[item.index] = 1;
  }

  for (let index = 0; index < callCount; index += 1) {
    const appel = calls[index];
    if (pinKind[index] !== "hard" || appel.heure || placed[index] || duplicate[index]) continue;
    const choice = chooseInsertion(index, false, 400);
    if (!choice) {
      unassigned.push({
        appel,
        reason: "Rendez-vous sans heure : aucun créneau dans la fenêtre 8 h–17 h.",
      });
      continue;
    }
    commit(routeAt(choice.day, choice.tech), choice.stops, choice.evaluated);
    placed[index] = 1;
  }

  const reactives = calls
    .map((appel, index) => ({ appel, index }))
    .filter(
      (item) =>
        item.appel.type === "reactif" &&
        !item.appel.planifie &&
        !remote[item.index] &&
        !placed[item.index] &&
        !duplicate[item.index],
    )
    .sort((a, b) => {
      if (overdue[a.index] !== overdue[b.index]) return overdue[b.index] - overdue[a.index];
      const dueA = addBusinessDays(a.appel.openedAt || input.startDate, SLA.reactif.delayDays);
      const dueB = addBusinessDays(b.appel.openedAt || input.startDate, SLA.reactif.delayDays);
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      return a.appel.id < b.appel.id ? -1 : 1;
    });

  for (const item of reactives) {
    const choice = chooseInsertion(item.index, false);
    if (!choice) {
      unassigned.push({ appel: item.appel, reason: explainSkip(item.index, false) });
      continue;
    }
    commit(routeAt(choice.day, choice.tech), choice.stops, choice.evaluated);
    placed[item.index] = 1;
  }

  const preventifs: number[] = [];
  for (let index = 0; index < callCount; index += 1) {
    if (calls[index].type !== "preventif" || calls[index].planifie) continue;
    if (remote[index] || placed[index] || duplicate[index]) continue;
    preventifs.push(index);
  }
  const failed = new Set<number>();
  while (preventifs.some((index) => !failed.has(index) && !placed[index])) {
    let pick = -1;
    let bestDist = Infinity;
    let bestId = "";
    for (const index of preventifs) {
      if (failed.has(index) || placed[index]) continue;
      let dist = Infinity;
      for (const route of routes) {
        for (const stop of route.stops) {
          dist = Math.min(dist, at(matrix.km, size, index, stop));
        }
      }
      if (!Number.isFinite(dist) || dist === Infinity) {
        for (let tech = 0; tech < techCount; tech += 1) {
          if (!canTake(tech, index)) continue;
          dist = Math.min(dist, at(matrix.km, size, startNode(tech), index));
        }
      }
      const id = calls[index].id;
      if (
        dist < bestDist - 0.05 ||
        (Math.abs(dist - bestDist) <= 0.05 && (pick < 0 || id < bestId))
      ) {
        bestDist = dist;
        pick = index;
        bestId = id;
      }
    }
    if (pick < 0) break;
    const choice = chooseInsertion(pick, true);
    if (!choice) {
      failed.add(pick);
      unassigned.push({ appel: calls[pick], reason: explainSkip(pick, true) });
      continue;
    }
    commit(routeAt(choice.day, choice.tech), choice.stops, choice.evaluated);
    placed[pick] = 1;
    pmCount[choice.day] += 1;
  }

  const searchDeadline = started + Math.min(900, input.budgetMs ?? 900);
  const totalDrive = () => routes.reduce((sum, route) => sum + route.drive, 0);

  const twoOpt = (): boolean => {
    let improved = false;
    for (const route of routes) {
      if (route.stops.length < 3) continue;
      let guard = 0;
      while (guard < 4 && Date.now() < searchDeadline) {
        guard += 1;
        let bestStops: number[] | null = null;
        let best = route.drive;
        let bestEval: {
          driveMin: number;
          driveKm: number;
          finish: number;
          depart: number;
        } | null = null;
        for (let left = 0; left < route.stops.length - 1; left += 1) {
          for (let right = left + 1; right < route.stops.length; right += 1) {
            let blocked = false;
            for (let cursor = left; cursor <= right; cursor += 1) {
              if (isPinned[route.stops[cursor]]) blocked = true;
            }
            if (blocked) continue;
            const next = route.stops.slice();
            const segment = next.slice(left, right + 1).reverse();
            next.splice(left, segment.length, ...segment);
            const evaluated = evaluate(next, route.tech);
            if (evaluated && evaluated.driveMin <= best - 1) {
              best = evaluated.driveMin;
              bestStops = next;
              bestEval = evaluated;
            }
          }
        }
        if (!bestStops || !bestEval) break;
        commit(route, bestStops, bestEval);
        improved = true;
      }
    }
    return improved;
  };

  const relocate = (maxLength: number): boolean => {
    let bestDelta = 0;
    let apply: (() => void) | null = null;
    for (const source of routes) {
      if (Date.now() >= searchDeadline) break;
      for (let start = 0; start < source.stops.length; start += 1) {
        for (let length = 1; length <= maxLength && start + length <= source.stops.length; length += 1) {
          const chain = source.stops.slice(start, start + length);
          if (chain.some((id) => isPinned[id])) continue;
          if (length > 1) {
            const span = at(matrix.km, size, chain[0], chain[chain.length - 1]);
            if (span > 25) continue;
          }
          for (const target of routes) {
            if (target !== source && target.day !== source.day) continue;
            if (
              chain.some(
                (id) =>
                  (locked[id] >= 0 && locked[id] !== target.tech) ||
                  !canTake(target.tech, id) ||
                  !dayAllowed(id, target.day),
              )
            ) {
              continue;
            }
            if (source === target) {
              if (length === 1) continue;
              const without = source.stops.slice();
              without.splice(start, length);
              for (let pos = 0; pos <= without.length; pos += 1) {
                if (pos === start) continue;
                const next = without.slice();
                next.splice(pos, 0, ...chain);
                const evaluated = evaluate(next, source.tech);
                if (!evaluated) continue;
                const delta =
                  assignmentScore(evaluated.driveMin, evaluated.finish, source.tech, next, source.day) -
                  assignmentScore(source.drive, source.finish, source.tech, source.stops, source.day);
                if (delta <= bestDelta - 1) {
                  bestDelta = delta;
                  const snapshot = next;
                  const score = evaluated;
                  apply = () => commit(source, snapshot, score);
                }
              }
              continue;
            }
            const sourceNext = source.stops.slice();
            sourceNext.splice(start, length);
            const sourceEval = evaluate(sourceNext, source.tech);
            if (!sourceEval) continue;
            for (let pos = 0; pos <= target.stops.length; pos += 1) {
              const targetNext = target.stops.slice();
              targetNext.splice(pos, 0, ...chain);
              const targetEval = evaluate(targetNext, target.tech);
              if (!targetEval) continue;
              const delta =
                assignmentScore(sourceEval.driveMin, sourceEval.finish, source.tech, sourceNext, source.day) +
                assignmentScore(targetEval.driveMin, targetEval.finish, target.tech, targetNext, target.day) -
                assignmentScore(source.drive, source.finish, source.tech, source.stops, source.day) -
                assignmentScore(target.drive, target.finish, target.tech, target.stops, target.day);
              if (delta <= bestDelta - 1) {
                bestDelta = delta;
                apply = () => {
                  commit(source, sourceNext, sourceEval);
                  commit(target, targetNext, targetEval);
                };
              }
            }
          }
        }
      }
    }
    if (!apply) return false;
    apply();
    return true;
  };

  let searchPasses = 0;
  while (Date.now() < searchDeadline && searchPasses < 6) {
    searchPasses += 1;
    const before = totalDrive();
    twoOpt();
    relocate(1);
    if (Date.now() < searchDeadline) relocate(3);
    if (totalDrive() >= before - 0.5) break;
  }

  // Recherche « détruire et reconstruire » : plus d'appels par technicien et
  // par jour, plancher visé, puis moins de route.
  const floorTarget = input.floorPerTechDay ?? FLOOR_PER_TECH_DAY;
  const windowOf = (tech: number) => dayEnd[tech] - dayStart[tech];
  const fixed = new Uint8Array(callCount);
  const isPreventifFree = new Uint8Array(callCount);
  const pool: number[] = [];
  for (let index = 0; index < callCount; index += 1) {
    if (calls[index].planifie || pinKind[index] !== "none") fixed[index] = 1;
    if (duplicate[index]) fixed[index] = 1;
    if (calls[index].type === "preventif" && !calls[index].planifie) isPreventifFree[index] = 1;
    if (!fixed[index] && !remote[index]) pool.push(index);
  }
  const exempt = new Uint8Array(routes.length);
  routes.forEach((route, index) => {
    if (pinOnly[route.tech]) {
      exempt[index] = 1;
      return;
    }
    const pinsOnly = route.stops.filter((id) => timedPin(id));
    if (pinsOnly.length === 0) return;
    const forced = simulate(pinsOnly, route.tech, dayStart[route.tech]);
    const earlier = forced && forced.missedBy > 0
      ? simulate(pinsOnly, route.tech, Math.max(EARLIEST_DEPART_MIN, dayStart[route.tech] - forced.missedBy))
      : forced;
    if (
      !earlier ||
      earlier.finish > dayEnd[route.tech] ||
      earlier.finish - earlier.depart > windowOf(route.tech)
    ) {
      exempt[index] = 1;
    }
  });
  const routeIndex = new Map(routes.map((route, index) => [route, index]));
  const lnsStats = improveRoutes({
    routes,
    callCount,
    evaluate,
    canPlace: (call, route) =>
      (locked[call] < 0 || locked[call] === route.tech) &&
      canTake(route.tech, call) &&
      dayAllowed(call, route.day),
    fixed,
    isPreventif: isPreventifFree,
    value: (call, day) =>
      calls[call].type === "reactif"
        ? (input.reactifValue ?? REACTIF_VALUE) +
          (!overdue[call] && deadlineDay[call] < days.length - 1 ? input.slaBonus ?? SLA_BONUS : 0) -
          (overdue[call] ? day * 150 : day * 3)
        : PREVENTIF_VALUE - day * 3,
    routeCost: (route, stops, driveMin) => {
      let zone = 0;
      for (const id of stops) zone += zonePenalty(route.tech, id);
      return (
        driveMin +
        zone +
        jumpPenalty(stops) +
        spreadPenalty(stops) +
        farPenalty(route.tech, stops) -
        siteBonus(stops)
      );
    },
    siteKey: siteKeyOf,
    siteRuin: true,
    fillProb: 0,
    floor: floorTarget,
    floorPenalty: input.floorPenalty ?? FLOOR_PENALTY,
    floorPenaltyQuad: input.floorPenaltyQuad ?? FLOOR_PENALTY_QUAD,
    floorExempt: (route) => exempt[routeIndex.get(route as MutableRoute) ?? 0] === 1,
    pool,
    placed,
    quota,
    pmCount,
    minutes: (from, to) => at(matrix.minutes, size, from, to),
    fromStart: (route, call) => at(matrix.minutes, size, startNode(route.tech), call),
    maxIterations: input.improveIterations ?? IMPROVE_ITERATIONS,
    seed: input.improveSeed,
    deadline: Date.now() + (input.improveMs ?? IMPROVE_MS),
  });
  twoOpt();

  // Recolle les appels d'un même site restés sur deux techniciens le même jour.
  for (let day = 0; day < days.length; day += 1) {
    const owners = new Map<string, number[]>();
    for (let tech = 0; tech < techCount; tech += 1) {
      for (const id of routeAt(day, tech).stops) {
        const key = siteKeyOf(id);
        if (!key) continue;
        const list = owners.get(key) ?? [];
        if (!list.includes(tech)) list.push(tech);
        owners.set(key, list);
      }
    }
    for (const [key, techsOnSite] of owners) {
      if (techsOnSite.length < 2) continue;
      const host = techsOnSite[0];
      for (const donor of techsOnSite.slice(1)) {
        const source = routeAt(day, donor);
        const moving = source.stops.filter(
          (id) => siteKeyOf(id) === key && !timedPin(id) && (locked[id] < 0 || locked[id] === host),
        );
        if (moving.length === 0) continue;
        if (moving.some((id) => !canTake(host, id))) continue;
        const kept = source.stops.filter((id) => !moving.includes(id));
        const sourceEval = evaluate(kept, donor);
        if (!sourceEval) continue;
        let targetStops = routeAt(day, host).stops.slice();
        let targetEval = evaluate(targetStops, host);
        let ok = true;
        for (const id of moving) {
          let best: { stops: number[]; evaluated: NonNullable<ReturnType<typeof evaluate>> } | null = null;
          for (let pos = 0; pos <= targetStops.length; pos += 1) {
            const next = targetStops.slice();
            next.splice(pos, 0, id);
            const evaluated = evaluate(next, host);
            if (!evaluated) continue;
            if (!best || evaluated.driveMin < best.evaluated.driveMin) {
              best = { stops: next, evaluated };
            }
          }
          if (!best) {
            ok = false;
            break;
          }
          targetStops = best.stops;
          targetEval = best.evaluated;
        }
        if (!ok || !targetEval) continue;
        commit(source, kept, sourceEval);
        commit(routeAt(day, host), targetStops, targetEval);
      }
    }
  }

  // Appels non placés : la recherche a pu en placer ou en retirer.
  for (let index = unassigned.length - 1; index >= 0; index -= 1) {
    const at = calls.indexOf(unassigned[index].appel);
    if (at >= 0 && placed[at] && pool.includes(at)) unassigned.splice(index, 1);
  }
  const listed = new Set(unassigned.map((item) => item.appel.id));
  for (const index of pool) {
    if (placed[index] || listed.has(calls[index].id)) continue;
    unassigned.push({
      appel: calls[index],
      reason: "Journées pleines avant 17 h : des appels plus rapides à atteindre remplissent les tournées.",
    });
  }

  const underFloor: FloorStats["underFloor"] = [];
  routes.forEach((route, index) => {
    if (route.stops.length >= floorTarget || pinOnly[route.tech]) return;
    let reason: string;
    if (exempt[index]) {
      reason = "Journée prise par des rendez-vous fixes (trajet long ou heure imposée).";
    } else {
      let feasible = false;
      for (const call of pool) {
        if (placed[call]) continue;
        if (locked[call] >= 0 && locked[call] !== route.tech) continue;
        if (!canTake(route.tech, call) || !dayAllowed(call, route.day)) continue;
        if (isPreventifFree[call] && pmCount[route.day] >= quota) continue;
        for (let pos = 0; pos <= route.stops.length && !feasible; pos += 1) {
          const next = route.stops.slice();
          next.splice(pos, 0, call);
          if (evaluate(next, route.tech)) feasible = true;
        }
        if (feasible) break;
      }
      reason = feasible
        ? "Un autre appel entrerait, mais il est déjà mieux placé ailleurs ou coûte plus de route qu'il n'en rapporte."
        : "Aucun autre appel faisable avant 17 h, route et retour inclus.";
    }
    underFloor.push({
      techId: techs[route.tech].id,
      date: days[route.day],
      count: route.stops.length,
      reason,
    });
  });
  const floorStats: FloorStats = {
    target: floorTarget,
    techDays: routes.filter((route) => !pinOnly[route.tech]).length,
    underFloor,
    minPerTechDay: routes
      .filter((route) => !pinOnly[route.tech])
      .reduce((min, route) => Math.min(min, route.stops.length), Infinity),
    search: lnsStats,
  };

  const describe = (route: MutableRoute) => {
    const depot = startNode(route.tech);
    const home = endNode(route.tech);
    const end = dayEnd[route.tech];
    let time = route.depart || dayStart[route.tech];
    let prev = depot;
    let driveMin = 0;
    let driveKm = 0;
    const stops: PlannedStop[] = [];
    for (let index = 0; index < route.stops.length; index += 1) {
      const id = route.stops[index];
      const travel = at(matrix.minutes, size, prev, id);
      const dist = at(matrix.km, size, prev, id);
      let arrival = time + travel;
      if (timedPin(id) && heureMin[id] > arrival) arrival = heureMin[id];
      const leave = arrival + service[id];
      const appel = calls[id];
      let reason: string;
          if (pinKind[id] === "replan") {
        reason = "RDV à replanifier";
      } else if (flexed[id] && appel.heure) {
        reason = `Rendez-vous NetSuite à ${appel.heure} avancé pour rentrer avant 17 h.`;
      } else if (appel.planifie && appel.heure) {
        reason = `Rendez-vous planifié à ${appel.heure} (${days[pinDay[id]] ?? days[0]}).`;
      } else if (appel.planifie) {
        reason = "Rendez-vous sans heure : placé dans la fenêtre de 8 h à 17 h.";
      } else if (index > 0 && dist < 0.3) {
        reason = "Même adresse qu'un arrêt déjà sur la tournée.";
      } else if (appel.type === "reactif") {
        const due = addBusinessDays(appel.openedAt || days[0], SLA.reactif.delayDays);
        reason =
          due < days[0]
            ? "Réactif déjà hors délai (SLA de 2 jours ouvrables), placé le plus tôt possible."
            : `Réactif à faire avant le ${formatDayLabel(due)} (SLA de 2 jours ouvrables).`;
      } else {
        reason = `Préventif à proximité (${formatKmFr(dist)} de trajet).`;
      }
      const profile = input.profiles?.[techs[route.tech].id];
      const home = nearestAnchor(profile, appel);
      if (home && home.beyondKm <= 0 && pinKind[id] !== "replan") {
        reason = `${reason} Secteur habituel du technicien (${home.anchor.label}).`;
      }
      if (bookedFit[id]) {
        reason = `${reason} Durée sur place ramenée à ${service[id]} min : le rendez-vous suivant est déjà réservé.`;
      }
      const homeNode = endNode(route.tech);
      const lateReturn =
        timedPin(id) && leave + at(matrix.minutes, size, id, homeNode) > end + 0.01;
      const overtimeWarning = lateReturn
        ? `Retour après 17 h imposé par le rendez-vous NetSuite de ${appel.heure} : fin sur place ${formatClockMin(leave)}, retour estimé ${formatClockMin(leave + at(matrix.minutes, size, id, homeNode))}.`
        : undefined;
      if (overtimeWarning) reason = `${reason} ${overtimeWarning}`;
      stops.push({
        appel: { ...appel, techId: techs[route.tech].id },
        minutesOnSite: service[id],
        pinned: Boolean(isPinned[id]) && flexed[id] === 0,
        reason,
        driveMin: Math.round(travel),
        driveKm: Math.round(dist * 10) / 10,
        arriveMin: Math.round(arrival),
        leaveMin: Math.round(leave),
        ...(flexed[id] && appel.heure ? { originalHeure: appel.heure } : {}),
        ...(overtimeWarning ? { overtimeWarning } : {}),
      });
      driveMin += travel;
      driveKm += dist;
      time = leave;
      prev = id;
    }
    const returnDriveMin = Math.round(at(matrix.minutes, size, prev, home));
    const returnDriveKm = Math.round(at(matrix.km, size, prev, home) * 10) / 10;
    const finishMin = Math.round(time + returnDriveMin);
    const withinWindow = time + at(matrix.minutes, size, prev, home) <= end;
    const bookedOvertime = !withinWindow && stops.some((stop) => stop.overtimeWarning);
    return {
      techId: techs[route.tech].id,
      date: days[route.day],
      stops,
      totalDriveMin: Math.round(driveMin + returnDriveMin),
      totalDriveKm: Math.round((driveKm + returnDriveKm) * 10) / 10,
      returnDriveMin,
      returnDriveKm,
      finishMin,
      departMin: route.depart || dayStart[route.tech],
      withinWindow,
      bookedOvertime,
      overtimeWarning: bookedOvertime
        ? `Retour à ${formatClockMin(finishMin)} imposé par un rendez-vous fixe NetSuite (après 17 h).`
        : undefined,
      plannerOvertime: (() => {
        if (route.stops.every((id) => timedPin(id))) return false;
        const bound = workBound(route.stops, route.tech);
        const finish = time + at(matrix.minutes, size, prev, home);
        const depart = route.depart || dayStart[route.tech];
        return finish > bound.finish + 0.5 || finish - depart > bound.span + 0.5;
      })(),
    };
  };

  const dayPlans = days.map((date, day) => ({
    date,
    routes: techs
      .map((_tech, tech) => describe(routeAt(day, tech)))
      .filter((route) => route.stops.length > 0),
  }));

  const servedDay = new Map<number, string>();
  let driveMin = 0;
  let driveKm = 0;
  let served = 0;
  let overtimeRoutes = 0;
  let bookedOvertimeRoutes = 0;
  for (const day of dayPlans) {
    for (const route of day.routes) {
      driveMin += route.totalDriveMin;
      driveKm += route.totalDriveKm;
      served += route.stops.length;
      if (!route.withinWindow) {
        // Seuls les rendez-vous fixes peuvent dépasser la journée ; le
        // planificateur ne l'allonge jamais au-delà de ce qu'ils imposent.
        if (route.plannerOvertime) overtimeRoutes += 1;
        else bookedOvertimeRoutes += 1;
      }
      for (const stop of route.stops) {
        const index = calls.findIndex((appel) => appel.id === stop.appel.id);
        if (index >= 0) servedDay.set(index, day.date);
      }
    }
  }

  let reactivesTotal = 0;
  let reactivesServed = 0;
  let slaMisses = 0;
  for (let index = 0; index < callCount; index += 1) {
    if (calls[index].type !== "reactif" || remote[index]) continue;
    reactivesTotal += 1;
    const due = addBusinessDays(calls[index].openedAt || days[0], SLA.reactif.delayDays);
    const when = servedDay.get(index) ?? "";
    if (when) reactivesServed += 1;
    if (due < days[0]) continue;
    if (!when || when > due) slaMisses += 1;
  }

  const remoteIndexes: number[] = [];
  for (let index = 0; index < callCount; index += 1) {
    if (remote[index]) remoteIndexes.push(index);
  }
  const remoteTrips = buildRemoteTrips({
    indexes: remoteIndexes,
    calls,
    matrix,
    callCount,
    techCount,
    service,
  });

  return {
    days: dayPlans.map((day) => ({
      date: day.date,
      routes: day.routes.map((route) => ({
      techId: route.techId,
      date: route.date,
      stops: route.stops,
      totalDriveMin: route.totalDriveMin,
      totalDriveKm: route.totalDriveKm,
      returnDriveMin: route.returnDriveMin,
      returnDriveKm: route.returnDriveKm,
      finishMin: route.finishMin,
      departMin: route.departMin,
      ...(route.bookedOvertime ? { bookedOvertime: true } : {}),
      ...(route.overtimeWarning ? { overtimeWarning: route.overtimeWarning } : {}),
    })),
    })),
    unassigned,
    remoteTrips,
    stats: {
      driveMin: Math.round(driveMin),
      driveKm: Math.round(driveKm),
      served,
      reactivesServed,
      reactives: reactivesTotal,
      slaMisses,
      remoteCalls: remoteIndexes.length,
      elapsedMs: Date.now() - started,
      overtimeRoutes,
      bookedOvertimeRoutes,
      floor: floorStats,
    },
  };
}

function formatClockMin(total: number): string {
  const rounded = Math.max(0, Math.round(total));
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function preferSolverTask(left: Appel, right: Appel): Appel {
  const score = (appel: Appel) =>
    (appel.techId ? 8 : 0) + (appel.planifie ? 4 : 0) + (appel.heure ? 2 : 0);
  const delta = score(right) - score(left);
  if (delta !== 0) return delta > 0 ? right : left;
  return right.id > left.id ? right : left;
}

function buildRemoteTrips(input: {
  indexes: number[];
  calls: Appel[];
  matrix: TravelMatrix;
  callCount: number;
  techCount: number;
  service: Int16Array;
}): RemoteTrip[] {
  const { indexes, calls, matrix, callCount, techCount, service } = input;
  if (indexes.length === 0 || techCount === 0) return [];
  const size = matrix.size;
  const link = (from: number, to: number) =>
    Math.min(at(matrix.minutes, size, from, to), at(matrix.minutes, size, to, from));
  let groups = indexes.map((id) => [id]);
  while (groups.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let best = Infinity;
    for (let left = 0; left < groups.length; left += 1) {
      for (let right = left + 1; right < groups.length; right += 1) {
        let max = 0;
        for (const origin of groups[left]) {
          for (const destination of groups[right]) {
            max = Math.max(max, link(origin, destination));
          }
        }
        if (max < best) {
          best = max;
          bestI = left;
          bestJ = right;
        }
      }
    }
    if (bestI < 0 || best > REMOTE_CLUSTER_MIN) break;
    const merged = groups[bestI].concat(groups[bestJ]);
    const next = groups.filter((_, index) => index !== bestI && index !== bestJ);
    next.push(merged);
    groups = next;
  }

  const nearestDepotMinutes = (call: number) => {
    let best = Infinity;
    let kmBest = Infinity;
    for (let tech = 0; tech < techCount; tech += 1) {
      const minutes = at(matrix.minutes, size, callCount + tech, call);
      if (minutes < best) {
        best = minutes;
        kmBest = at(matrix.km, size, callCount + tech, call);
      }
    }
    return { minutes: best, km: kmBest };
  };

  return groups
    .map((members) => {
      let start = members[0];
      let startLeg = nearestDepotMinutes(start);
      for (const id of members) {
        const leg = nearestDepotMinutes(id);
        if (leg.minutes < startLeg.minutes) {
          start = id;
          startLeg = leg;
        }
      }
      const left = new Set(members);
      const ordered = [start];
      left.delete(start);
      while (left.size > 0) {
        const last = ordered[ordered.length - 1];
        let next = -1;
        let near = Infinity;
        for (const id of left) {
          const minutes = link(last, id);
          if (minutes < near || (minutes === near && (next < 0 || calls[id].id < calls[next].id))) {
            near = minutes;
            next = id;
          }
        }
        ordered.push(next);
        left.delete(next);
      }
      let localDriveMin = 0;
      let localDriveKm = 0;
      let onSite = 0;
      for (let index = 0; index < ordered.length; index += 1) {
        onSite += service[ordered[index]];
        if (index === 0) continue;
        localDriveMin += at(matrix.minutes, size, ordered[index - 1], ordered[index]);
        localDriveKm += at(matrix.km, size, ordered[index - 1], ordered[index]);
      }
      const villes: string[] = [];
      for (const id of ordered) {
        const ville = calls[id].ville || calls[id].region || "secteur éloigné";
        if (!villes.includes(ville)) villes.push(ville);
      }
      const area =
        villes.length <= 1
          ? (villes[0] ?? "secteur éloigné")
          : villes.length === 2
            ? `${villes[0]} et ${villes[1]}`
            : `${villes.slice(0, -1).join(", ")} et ${villes[villes.length - 1]}`;
      const onSiteDays = Math.max(1, Math.ceil((localDriveMin + onSite) / (8 * 60)));
      const kind =
        startLeg.minutes >= OVERNIGHT_ONE_WAY_MIN || onSiteDays > 1
          ? "nuitée"
          : "trajet dédié";
      const way = formatHoursFr(startLeg.minutes);
      let reason = `Aller-retour impossible entre 8 h et 17 h (environ ${way} aller depuis Drummondville). `;
      reason +=
        ordered.length === 1
          ? `Trajet dédié pour ${area}.`
          : `${ordered.length} appels à ${area} groupés en un seul voyage.`;
      if (kind === "nuitée") {
        reason += " Le retour au dépôt le même jour n'est pas possible : prévoir une nuitée.";
      }
      if (onSiteDays > 1) {
        reason += ` Le travail sur place prend environ ${onSiteDays} jours.`;
      }
      return {
        id: `voyage-${calls[ordered[0]].id}`,
        area,
        kind,
        reason,
        calls: ordered.map((id) => ({
          appel: calls[id],
          minutesOnSite: service[id],
          reason:
            ordered.length > 1
              ? `Même voyage que les autres appels de ${area}.`
              : "Trop loin pour revenir au dépôt le même jour.",
        })),
        localDriveMin: Math.round(localDriveMin),
        localDriveKm: Math.round(localDriveKm),
        depotOneWayMin: Math.round(startLeg.minutes),
        depotOneWayKm: Math.round(startLeg.km),
        onSiteDays,
      } satisfies RemoteTrip;
    })
    .sort((a, b) => b.depotOneWayMin - a.depotOneWayMin || (a.area < b.area ? -1 : 1));
}
