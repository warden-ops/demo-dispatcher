"use client";

import { useMemo } from "react";
import { parseMinutes } from "@/lib/guertech/assign";
import type { PreventifSuggestion } from "@/lib/guertech/suggestions";
import {
  shortTitle,
  splitMachines,
  stopTooltip,
  typeLabel,
  workSummary,
} from "@/lib/guertech/stop-preview";
import { formatClock } from "@/lib/guertech/suggestions";
import {
  bookedOvertimeNotice,
  stopOvertimeNotice,
} from "@/lib/guertech/overtime-display";
import type { DayStop, TechRoute } from "@/lib/guertech/types";

type CalendarItem =
  | {
      kind: "job";
      key: string;
      stop: DayStop;
      index: number;
      startMin: number;
      endMin: number;
      arriveLabel: string;
      leaveLabel: string;
    }
  | {
      kind: "travel";
      key: string;
      startMin: number;
      endMin: number;
      minutes: number;
      label: string;
    }
  | {
      kind: "suggestion";
      key: string;
      suggestion: PreventifSuggestion;
      startMin: number;
      endMin: number;
    };

type ScheduleCalendarProps = {
  routes: TechRoute[];
  suggestions: PreventifSuggestion[];
  selectedTechId?: string;
  onSelectTech?: (id: string) => void;
  onAcceptSuggestion?: (suggestion: PreventifSuggestion) => void;
  onRefuseSuggestion?: (suggestion: PreventifSuggestion) => void;
  onAcceptAllSuggestions?: () => void;
  onRefuseAllSuggestions?: () => void;
  acceptingId?: string | null;
  onRemoveStop?: (techId: string, appelId: string) => void;
  removingId?: string | null;
  selectedStopId?: string;
  onSelectStop?: (techId: string, appelId: string) => void;
};

const DAY_START = 7 * 60;
const DEFAULT_DAY_END = 18 * 60;
const HOUR_MARKS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
const DEFAULT_TRAVEL_MIN = 20;

