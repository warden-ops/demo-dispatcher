import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bookedOvertimeNotice, stopOvertimeNotice } from "./overtime-display";
import type { Appel, DayStop, TechRoute } from "./types";

function appel(partial: Partial<Appel> = {}): Appel {
  return {
    id: "1",
    type: "reactif",
    magasin: "CT1202",
    adresse: "1 rue Test, Saint-Rémi",
    ville: "Saint-Rémi",
    region: "Montérégie",
    equipement: "Roller Grill",
    equipementId: 4,
    netsuiteId: "1",
    planifie: true,
    heure: "16:15",
    techId: "1",
    openedAt: "2026-12-15",
    ...partial,
  };
}

describe("affichage des retours après 17 h", () => {
  it("signale clairement un rendez-vous fixe qui fait rentrer après 17 h", () => {
    const stop: DayStop = {
      appel: appel(),
      minutesOnSite: 120,
      pinned: true,
      leaveMin: 18 * 60 + 15,
      overtimeWarning:
        "Retour après 17 h imposé par le rendez-vous NetSuite de 16:15 : fin sur place 18:15, retour estimé 19:37.",
    };
    const route: Pick<TechRoute, "finishMin" | "stops" | "returnDriveMin" | "overtimeWarning" | "bookedOvertime"> = {
      finishMin: 19 * 60 + 37,
      returnDriveMin: 82,
      bookedOvertime: true,
      stops: [stop],
      overtimeWarning: "Retour à 19:37 imposé par un rendez-vous fixe NetSuite (après 17 h).",
    };
    assert.match(bookedOvertimeNotice(route) ?? "", /19:37/);
    assert.match(bookedOvertimeNotice(route) ?? "", /17 h/);
    assert.match(stopOvertimeNotice(stop, route.finishMin) ?? "", /16:15/);
  });

  it("indique qu'une heure NetSuite a été avancée pour rentrer avant 17 h", () => {
    const stop: DayStop = {
      appel: appel(),
      minutesOnSite: 120,
      pinned: false,
      originalHeure: "16:15",
      leaveMin: 16 * 60,
    };
    assert.match(stopOvertimeNotice(stop) ?? "", /16:15/);
    assert.match(stopOvertimeNotice(stop) ?? "", /avancée/);
    assert.equal(
      bookedOvertimeNotice({
        finishMin: 16 * 60 + 50,
        returnDriveMin: 50,
        stops: [stop],
      }),
      null,
    );
  });
});
