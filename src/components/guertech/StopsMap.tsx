"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type { MapPoint } from "@/lib/guertech/stop-preview";

/**
 * Carte des arrêts de la journée d'un technicien. Fond OpenStreetMap,
 * points posés avec les coordonnées NetSuite : aucune clé ni facturation
 * Google requise. Les marqueurs sont numérotés dans l'ordre de la tournée.
 */
export function StopsMap({
  points,
  missing,
}: {
  points: MapPoint[];
  missing: string[];
}) {
  const host = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = host.current;
    if (!node || points.length === 0) return;
    let disposed = false;
    let cleanup = () => {};

    void import("leaflet").then((L) => {
      if (disposed || !host.current) return;
      const map = L.map(host.current, { scrollWheelZoom: true });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: "© OpenStreetMap",
      }).addTo(map);

      const latLngs = points.map((point) => L.latLng(point.lat, point.lng));
      if (latLngs.length > 1) {
        L.polyline(latLngs, {
          color: "#0F4C5C",
          weight: 4,
          opacity: 0.8,
          dashArray: "6 8",
        }).addTo(map);
      }
      points.forEach((point) => {
        const color = point.type === "reactif" ? "#9b2c2c" : "#b7791f";
        const icon = L.divIcon({
          className: "gt-map-pin-wrap",
          html: `<span class="gt-map-pin" style="background:${color}">${point.label}</span>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });
        const popup = document.createElement("div");
        popup.className = "gt-map-popup";
        popup.textContent = point.popup;
        L.marker([point.lat, point.lng], { icon }).bindPopup(popup).addTo(map);
      });
      map.fitBounds(L.latLngBounds(latLngs), { padding: [36, 36], maxZoom: 13 });
      cleanup = () => map.remove();
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, [points]);

  return (
    <section className="gt-stops-map">
      <h3>Carte de la tournée</h3>
      {points.length === 0 ? (
        <p className="gt-section-empty">
          Aucune coordonnée connue pour les arrêts de ce technicien.
        </p>
      ) : (
        <div ref={host} className="gt-stops-map-canvas" />
      )}
      {missing.length > 0 ? (
        <p className="gt-stops-map-note">
          Sans coordonnées, non placés sur la carte : {missing.join(" ; ")}
        </p>
      ) : null}
    </section>
  );
}