function formatMin(total: number): string {
  const clamped = Math.max(0, Math.round(total));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function travelMinutesForLeg(route: TechRoute, stopIndex: number): number {
  const leg = route.google?.legs?.[stopIndex];
  if (leg && Number.isFinite(leg.durationSeconds) && leg.durationSeconds > 0) {
    return Math.max(1, Math.round(leg.durationSeconds / 60));
  }
  const estimated = route.stops[stopIndex]?.driveMin;
  if (estimated != null && estimated >= 0) return Math.round(estimated);
  return DEFAULT_TRAVEL_MIN;
}

function buildTimeline(
  route: TechRoute,
  techSuggestions: PreventifSuggestion[],
): CalendarItem[] {
  const items: CalendarItem[] = [];
  let cursor = parseMinutes(route.tech.startHour || "08:00");

  route.stops.forEach((stop, index) => {
    const driveMin = travelMinutesForLeg(route, index);
    if (driveMin > 0) {
      items.push({
        kind: "travel",
        key: `travel-${route.tech.id}-${index}`,
        startMin: cursor,
        endMin: cursor + driveMin,
        minutes: driveMin,
        label: route.google?.legs?.[index]?.durationText
          ? `Trajet ${route.google.legs[index].durationText}`
          : route.stops[index]?.driveKm
            ? `Trajet ${driveMin} min · ${route.stops[index].driveKm} km`
            : `Trajet ~${driveMin} min`,
      });
      cursor += driveMin;
    }

    let startMin = cursor;
    if (stop.arriveMin != null && Number.isFinite(stop.arriveMin)) {
      startMin = Math.max(cursor, stop.arriveMin);
    } else if (stop.pinned && stop.appel.heure) {
      const pin = parseMinutes(stop.appel.heure);
      if (pin > startMin) startMin = pin;
    }

    const endMin = startMin + stop.minutesOnSite;
    items.push({
      kind: "job",
      key: stop.appel.id,
      stop,
      index,
      startMin,
      endMin,
      arriveLabel: formatMin(startMin),
      leaveLabel: formatMin(endMin),
    });
    cursor = endMin;
  });

  const returnLeg = route.google?.legs?.[route.stops.length];
  const returnMin =
    returnLeg && returnLeg.durationSeconds > 0
      ? Math.max(1, Math.round(returnLeg.durationSeconds / 60))
      : route.returnDriveMin != null && route.returnDriveMin > 0
        ? Math.round(route.returnDriveMin)
        : 0;
  if (returnMin > 0) {
    const returnKm = route.returnDriveKm ? ` · ${route.returnDriveKm} km` : "";
    items.push({
      kind: "travel",
      key: `travel-return-${route.tech.id}`,
      startMin: cursor,
      endMin: cursor + returnMin,
      minutes: returnMin,
      label: returnLeg?.durationText
        ? `${route.returnLabel ?? "Retour dépôt"} · ${returnLeg.durationText}`
        : `${route.returnLabel ?? "Retour dépôt"} · ${returnMin} min${returnKm}`,
    });
  }

  for (const suggestion of techSuggestions) {
    const startMin = suggestion.suggestedStartMin;
    const endMin = startMin + suggestion.minutesOnSite;
    items.push({
      kind: "suggestion",
      key: `sug-${suggestion.appel.id}`,
      suggestion,
      startMin,
      endMin,
    });
  }

  return items;
}

function dayEndFor(routes: TechRoute[]): number {
  let end = DEFAULT_DAY_END;
  for (const route of routes) {
    if (route.finishMin != null) end = Math.max(end, Math.ceil(route.finishMin / 60) * 60);
  }
  return end;
}

function hourMarksFor(dayEnd: number): number[] {
  const marks = [...HOUR_MARKS];
  for (let hour = 19; hour * 60 <= dayEnd; hour += 1) marks.push(hour);
  return marks;
}

function topPct(startMin: number, dayEnd: number): number {
  const range = dayEnd - DAY_START;
  return (
    ((Math.max(DAY_START, Math.min(dayEnd, startMin)) - DAY_START) / range) *
    100
  );
}

function heightPct(startMin: number, endMin: number, dayEnd: number): number {
  const range = dayEnd - DAY_START;
  const start = Math.max(DAY_START, startMin);
  const end = Math.min(dayEnd, Math.max(start + 12, endMin));
  return ((end - start) / range) * 100;
}

export function ScheduleCalendar({
  routes,
  suggestions,
  selectedTechId,
  onSelectTech,
  onAcceptSuggestion,
  onRefuseSuggestion,
  onAcceptAllSuggestions,
  onRefuseAllSuggestions,
  acceptingId = null,
  onRemoveStop,
  removingId = null,
  selectedStopId,
  onSelectStop,
}: ScheduleCalendarProps) {
  const columns = routes;
  const dayEnd = dayEndFor(columns);
  const hourMarks = hourMarksFor(dayEnd);
  const range = dayEnd - DAY_START;

  const byTech = useMemo(() => {
    const map = new Map<string, PreventifSuggestion[]>();
    for (const suggestion of suggestions) {
      const list = map.get(suggestion.techId) ?? [];
      list.push(suggestion);
      map.set(suggestion.techId, list);
    }
    return map;
  }, [suggestions]);

  if (columns.length === 0) {
    return (
      <p className="gt-section-empty">
        Aucun technicien présent à afficher dans le calendrier.
      </p>
    );
  }

  return (
    <div className="gt-cal-wrap">
      {suggestions.length > 0 ? (
        <div className="gt-suggest-banner">
          <div className="gt-suggest-banner-copy">
            <strong>{suggestions.length} suggestion(s) préventif</strong>
            <span>
              Urgence puis proximité — créneaux libres pour maximiser la
              journée.
            </span>
          </div>
          <div className="gt-suggest-banner-actions">
            <button
              type="button"
              className="gt-btn gt-accept-all-btn"
              disabled={Boolean(acceptingId)}
              onClick={() => onAcceptAllSuggestions?.()}
            >
              {acceptingId === "__all__"
                ? "Acceptation…"
                : `Tout accepter (${suggestions.length})`}
            </button>
            <button
              type="button"
              className="gt-btn-ghost"
              disabled={Boolean(acceptingId)}
              onClick={() => onRefuseAllSuggestions?.()}
            >
              Tout refuser
            </button>
          </div>
        </div>
      ) : null}

      <div className="gt-cal">
        <div className="gt-cal-hours" aria-hidden>
          {hourMarks.map((hour) => (
            <div
              key={hour}
              className="gt-cal-hour"
              style={{ top: `${((hour * 60 - DAY_START) / range) * 100}%` }}
            >
              {String(hour).padStart(2, "0")}:00
            </div>
          ))}
        </div>

        <div
          className="gt-cal-columns"
          style={{
            gridTemplateColumns: `repeat(${columns.length}, minmax(10.5rem, 1fr))`,
          }}
        >
          {columns.map((route) => {
            const techSuggestions = byTech.get(route.tech.id) ?? [];
            const items = buildTimeline(route, techSuggestions);
            const selected = route.tech.id === selectedTechId;
            const jobCount = items.filter((item) => item.kind === "job").length;
            const overtimeNotice = bookedOvertimeNotice(route);
            const finishMin = route.finishMin;
            return (
              <div
                key={route.tech.id}
                className={`gt-cal-col${selected ? " on" : ""}${overtimeNotice ? " late" : ""}`}
              >
                <button
                  type="button"
                  className="gt-cal-col-head"
                  onClick={() => onSelectTech?.(route.tech.id)}
                >
                  <strong>{route.tech.name}</strong>
                  <span>
                    {jobCount} arrêt{jobCount > 1 ? "s" : ""}
                    {techSuggestions.length
                      ? ` · ${techSuggestions.length} suggestion(s)`
                      : ""}
                    {route.totalDriveMin
                      ? ` · ${route.totalDriveMin} min · ${route.totalDriveKm ?? 0} km`
                      : route.google
                        ? " · trafic Google"
                        : " · estimé"}
                    {finishMin != null
                      ? ` · retour ${formatClock(finishMin)}`
                      : ""}
                  </span>
                  {overtimeNotice ? (
                    <span className="gt-cal-late">{overtimeNotice}</span>
                  ) : null}
                </button>
                <div className="gt-cal-day">
                  {hourMarks.map((hour) => (
                    <div
                      key={hour}
                      className="gt-cal-gridline"
                      style={{
                        top: `${((hour * 60 - DAY_START) / range) * 100}%`,
                      }}
                    />
                  ))}
                  {items.map((item) => {
                    if (item.kind === "travel") {
                      const h = heightPct(item.startMin, item.endMin, dayEnd);
                      if (h < 1.2) return null;
                      return (
                        <div
                          key={item.key}
                          className="gt-cal-travel"
                          style={{
                            top: `${topPct(item.startMin, dayEnd)}%`,
                            height: `${h}%`,
                          }}
                          title={item.label}
                        >
                          <span>{item.label}</span>
                        </div>
                      );
                    }

                    if (item.kind === "suggestion") {
                      return (
                        <div
                          key={item.key}
                          className="gt-cal-suggest"
                          style={{
                            top: `${topPct(item.startMin, dayEnd)}%`,
                            height: `${Math.max(6, heightPct(item.startMin, item.endMin, dayEnd))}%`,
                          }}
                        >
                          <span className="gt-cal-event-time">
                            Suggestion · {formatClock(item.startMin)}
                          </span>
                          <span className="gt-cal-event-title">
                            {item.suggestion.appel.magasin}
                          </span>
                          <span className="gt-cal-event-meta">
                            {item.suggestion.reason}
                          </span>
                          <div className="gt-suggest-actions">
                            <button
                              type="button"
                              className="gt-suggest-btn"
                              disabled={Boolean(acceptingId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                onAcceptSuggestion?.(item.suggestion);
                              }}
                            >
                              {acceptingId === item.suggestion.appel.id
                                ? "Ajout…"
                                : "Accepter"}
                            </button>
                            <button
                              type="button"
                              className="gt-suggest-btn refuse"
                              disabled={Boolean(acceptingId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                onRefuseSuggestion?.(item.suggestion);
                              }}
                            >
                              Refuser
                            </button>
                          </div>
                        </div>
                      );
                    }

                    const appel = item.stop.appel;
                    const machines = splitMachines(appel.equipementDetail);
                    return (
                      <div
                        key={item.key}
                        role="button"
                        tabIndex={0}
                        className={`gt-cal-event ${appel.type}${
                          item.stop.pinned ? " pinned" : ""
                        }${selectedStopId === appel.id ? " selected" : ""}`}
                        style={{
                          top: `${topPct(item.startMin, dayEnd)}%`,
                          height: `${Math.max(5.5, heightPct(item.startMin, item.endMin, dayEnd))}%`,
                        }}
                        title={`${stopTooltip(appel, `${item.arriveLabel} à ${item.leaveLabel}`)}${item.stop.reason ? `\n${item.stop.reason}` : ""}`}
                        onClick={() => onSelectStop?.(route.tech.id, appel.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectStop?.(route.tech.id, appel.id);
                          }
                        }}
                      >
                        <button
                          type="button"
                          className="gt-cal-remove"
                          title="Retirer de l'horaire"
                          aria-label={`Retirer ${appel.magasin}`}
                          disabled={removingId === appel.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRemoveStop?.(route.tech.id, appel.id);
                          }}
                        >
                          ×
                        </button>
                        <span className="gt-cal-event-time">
                          <span className={`gt-cal-type ${appel.type}`}>
                            {typeLabel(appel.type).short}
                          </span>{" "}
                          {item.arriveLabel}–{item.leaveLabel}
                          {item.stop.pinned ? " · planifié" : ""}
                          {item.stop.originalHeure
                            ? ` · NetSuite ${item.stop.originalHeure}`
                            : ""}
                        </span>
                        {stopOvertimeNotice(item.stop, route.finishMin) ? (
                          <span className="gt-cal-event-meta gt-cal-late">
                            {stopOvertimeNotice(item.stop, route.finishMin)}
                          </span>
                        ) : null}
                        <span className="gt-cal-event-title">
                          {item.index + 1}. {shortTitle(appel.magasin)}
                        </span>
                        <span className="gt-cal-event-meta gt-cal-machine">
                          {machines.length > 0
                            ? `${machines[0]}${machines.length > 1 ? ` (+${machines.length - 1})` : ""}`
                            : "Machine non précisée"}
                        </span>
                        {appel.details ? (
                          <span className="gt-cal-event-meta gt-cal-work">
                            {workSummary(appel.details, 90)}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
