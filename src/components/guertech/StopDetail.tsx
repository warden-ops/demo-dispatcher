"use client";

import {
  NO_MACHINE_LABEL,
  NO_WORK_LABEL,
  stopPreview,
} from "@/lib/guertech/stop-preview";
import type { Appel } from "@/lib/guertech/types";

/**
 * Fiche d'un arrêt : type (PM ou Appel), travaux à faire, machine, adresse.
 * Tout vient de NetSuite. Un champ vide est dit vide, jamais inventé.
 */
export function StopDetail({
  appel,
  timeLabel,
  compact = false,
}: {
  appel: Appel;
  timeLabel?: string;
  compact?: boolean;
}) {
  const p = stopPreview(appel);
  return (
    <div className={`gt-stop-detail${compact ? " compact" : ""}`}>
      <div className="gt-stop-detail-head">
        <span className={`gt-tag ${p.type}`} title={p.typeLong}>
          {p.typeLong}
        </span>
        {timeLabel ? <span className="gt-stop-time">{timeLabel}</span> : null}
        {p.caseNumber ? (
          <span className="gt-stop-case">{p.caseNumber}</span>
        ) : null}
      </div>
      <dl className="gt-stop-fields">
        <div>
          <dt>Travaux à faire</dt>
          <dd className={p.work ? "gt-stop-work" : "gt-stop-missing"}>
            {p.work || NO_WORK_LABEL}
          </dd>
        </div>
        <div>
          <dt>Machine</dt>
          <dd className={p.machines.length > 0 ? undefined : "gt-stop-missing"}>
            {p.machines.length > 0
              ? p.machines.map((machine) => (
                  <span key={machine} className="gt-stop-machine">
                    {machine}
                  </span>
                ))
              : NO_MACHINE_LABEL}
          </dd>
        </div>
        <div>
          <dt>Adresse</dt>
          <dd>
            {p.mapsUrl ? (
              <a href={p.mapsUrl} target="_blank" rel="noreferrer">
                {p.address}
              </a>
            ) : (
              <span className="gt-stop-missing">Aucune adresse</span>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}
