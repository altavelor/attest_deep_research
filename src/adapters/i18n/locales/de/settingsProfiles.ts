import type { EnSettingsProfilesMessages } from "../en/settingsProfiles";

export const settingsProfiles: EnSettingsProfilesMessages = {
  "settings.status.suspended": "Ausgesetzt",
  "settings.row.more": "Weitere Aktionen für {name}",
  "settings.row.edit": "{name} bearbeiten",
  "settings.row.delete": "Löschen",

  "settings.profileList.tag.agent": "Agent",
  "settings.profileList.tag.tools": "Tools",
  "settings.profileList.tag.vision": "Bilder",
  "settings.profileList.tag.instant": "Sofort",

  "settings.capability.status": "{tools} · {agent} · {vision}",
  "settings.capability.entry": "{subject}: {phase}",
  "settings.capability.subject.tools": "Werkzeug-Unterstützung",
  "settings.capability.subject.agent": "Agentenmodus-Unterstützung",
  "settings.capability.subject.vision": "Bildunterstützung",
  "settings.capability.phase.testing": "Test läuft…",
  "settings.capability.phase.verified": "Bestätigt",
  "settings.capability.phase.advertised": "Vom Anbieter angegeben",
  "settings.capability.phase.notVerified": "Nicht bestätigt",
  "settings.capability.phase.failed": "Fehlgeschlagen",
  "settings.capability.phase.notTested": "Nicht getestet",

  "settings.models.heading": "Modelle",
  "settings.models.desc":
    "Anbieter-Endpunkte sowie die Chat- und Embedding-Modelle, die sie nutzen.",
  "settings.models.server.title": "Server",
  "settings.models.server.empty": "Noch keine Server",
  "settings.models.server.addAction": "Server hinzufügen",
  "settings.models.server.status.models": "Modelle: {count}",
  "settings.models.server.apiFormat.openai": "OpenAI-kompatibel",
  "settings.models.server.deleteBlockedTooltip": "Zuerst abhängige Modellprofile löschen",
  "settings.models.chat.title": "Chat-Modelle",
  "settings.models.chat.defaultBadge": "Standard",
  "settings.models.chat.addAction": "Modell hinzufügen",
  "settings.models.chat.testAction": "Testen",
  "settings.models.chat.menuTest": "Funktionen testen",
  "settings.models.chat.testingLabel": "Fähigkeiten werden getestet…",
  "settings.models.chat.testingNotice": "Fähigkeiten für {profile} werden getestet.",
  "settings.models.embedding.title": "Embedding-Modelle",
  "settings.models.embedding.addAction": "Embedding-Modell hinzufügen",
  "settings.models.embedding.empty": "Noch keine Embedding-Modelle",
  "settings.models.embedding.deleteBlockedTooltip":
    "Dieses Embedding-Modell wird von einem Indexprofil verwendet",
  "settings.models.embedding.defaultBadge": "Standard",
  "settings.models.embedding.defaultBadgeTitle": "Standard-Embedding-Modell",
  "settings.models.embedding.defaultAction": "Standardmodell",
  "settings.models.embedding.setDefaultAction": "Als Standardmodell festlegen",

  "settings.prober.capabilityDetectionFailed":
    "Erkennung der Fähigkeiten für {profile} fehlgeschlagen.",
  "settings.prober.toolCapabilityDetectionFailed":
    "Erkennung der Tool-Fähigkeiten für {profile} fehlgeschlagen.",
  "settings.prober.visionCapabilityDetectionFailed":
    "Erkennung der Bildunterstützung für {profile} fehlgeschlagen.",
  "settings.prober.agentCapabilityDetectionFailed":
    "Erkennung der Agent-Modus-Fähigkeit für {profile} fehlgeschlagen.",

  "settings.profileModal.error.requiredFields": "Alle Pflichtfelder ausfüllen.",
  "settings.profileModal.error.nameLength": "Der Name muss 1–{max} Zeichen lang sein.",
  "settings.profileModal.error.nameUnique": "Der Name muss eindeutig sein.",

  "settings.serverModal.editTitle": "Serverprofil bearbeiten",
  "settings.serverModal.addTitle": "Serverprofil hinzufügen",
  "settings.serverModal.preset.name": "Anbieter",
  "settings.serverModal.preset.desc":
    "Füllt Basis-URL und API-Format eines bekannten Anbieters aus. Für jeden anderen Endpunkt „Benutzerdefiniert“ wählen.",
  "settings.serverModal.preset.custom": "Benutzerdefiniert",
  "settings.serverModal.name.name": "Name",
  "settings.serverModal.name.desc":
    "Lesbarer Name, der in den Einstellungen und in Modellauswahlfeldern angezeigt wird. Maximal {max} Zeichen.",
  "settings.serverModal.baseUrl.name": "Basis-URL",
  "settings.serverModal.baseUrl.desc":
    "URL des Anbieter-Endpunkts, zum Beispiel eine API-Basis von OpenRouter, Ollama oder Anthropic.",
  "settings.serverModal.apiKey.name": "API-Schlüssel",
  "settings.serverModal.apiKey.desc":
    "Optional. Wird als Bearer-Token für Anbieter verwendet, die eine Authentifizierung verlangen.",

  "settings.modelProfileModal.editTitle.chat": "Chat-Modell-Profil bearbeiten",
  "settings.modelProfileModal.editTitle.embedding": "Embedding-Modell-Profil bearbeiten",
  "settings.modelProfileModal.addTitle.chat": "Chat-Modell-Profil hinzufügen",
  "settings.modelProfileModal.addTitle.embedding": "Embedding-Modell-Profil hinzufügen",
  "settings.modelProfileModal.name.name": "Name",
  "settings.modelProfileModal.name.desc":
    "Lesbarer Name, der in den Einstellungen und in den Chat-Bedienelementen angezeigt wird. Maximal {max} Zeichen.",
  "settings.modelProfileModal.server.name": "Server",
  "settings.modelProfileModal.server.desc":
    "Anbieter-Endpunkt, über den dieses Modell aufgerufen wird.",
  "settings.modelProfileModal.model.name": "Modell",
  "settings.modelProfileModal.model.desc":
    "Modellname, der vom ausgewählten Serverprofil abgerufen wird.",
  "settings.modelProfileModal.model.placeholder": "Modelle abrufen, dann zum Filtern tippen",
  "settings.modelProfileModal.model.fetch": "Abrufen",
  "settings.modelProfileModal.model.empty": "Keine passenden Modelle",
  "settings.modelProfileModal.temperature.name": "Temperatur",
  "settings.modelProfileModal.temperature.desc":
    "Optional. Steuert die Zufälligkeit der Antwort; leer nutzt den Standard des Anbieters oder der App.",
  "settings.modelProfileModal.maxTokens.name": "Maximale Token",
  "settings.modelProfileModal.maxTokens.desc":
    "Optional. Begrenzt die Antwortlänge; leer nutzt den Standard von Anbieter/Modell oder 4096 bei Anthropic.",
  "settings.modelProfileModal.contextSize.name": "Kontextgröße",
  "settings.modelProfileModal.contextSize.desc":
    "Optionales Token-Limit. Wird nach Möglichkeit aus den Modell-Metadaten gefüllt und zur Durchsetzung des Kontextfensters im Chat genutzt.",
  "settings.modelProfileModal.error.selectServer": "Zuerst ein Serverprofil auswählen.",
  "settings.modelProfileModal.error.activeServer": "Ein aktives Serverprofil auswählen.",
  "settings.modelProfileModal.error.fetchModels":
    "Vor dem Anlegen eines Modellprofils die Modelle abrufen.",
  "settings.modelProfileModal.error.reasoningEffort":
    "Der Reasoning-Aufwand muss dem Anbieterstandard entsprechen oder als Fähigkeit bestätigt sein.",
  "settings.modelProfileModal.error.reasoningSummary":
    "Reasoning-Zusammenfassungen wurden für dieses Profil nicht bestätigt.",

  "settings.capabilityControls.heading": "Fähigkeiten",
  "settings.capabilityControls.testTooltip": "Fähigkeiten testen — {status}",
  "settings.capabilityControls.testingTooltip": "Fähigkeitstest läuft …",
  "settings.capabilityControls.retestTooltip": "Fähigkeiten erneut testen — {status}",
  "settings.capabilityControls.agentic.name": "Agentenmodus",
  "settings.capabilityControls.agentic.desc":
    "Bestätigte Unterstützung des Agent-Modus aktivieren.",
  "settings.capabilityControls.effort.name": "Reasoning-Aufwand",
  "settings.capabilityControls.effort.desc":
    "Auto nutzt den Anbieterstandard oder einen bestätigten Wert.",
  "settings.capabilityControls.effort.auto": "Auto",
  "settings.capabilityControls.effort.enableAgentic":
    "Agentenmodus aktivieren, um einen Reasoning-Aufwand zu wählen.",
  "settings.capabilityControls.tools.name": "Vault-Bearbeitungswerkzeuge",
  "settings.capabilityControls.tools.desc":
    "Diesem Modell erlauben, Notizen zu erstellen, zu bearbeiten und zu löschen sowie heruntergeladene Dokumente im Vault zu speichern. Notizen können unabhängig davon gelesen und durchsucht werden.",
  "settings.capabilityControls.images.name": "Bilder",
  "settings.capabilityControls.images.desc":
    "Diesem Modell erlauben, Bilder zu empfangen — angehängte Bilder, Bilder aus Seiten und Dokumenten sowie gerenderte PDF-Seiten. Ausschalten, damit keine Bilder an diesen Anbieter gesendet werden.",
  "settings.capabilityControls.notVerified": "Vom Fähigkeitstest nicht bestätigt.",
  "settings.capabilityControls.notTested": "Noch nicht getestet.",

  "settings.health.attention": "Braucht Aufmerksamkeit: {count}",
  "settings.health.ok": "Alles bereit",
  "settings.health.count.servers": "Server: {count}",
  "settings.health.count.chat": "Chat-Modelle: {count}",
  "settings.health.count.embedding": "Embedding-Modelle: {count}",
  "settings.health.count.indexes": "Indizes: {count}",
  "settings.health.lastIndexed": "zuletzt indiziert {when}",
  "settings.health.noChatModel": "Kein Chat-Modell",
  "settings.health.action.test": "Testen",
  "settings.health.action.fix": "Beheben",
};
