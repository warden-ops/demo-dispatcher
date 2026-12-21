import { formatClock } from "./suggestions";
import type { DayStop, TechRoute } from "./types";

const DAY_END_MIN = 17 * 60;

export function routeFinishMin(route: Pick<TechRoute, "finishMin" | "stops" | "returnDriveMin">): number | null {
  if (route.finishMin != null && Number.isFinite(route.finishMin)) return route.finishMin;
  const last = route.stops[route.stops.length - 1];
  if (!last?.leaveMin) return null;
  return last.leaveMin + (route.returnDriveMin ?? 0);
}

/** Avertissement lisible quand un rendez-vous fixe fait rentrer après 17 h. */
export function bookedOvertimeNotice(
  route: Pick<TechRoute, "finishMin" | "stops" | "returnDriveMin" | "overtimeWarning" | "bookedOvertime">,
): string | null {
  if (route.overtimeWarning) return route.overtimeWarning;
  const finish = routeFinishMin(route);
  if (finish == null || finish <= DAY_END_MIN) return null;
  const pinnedLate = route.stops.find((stop) => stop.overtimeWarning || (stop.pinned && (stop.leaveMin ?? 0) > DAY_END_MIN));
  if (!route.bookedOvertime && !pinnedLate) return null;
  const heure = pinnedLate?.appel.heure || pinnedLate?.originalHeure || "";
  return heure
    ? `Retour à ${formatClock(finish)} imposé par le rendez-vous NetSuite de ${heure} (après 17 h).`
    : `Retour à ${formatClock(finish)} après 17 h, imposé par un rendez-vous fixe.`;
}

export function stopOvertimeNotice(stop: DayStop, finishMin?: number): string | null {
  if (stop.overtimeWarning) return stop.overtimeWarning;
  if (stop.originalHeure) {
    return `Heure NetSuite ${stop.originalHeure} avancée pour rentrer avant 17 h.`;
  }
  if (stop.pinned && (stop.leaveMin ?? 0) > DAY_END_MIN) {
    const retour = finishMin != null ? `, retour estimé ${formatClock(finishMin)}` : "";
    return `Fin sur place après 17 h (${formatClock(stop.leaveMin ?? 0)}${retour}), heure NetSuite ${stop.appel.heure || "imposée"}.`;
  }
  return null;
}
