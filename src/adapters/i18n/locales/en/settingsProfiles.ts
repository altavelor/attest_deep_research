export const settingsProfiles = {
  "settings.status.suspended": "Suspended",
  "settings.row.more": "More actions for {name}",
  "settings.row.edit": "Edit {name}",
  "settings.row.delete": "Delete",

  "settings.profileList.tag.agent": "Agent",
  "settings.profileList.tag.tools": "Tools",
  "settings.profileList.tag.vision": "Vision",
  "settings.profileList.tag.instant": "Instant",

  "settings.capability.status": "{tools} · {agent} · {vision}",
  "settings.capability.entry": "{subject}: {phase}",
  "settings.capability.subject.tools": "Tools support",
  "settings.capability.subject.agent": "Agent mode support",
  "settings.capability.subject.vision": "Vision support",
  "settings.capability.phase.testing": "Testing…",
  "settings.capability.phase.verified": "Verified",
  "settings.capability.phase.advertised": "Reported by provider",
  "settings.capability.phase.notVerified": "Not verified",
  "settings.capability.phase.failed": "Failed",
  "settings.capability.phase.notTested": "Not tested",

  "settings.models.heading": "Models",
  "settings.models.desc": "Provider endpoints and the chat or embedding models that use them.",
  "settings.models.server.title": "Servers",
  "settings.models.server.empty": "No servers yet",
  "settings.models.server.addAction": "Add server",
  "settings.models.server.status.models": "Models: {count}",
  "settings.models.server.apiFormat.openai": "OpenAI-compatible",
  "settings.models.server.deleteBlockedTooltip": "Delete dependent model profiles first",
  "settings.models.chat.title": "Chat models",
  "settings.models.chat.defaultBadge": "Default",
  "settings.models.chat.addAction": "Add model",
  "settings.models.chat.testAction": "Test",
  "settings.models.chat.menuTest": "Test capabilities",
  "settings.models.chat.testingLabel": "Testing capabilities…",
  "settings.models.chat.testingNotice": "Testing capabilities for {profile}.",
  "settings.models.embedding.title": "Embedding models",
  "settings.models.embedding.addAction": "Add embedding model",
  "settings.models.embedding.empty": "No embedding models yet",
  "settings.models.embedding.deleteBlockedTooltip":
    "This embedding model is used by an index profile",
  "settings.models.embedding.defaultBadge": "Default",
  "settings.models.embedding.defaultBadgeTitle": "Default embedding model",
  "settings.models.embedding.defaultAction": "Default model",
  "settings.models.embedding.setDefaultAction": "Set as default model",

  "settings.prober.capabilityDetectionFailed": "Capability detection failed for {profile}.",
  "settings.prober.toolCapabilityDetectionFailed":
    "Tool capability detection failed for {profile}.",
  "settings.prober.visionCapabilityDetectionFailed":
    "Vision capability detection failed for {profile}.",
  "settings.prober.agentCapabilityDetectionFailed":
    "Agent mode capability detection failed for {profile}.",

  "settings.profileModal.error.requiredFields": "Fill all required fields.",
  "settings.profileModal.error.nameLength": "Name must be 1-{max} characters.",
  "settings.profileModal.error.nameUnique": "Name must be unique.",

  "settings.serverModal.editTitle": "Edit server profile",
  "settings.serverModal.addTitle": "Add server profile",
  "settings.serverModal.preset.name": "Provider",
  "settings.serverModal.preset.desc":
    "Fills the base URL and API format for a known provider. Choose Custom for any other endpoint.",
  "settings.serverModal.preset.custom": "Custom",
  "settings.serverModal.name.name": "Name",
  "settings.serverModal.name.desc":
    "Human-readable name shown in settings and model selectors. Max {max} characters.",
  "settings.serverModal.baseUrl.name": "Base URL",
  "settings.serverModal.baseUrl.desc":
    "Provider endpoint URL, for example an OpenRouter, Ollama, or Anthropic API base.",
  "settings.serverModal.apiKey.name": "API key",
  "settings.serverModal.apiKey.desc":
    "Optional. Used as a bearer token for providers that require authentication.",

  "settings.modelProfileModal.editTitle.chat": "Edit chat model profile",
  "settings.modelProfileModal.editTitle.embedding": "Edit embedding model profile",
  "settings.modelProfileModal.addTitle.chat": "Add chat model profile",
  "settings.modelProfileModal.addTitle.embedding": "Add embedding model profile",
  "settings.modelProfileModal.name.name": "Name",
  "settings.modelProfileModal.name.desc":
    "Human-readable name shown in settings and chat controls. Max {max} characters.",
  "settings.modelProfileModal.server.name": "Server",
  "settings.modelProfileModal.server.desc": "Provider endpoint used to call this model.",
  "settings.modelProfileModal.model.name": "Model",
  "settings.modelProfileModal.model.desc": "Model name fetched from the selected server profile.",
  "settings.modelProfileModal.model.placeholder": "Fetch models, then type to filter",
  "settings.modelProfileModal.model.fetch": "Fetch",
  "settings.modelProfileModal.model.empty": "No matching models",
  "settings.modelProfileModal.temperature.name": "Temperature",
  "settings.modelProfileModal.temperature.desc":
    "Optional. Controls response randomness; blank uses the provider or app default.",
  "settings.modelProfileModal.maxTokens.name": "Max tokens",
  "settings.modelProfileModal.maxTokens.desc":
    "Optional. Limits response length; blank uses provider/model default or 4096 for Anthropic.",
  "settings.modelProfileModal.contextSize.name": "Context size",
  "settings.modelProfileModal.contextSize.desc":
    "Optional token limit. Filled from model metadata when available and used to enforce the chat context window.",
  "settings.modelProfileModal.error.selectServer": "Select a server profile first.",
  "settings.modelProfileModal.error.activeServer": "Select an active server profile.",
  "settings.modelProfileModal.error.fetchModels": "Fetch models before creating a model profile.",
  "settings.modelProfileModal.error.reasoningEffort":
    "Reasoning effort must be provider-default or capability-verified.",
  "settings.modelProfileModal.error.reasoningSummary":
    "Reasoning summaries were not verified for this profile.",

  "settings.capabilityControls.heading": "Capabilities",
  "settings.capabilityControls.testTooltip": "Test capabilities — {status}",
  "settings.capabilityControls.testingTooltip": "Capability test in progress…",
  "settings.capabilityControls.retestTooltip": "Re-test capabilities — {status}",
  "settings.capabilityControls.agentic.name": "Agentic mode",
  "settings.capabilityControls.agentic.desc": "Enable verified agent mode support.",
  "settings.capabilityControls.effort.name": "Reasoning effort",
  "settings.capabilityControls.effort.desc": "Auto uses the provider default or a verified value.",
  "settings.capabilityControls.effort.auto": "Auto",
  "settings.capabilityControls.effort.enableAgentic":
    "Enable agentic mode to choose a reasoning effort.",
  "settings.capabilityControls.tools.name": "Vault edit tools",
  "settings.capabilityControls.tools.desc":
    "Allow this model to create, edit, and delete notes and save downloaded documents to the vault. Reading and searching notes are available independently.",
  "settings.capabilityControls.images.name": "Images",
  "settings.capabilityControls.images.desc":
    "Let this model receive images — attached pictures, pictures found in pages and documents, and rendered PDF pages. Turn off to keep images from being sent to this provider.",
  "settings.capabilityControls.notVerified": "Not verified by the capability test.",
  "settings.capabilityControls.notTested": "Not tested yet.",

  "settings.health.attention": "Needs attention: {count}",
  "settings.health.ok": "All set",
  "settings.health.count.servers": "Servers: {count}",
  "settings.health.count.chat": "Chat models: {count}",
  "settings.health.count.embedding": "Embedding models: {count}",
  "settings.health.count.indexes": "Indexes: {count}",
  "settings.health.lastIndexed": "last indexed {when}",
  "settings.health.noChatModel": "No chat model",
  "settings.health.action.test": "Test",
  "settings.health.action.fix": "Fix",
};

export type EnSettingsProfilesMessages = Record<keyof typeof settingsProfiles, string>;
