"use client";

import { useState } from "react";
import { RouteMap } from "@/components/RouteMap";
import { ScheduleCalendar } from "@/components/guertech/ScheduleCalendar";
import { StopDetail } from "@/components/guertech/StopDetail";
import { StopsMap } from "@/components/guertech/StopsMap";
import { formatHoursFr, formatKmFr } from "@/lib/guertech/calendar";
import { DRUMMONDVILLE_CENTER } from "@/lib/guertech/constants";
import { ROAD_WINDOW } from "@/lib/guertech/optimize";
import type { OvertimeWarning } from "@/lib/guertech/optimize";
import type { PreventifSuggestion } from "@/lib/guertech/suggestions";
import {
  mapPoints,
  oneLineAddress,
  shortTitle,
  stopsDirectionsUrl,
  typeLabel,
} from "@/lib/guertech/stop-preview";
import type {
  DayStop,
  RemoteTrip,
  TechRoute,
  Unassigned,
} from "@/lib/guertech/types";
import {
  buildGoogleMapsRouteUrl,
  buildRouteShareText,
} from "@/lib/maps-link";

function clockLabel(minutes: number | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return "";
  const total = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function stopTimeLabel(stop: DayStop): string {
  const from = clockLabel(stop.arriveMin);
  const to = clockLabel(stop.leaveMin);
  if (from && to) return `${from} à ${to}`;
  return stop.appel.heure || "";
}

type RouteBoardProps = {
  routes: TechRoute[];
  suggestions?: PreventifSuggestion[];
  onAcceptSuggestion?: (suggestion: PreventifSuggestion) => void;
  onRefuseSuggestion?: (suggestion: PreventifSuggestion) => void;
  onAcceptAllSuggestions?: () => void;
  onRefuseAllSuggestions?: () => void;
  acceptingId?: string | null;
  overtimeWarnings?: OvertimeWarning[];
  overtimeIgnored?: boolean;
  onIgnoreOvertime?: () => void;
  onTrimOvertime?: () => void;
  onRemoveStop?: (techId: string, appelId: string) => void;
  removingId?: string | null;
  onOpenTechPanel?: () => void;
  emptyHint?: string;
  planDays?: Array<{ date: string; label: string; stopCount: number }>;
  activeDate?: string;
  onSelectDate?: (date: string) => void;
  unassigned?: Unassigned[];
  remoteTrips?: RemoteTrip[];
  planSummary?: string;
  planWarning?: string;
  /** Temps de route estimés faute de service de routage : bien visible. */
  travelWarning?: string;
};

export function RouteBoard({
  routes,
  suggestions = [],
  onAcceptSuggestion,
  onRefuseSuggestion,
  onAcceptAllSuggestions,
  onRefuseAllSuggestions,
  acceptingId = null,
  overtimeWarnings = [],
  overtimeIgnored = false,
  onIgnoreOvertime,
  onTrimOvertime,
  onRemoveStop,
  removingId = null,
  onOpenTechPanel,
  emptyHint,
  planDays = [],
  activeDate = "",
  onSelectDate,
  unassigned = [],
  remoteTrips = [],
  planSummary,
  planWarning,
  travelWarning,
}: RouteBoardProps) {
  const withWork = routes.filter((route) => route.stops.length > 0);
  const [techId, setTechId] = useState(routes[0]?.tech.id ?? "");
  const [view, setView] = useState<"calendar" | "overview" | "list">(
    "calendar",
  );
  const [selected, setSelected] = useState<{
    techId: string;
    appelId: string;
  } | null>(null);
  const current =
    routes.find((route) => route.tech.id === techId) ??
    withWork[0] ??
    routes[0] ??
    null;

  const [copyState, setCopyState] = useState("Copier le lien");

  const mapsUrl = current?.google
    ? buildGoogleMapsRouteUrl(current.google)
    : current
      ? stopsDirectionsUrl(
          current.tech.start,
          current.tech.end || current.tech.start,
          current.stops,
        )
      : "";
  const selectedStop = selected
    ? routes
        .find((route) => route.tech.id === selected.techId)
        ?.stops.find((stop) => stop.appel.id === selected.appelId)
    : undefined;
  const selectedTech = selected
    ? routes.find((route) => route.tech.id === selected.techId)?.tech
    : undefined;
  const shareText = current?.google
    ? buildRouteShareText(current.google, current.tech.name)
    : current
      ? [
          `Tournée ${current.tech.name}`,
          ...current.stops.map(
            (stop, index) =>
              `${index + 1}. ${typeLabel(stop.appel.type).short} · ${shortTitle(stop.appel.magasin)} · ${oneLineAddress(stop.appel.adresse)}`,
          ),
        ].join("\n")
      : "";

  if (!current) {
    return (
      <section className="gt-panel">
        <div className="gt-results-head">
          <h2>Tournées</h2>
          {onOpenTechPanel ? (
            <button
              type="button"
              className="gt-btn-ghost gt-tech-panel-btn"
              onClick={onOpenTechPanel}
            >
              Techniciens
            </button>
          ) : null}
        </div>
        <p>
          Aucun technicien présent. Ouvrez le panneau Techniciens pour en
          activer.
        </p>
      </section>
    );
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(mapsUrl);
      setCopyState("Lien copié");
      window.setTimeout(() => setCopyState("Copier le lien"), 2000);
    } catch {
      setCopyState("Copie impossible");
    }
  }

  async function sendToTech() {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Tournée ${current.tech.name}`,
          text: shareText,
          url: mapsUrl,
        });
        return;
      } catch {
        /* fall through */
      }
    }
    await copyLink();
  }

  return (
    <section className="gt-panel">
      <div className="gt-results-head">
        <h2>Tournées</h2>
        <div className="gt-results-actions">
          <div className="gt-tabs">
            <button
              type="button"
              className={view === "calendar" ? "on" : ""}
              onClick={() => setView("calendar")}
            >
              Calendrier
            </button>
            <button
              type="button"
              className={view === "overview" ? "on" : ""}
              onClick={() => setView("overview")}
            >
              Aperçu
            </button>
            <button
              type="button"
              className={view === "list" ? "on" : ""}
              onClick={() => setView("list")}
            >
              Liste + carte
            </button>
          </div>
          {onOpenTechPanel ? (
            <button
              type="button"
              className="gt-btn-ghost gt-tech-panel-btn"
              onClick={onOpenTechPanel}
            >
              Techniciens
            </button>
          ) : null}
        </div>
      </div>

      {overtimeWarnings.length > 0 && !overtimeIgnored ? (
        <div className="gt-overtime-banner" role="alert">
          <div>
            <strong>
              Avertissement — fenêtre 8 h–{ROAD_WINDOW.softEndLabel}
            </strong>
            <p>
              {overtimeWarnings.length} technicien(s) termineraient après{" "}
              {ROAD_WINDOW.softEndLabel} (retour dépôt inclus) :
              {" "}
              {overtimeWarnings
                .map(
                  (item) =>
                    `${item.techName} (~${item.finishLabel}, +${item.overtimeMin} min)`,
                )
                .join(" · ")}
              . Vous pouvez ignorer l&apos;avertissement ou raccourcir
              automatiquement.
            </p>
          </div>
          <div className="gt-overtime-actions">
            <button
              type="button"
              className="gt-btn-ghost"
              onClick={onIgnoreOvertime}
            >
              Ignorer
            </button>
            <button type="button" className="gt-btn" onClick={onTrimOvertime}>
              Raccourcir pour finir à {ROAD_WINDOW.softEndLabel}
            </button>
          </div>
        </div>
      ) : null}

      {overtimeWarnings.length > 0 && overtimeIgnored ? (
        <p className="gt-overtime-ignored">
          Fenêtre 8 h–{ROAD_WINDOW.softEndLabel} dépassée — avertissement ignoré
          ({overtimeWarnings.map((item) => item.techName).join(", ")}).
        </p>
      ) : null}

      {planDays.length > 1 ? (
        <div className="gt-day-tabs" role="tablist" aria-label="Jours de la proposition">
          {planDays.map((day) => (
            <button
              key={day.date}
              type="button"
              role="tab"
              aria-selected={day.date === activeDate}
              className={day.date === activeDate ? "gt-btn" : "gt-btn-ghost"}
              onClick={() => onSelectDate?.(day.date)}
            >
              {day.label}
              <span>{day.stopCount}</span>
            </button>
          ))}
        </div>
      ) : null}
      {travelWarning ? (
        <p className="gt-travel-alert" role="alert">
          <strong>Attention : {travelWarning}.</strong>{" "}
          {travelWarning.startsWith("Temps estimés")
            ? "Les temps de trajet de ce plan sont des estimations à vol d'oiseau, moins fiables que les routes réelles. Générez de nouveau la suggestion quand le service de routage répond."
            : "Ces trajets utilisent une estimation à vol d'oiseau."}
        </p>
      ) : null}
      {planWarning ? (
        <p className="gt-travel-warning" role="status">
          {planWarning}
        </p>
      ) : null}
      {planSummary ? <p className="gt-share-hint">{planSummary}</p> : null}
      {routes.some((route) =>
        route.stops.some((stop) => stop.reason?.startsWith("RDV à replanifier")),
      ) ? (
        <p className="gt-replan-note">
          RDV à replanifier :{" "}
          {
            routes.reduce(
              (count, route) =>
                count +
                route.stops.filter((stop) =>
                  stop.reason?.startsWith("RDV à replanifier"),
                ).length,
              0,
            )
          }{" "}
          rendez-vous passés, remis au premier créneau libre. Ce ne sont plus des
          heures fixes.
        </p>
      ) : null}

      {view === "calendar" ? (
        <>
          {emptyHint && withWork.length === 0 ? (
            <p className="gt-share-hint">{emptyHint}</p>
          ) : (
            <p className="gt-share-hint">
              Horaires côte à côte. Les bandes hachurées sont les trajets. Suggestions en pointillés : cliquez{" "}
              <strong>Accepter</strong> pour les ajouter.
            </p>
          )}
          <ScheduleCalendar
            routes={routes}
            suggestions={suggestions}
            selectedTechId={current.tech.id}
            onSelectTech={setTechId}
            onAcceptSuggestion={onAcceptSuggestion}
            onRefuseSuggestion={onRefuseSuggestion}
            onAcceptAllSuggestions={onAcceptAllSuggestions}
            onRefuseAllSuggestions={onRefuseAllSuggestions}
            acceptingId={acceptingId}
            onRemoveStop={onRemoveStop}
            removingId={removingId}
            selectedStopId={selected?.appelId}
            onSelectStop={(techIdValue, appelId) => {
              setTechId(techIdValue);
              setSelected({ techId: techIdValue, appelId });
            }}
          />
          {selectedStop && selectedTech ? (
            <div className="gt-stop-panel" aria-live="polite">
              <div className="gt-stop-panel-head">
                <strong>
                  {selectedTech.name.split(" · ")[0]} · {shortTitle(selectedStop.appel.magasin)}
                </strong>
                <button
                  type="button"
                  className="gt-btn-ghost"
                  onClick={() => setSelected(null)}
                >
                  Fermer
                </button>
              </div>
              <StopDetail
                appel={selectedStop.appel}
                timeLabel={stopTimeLabel(selectedStop)}
              />
            </div>
          ) : (
            <p className="gt-share-hint">
              Cliquez sur un arrêt pour voir les travaux à faire, la machine et
              l&apos;adresse. L&apos;onglet Aperçu les montre tous.
            </p>
          )}
          {withWork.length > 0 ? (
            <div className="gt-share" style={{ marginTop: "0.85rem" }}>
              <strong style={{ alignSelf: "center" }}>{current.tech.name}</strong>
              {current.stops.length > 0 ? (
                <>
                  <a
                    className="gt-btn"
                    href={mapsUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Ouvrir dans Google Maps
                  </a>
                  <button
                    type="button"
                    className="gt-btn-ghost"
                    onClick={sendToTech}
                  >
                    Envoyer au technicien
                  </button>
                  <button
                    type="button"
                    className="gt-btn-ghost"
                    onClick={copyLink}
                  >
                    {copyState}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      ) : view === "overview" ? (
        withWork.length === 0 ? (
          <p className="gt-section-empty">
            Aucun arrêt encore. Générez les routes pour remplir l&apos;aperçu.
          </p>
        ) : (
          <div className="gt-overview">
            <p className="gt-share-hint">
              Tous les arrêts de la journée, par technicien : type (PM ou
              Appel), travaux à faire, machine et adresse, tels que dans
              NetSuite.
            </p>
            {withWork.map((route) => (
              <section key={route.tech.id} className="gt-overview-tech">
                <h3>
                  {route.tech.name.split(" · ")[0]}
                  <span>
                    {route.stops.length} arrêt{route.stops.length > 1 ? "s" : ""}
                    {" · "}
                    {route.stops.filter((s) => s.appel.type === "preventif").length} PM
                    {" · "}
                    {route.stops.filter((s) => s.appel.type === "reactif").length} appel(s)
                  </span>
                </h3>
                <ol>
                  {route.stops.map((stop, index) => (
                    <li
                      key={stop.appel.id}
                      className={`gt-overview-stop ${stop.appel.type}`}
                    >
                      <span className="badge">{index + 1}</span>
                      <div>
                        <p className="gt-overview-title">
                          {shortTitle(stop.appel.magasin)}
                        </p>
                        <StopDetail
                          appel={stop.appel}
                          timeLabel={stopTimeLabel(stop)}
                        />
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )
      ) : withWork.length === 0 ? (
        <p className="gt-section-empty">
          Aucun arrêt encore — générez les routes pour remplir la liste.
        </p>
      ) : (
        <>
          <div className="gt-results-nav">
            {withWork.map((route) => (
              <button
                key={route.tech.id}
                type="button"
                className={
                  route.tech.id === current.tech.id ? "gt-btn" : "gt-btn-ghost"
                }
                onClick={() => setTechId(route.tech.id)}
              >
                {route.tech.name} ({route.stops.length})
              </button>
            ))}
          </div>

          {current.error ? <p className="gt-error">{current.error}</p> : null}

          {current.stops.length > 0 ? (
            <div className="gt-share">
              <a
                className="gt-btn"
                href={mapsUrl}
                target="_blank"
                rel="noreferrer"
              >
                Ouvrir dans Google Maps
              </a>
              <button
                type="button"
                className="gt-btn-ghost"
                onClick={sendToTech}
              >
                Envoyer au technicien
              </button>
              <button type="button" className="gt-btn-ghost" onClick={copyLink}>
                {copyState}
              </button>
            </div>
          ) : null}

          <ol className="optimized-list">
            {current.stops.map((stop, index) => (
              <li
                key={stop.appel.id}
                className={`optimized-item${stop.pinned ? " gt-stop-pin" : ""}`}
              >
                <span className="badge">{index + 1}</span>
                <div>
                  <p className="optimized-address">
                    {shortTitle(stop.appel.magasin)}
                    {stop.pinned ? " · planifié" : ""}
                  </p>
                  <StopDetail
                    appel={stop.appel}
                    timeLabel={
                      current.google?.optimizedStopDetails[index]
                        ? `${current.google.optimizedStopDetails[index].arriveLabel} à ${current.google.optimizedStopDetails[index].leaveLabel}`
                        : stopTimeLabel(stop)
                    }
                  />
                  {stop.reason ? (
                    <p className="optimized-leg">{stop.reason}</p>
                  ) : null}
                  {current.google?.legs[index] ? (
                    <p className="optimized-leg">
                      Trajet vers cet arrêt :{" "}
                      {current.google.legs[index].durationText} ·{" "}
                      {current.google.legs[index].distanceText}
                    </p>
                  ) : stop.driveMin != null ? (
                    <p className="optimized-leg">
                      Trajet vers cet arrêt : {stop.driveMin} min ·{" "}
                      {formatKmFr(stop.driveKm ?? 0)}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>

          {current.google ? (
            <RouteMap
              result={current.google}
              defaultCenter={DRUMMONDVILLE_CENTER}
            />
          ) : (
            <StopsMap {...mapPoints(current.stops)} />
          )}
        </>
      )}

      {remoteTrips.length > 0 ? (
        <div className="gt-remote">
          <h3>Voyages dédiés</h3>
          <p>
            Ces appels ne rentrent pas dans un aller-retour entre 8 h et 17 h
            depuis Drummondville. Ils sont groupés par secteur et ne sont pas
            posés au calendrier.
          </p>
          {remoteTrips.map((trip) => (
            <article key={trip.id} className="gt-remote-card">
              <header>
                <strong>
                  {trip.kind === "nuitée" ? "Nuitée" : "Trajet dédié"} · {trip.area}
                </strong>
                <span>
                  {trip.calls.length} appel{trip.calls.length > 1 ? "s" : ""} · aller{" "}
                  {formatHoursFr(trip.depotOneWayMin)}
                  {trip.localDriveMin > 0
                    ? ` · ${formatHoursFr(trip.localDriveMin)} entre les arrêts`
                    : ""}
                </span>
              </header>
              <p>{trip.reason}</p>
              <ol>
                {trip.calls.map((stop) => (
                  <li key={stop.appel.id}>
                    <span className={`gt-tag ${stop.appel.type}`}>
                      {stop.appel.type === "preventif" ? "Préventif" : "Réactif"}
                    </span>{" "}
                    {stop.appel.magasin}
                    <em>{stop.reason}</em>
                  </li>
                ))}
              </ol>
            </article>
          ))}
        </div>
      ) : null}

      {unassigned.length > 0 ? (
        <div className="gt-unassigned">
          <h3>Non assignés ({unassigned.length})</h3>
          {unassigned.some((item) => item.reason.startsWith("Adresse à valider")) ? (
            <div className="gt-validate">
              <strong>Adresse à valider</strong>
              <ul>
                {unassigned
                  .filter((item) => item.reason.startsWith("Adresse à valider"))
                  .map((item) => (
                    <li key={item.appel.id}>
                      <strong>{item.appel.magasin}</strong>
                      <span>
                        Adresse à valider — {item.appel.adresse || "aucune adresse"}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
          <ul>
            {unassigned
              .filter(
                (item) =>
                  !item.reason.startsWith("Adresse à valider") &&
                  (item.appel.type === "reactif" || item.appel.planifie),
              )
              .slice(0, 12)
              .map((item) => (
                <li key={item.appel.id}>
                  <strong>{item.appel.magasin}</strong>
                  <span>{item.reason}</span>
                </li>
              ))}
          </ul>
          {unassigned.filter(
            (item) =>
              item.appel.type === "preventif" &&
              !item.appel.planifie &&
              !item.reason.startsWith("Adresse à valider"),
          ).length > 0 ? (
            <p>
              {
                unassigned.filter(
                  (item) =>
                    item.appel.type === "preventif" &&
                    !item.appel.planifie &&
                    !item.reason.startsWith("Adresse à valider"),
                ).length
              }{" "}
              préventif(s) restent hors tournée (quota du jour ou journée déjà pleine).
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
