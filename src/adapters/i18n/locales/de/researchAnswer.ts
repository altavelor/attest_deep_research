import { researchAnswerMessages } from "../../researchAnswerMessages";

export const researchAnswer = researchAnswerMessages({
  stopReasonLine: "Abbruchgrund: {reason}",
  stopSettled: "Alle geplanten Zweige sind abgeschlossen.",
  stopUser: "Vom Benutzer gestoppt.",
  stopBudget: "Das Recherchebudget ist erschöpft ({dimension}).",
  noBranchCompleted: "Kein Zweig wurde abgeschlossen. {reason}",
  partialReport: "Unvollständiger Bericht: Pflichtzweige fehlen ({branches}).",
  removedCitations: "{count} Zitat(e) ohne Quelle wurden aus den Ergebnissen entfernt.",
  reportTruncated:
    "Der Bericht wurde durch das Ausgabelimit abgeschnitten und ist möglicherweise unvollständig.",
  shortenedFindings:
    "Ein Teil des gesammelten Materials wurde vor der Zusammenfassung gekürzt. Themen: {topics}.",
  uncitedFindings:
    "Die Ergebnisse zu {topics} nennen keine prüfbare Quelle, ihre Aussagen sind daher nicht verifiziert.",
  turnCancelled: "Recherche abgebrochen.",
  turnPlanUpdated: "Plan auf Revision {revision} aktualisiert.",
  turnPlanRegenerated: "Plan neu erstellt (Revision {revision}).",
  turnPlanStale:
    "Der genehmigte Plan ist veraltet; fortfahren, neu planen oder die Recherche abbrechen.",
  turnNewPlan: "Ein neuer Plan ist zur Prüfung bereit.",
  turnFailed: "Recherche fehlgeschlagen: {reason}",
  turnNeedsClarification: "Die Recherche braucht Klärung: {count} Frage(n).",
  turnPlanReady: "Rechercheplan zur Prüfung bereit: {count} Zweige.",
  turnPlanReview: "Die Recherche schlägt {count} Planänderung(en) zu Ihrer Entscheidung vor.",
  turnReportReview:
    "Die Überprüfung schlägt {count} Korrektur(en) vor. Wählen Sie aus, welche ausgeführt werden sollen.",
  turnReportUnwritten:
    "Der Bericht wurde nicht geschrieben: {reason}\n\nSie können ihn erneut schreiben lassen oder die Recherche abbrechen, bevor Sie eine neue starten.",
  materialsNote: "Gesammeltes Material: {title}",
  cancelledByUser: "Vom Benutzer abgebrochen.",
  interruptedPlanning: "Während der Planung unterbrochen.",
  stoppedDrafting: "Beim Entwerfen des Plans gestoppt.",
  planFailed: "Der Plan konnte nicht erstellt werden.",
  dimensionBranchAttempts: "Zweigversuche",
  dimensionModelRounds: "Modellrunden",
  dimensionSearches: "Suchen",
  dimensionBudget: "Budget",
  dependsOnFailed: "Hängt von „{title}“ ab, das nicht abgeschlossen wurde.",
  cancelledByReview: "Durch die Planprüfung abgebrochen: {reason}",
  reviewFixNotRun: "Die Korrektur wurde vor der Überarbeitung des Berichts nicht ausgeführt.",
  attemptAbandoned: "Der Versuch stoppte nicht rechtzeitig und wurde aufgegeben.",
  attemptFailed: "Der Versuch ist fehlgeschlagen: {reason}",
  attemptFailedPlain: "Der Versuch ist fehlgeschlagen.",
  branchUnavailable: "Für den Zweig ist in diesem Chat keine Quelle verfügbar.",
  noFindings: "Der Zweig hat keine Ergebnisse geliefert.",
});
