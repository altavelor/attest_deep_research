export const settings = {
  "settings.language.heading": "Language",
  "settings.language.name": "Interface language",
  "settings.language.desc":
    "Language of the Attest interface. Applies without restarting Obsidian.",
  "settings.language.auto": "Automatic (follow Obsidian)",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "Quick start",
  "settings.tab.quickStart.steps":
    "1. Add a server → 2. Add a chat model → 3. (optional) Add an index",
  "settings.tab.gateHint": "Add a chat model profile first",
  "settings.tab.setup.name": "Setup wizard",
  "settings.tab.setup.rerunDesc":
    "Reopens the wizard filled in with your current setup and updates the profiles it created.",
  "settings.tab.setup.rerunAction": "Run setup again",
  "settings.tab.setup.action": "Run setup",

  "settings.advanced.debugMode.name": "Debug mode",
  "settings.advanced.debugMode.desc":
    "Log plugin request and response details. API keys are redacted.",

  "settings.retrieval.heading": "Retrieval",
  "settings.retrieval.desc":
    "Controls how Attest finds local, graph, index, document, and web evidence before answering.",
  "settings.retrieval.graph.heading": "Obsidian graph",
  "settings.retrieval.useLinkedNotes.name": "Use linked notes",
  "settings.retrieval.useLinkedNotes.desc":
    "Discover linked notes from @mentions, active files, and included attachments before retrieval.",
  "settings.retrieval.includeBacklinks.name": "Include backlinks",
  "settings.retrieval.includeBacklinks.desc":
    "Use one-hop backlinks as graph candidates. Backlink notes are not traversed further.",
  "settings.retrieval.expandFilteredContextThroughLinks.name":
    "Expand filtered files through links",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "When attached files are in Filter mode, also search their linked graph neighbors.",
  "settings.retrieval.graphDepth.name": "Graph depth",
  "settings.retrieval.graphDepth.desc":
    "Depth 1 follows direct links, embeds, and backlinks. Depth 2 is reserved for advanced debugging.",
  "settings.retrieval.search.heading": "Search",
  "settings.retrieval.expandSearchQuery.name": "Expand search query",
  "settings.retrieval.expandSearchQuery.desc":
    "Generate cross-language query variants before retrieval so notes written in other languages are found. Uses an extra chat-model call per search.",
  "settings.retrieval.calculations.heading": "Calculations",
  "settings.retrieval.scriptCalculations.name": "Sandboxed calculations",
  "settings.retrieval.scriptCalculations.desc":
    "Let the research agent compute derived numbers (percentages, conversions, sums) as JavaScript in an isolated sandbox without network or vault access. The code and result appear in the chain.",
  "settings.retrieval.web.heading": "Web",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "Use web for freshness questions",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "Give web evidence more budget when a question asks for current, latest, price, or release information.",
  "settings.retrieval.webIndex.enabled.name": "Use the web index",
  "settings.retrieval.webIndex.enabled.desc":
    "Keep the web pages a chat reads in a per-chat index and search them by meaning. Turn off to read pages directly, in every mode and at every depth.",
  "settings.retrieval.webIndex.model.name": "Web index model",
  "settings.retrieval.webIndex.model.desc":
    "Embedding model used for web pages. Chunk and batch sizes come from the active index profile.",
  "settings.retrieval.webIndex.model.fromIndexProfile": "From the active index profile",
  "settings.retrieval.webIndex.model.deletedOption": "Deleted profile",
  "settings.retrieval.webIndex.model.issue.missing":
    "The chosen embedding model profile was deleted. Pages are read directly.",
  "settings.retrieval.webIndex.model.issue.noServer":
    "The server of the chosen embedding model profile was deleted. Pages are read directly.",
  "settings.retrieval.webIndex.model.issue.suspended":
    "The chosen embedding model profile is suspended: {reason} Pages are read directly.",
  "settings.retrieval.webIndex.model.issue.noModel":
    "The chosen embedding model profile has no model selected. Pages are read directly.",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "The chosen model cannot create embeddings. Pages are read directly.",
  "settings.retrieval.pageReader.name": "Page reading model",
  "settings.retrieval.pageReader.desc":
    "Chat model that reads loaded pages for the question of a run and returns quotes. A fast model without reasoning cuts cost and time. The text of the pages, the question and the user's previous message go to its server.",
  "settings.retrieval.pageReader.fromRun": "Same as the chat model",
  "settings.retrieval.pageReader.issue.missing":
    "The chosen page reading model was deleted. The chat model reads pages.",
  "settings.retrieval.pageReader.issue.noServer":
    "The server of the chosen page reading model was deleted. The chat model reads pages.",
  "settings.retrieval.pageReader.issue.suspended":
    "The chosen page reading model is suspended: {reason} The chat model reads pages.",
  "settings.retrieval.pageReader.issue.noModel":
    "The chosen page reading model has no model selected. The chat model reads pages.",
  "settings.retrieval.webIndex.chatLimit.name": "Size limit per chat",
  "settings.retrieval.webIndex.chatLimit.desc":
    "When a chat index grows past this size, its uncited pages are removed.",
  "settings.retrieval.webIndex.totalLimit.name": "Size limit for all chats",
  "settings.retrieval.webIndex.totalLimit.desc":
    "When all chat indexes together grow past this size, uncited pages leave the least recently used chats first.",
  "settings.retrieval.webIndex.totalLimit.used": "Used now: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} MB",

  "settings.newChatDefaults.heading": "New chat defaults",
  "settings.newChatDefaults.desc":
    "Starting configuration of every new chat. Saved chats keep their own settings.",
  "settings.newChatDefaults.source.name": "Default source",
  "settings.newChatDefaults.source.desc": "Evidence sources a new chat starts with.",
  "settings.newChatDefaults.source.none": "None",
  "settings.newChatDefaults.source.indexOnly": "Index",
  "settings.newChatDefaults.source.webOnly": "Web",
  "settings.newChatDefaults.source.indexAndWeb": "Index + Web",
  "settings.newChatDefaults.index.name": "Default index",
  "settings.newChatDefaults.index.desc":
    "Index profile a new chat starts with, used whenever the source includes Index.",
  "settings.newChatDefaults.index.empty": "No available index profiles",
  "settings.newChatDefaults.mode.name": "Default mode",
  "settings.newChatDefaults.mode.desc": "Research mode a new chat starts with.",
  "settings.newChatDefaults.mode.descBlocked": "Research mode a new chat starts with. {hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "Thinking needs a chat model with a verified Agent capability. Test the model's capabilities to enable it.",
  "settings.newChatDefaults.mode.instant": "Instant",
  "settings.newChatDefaults.mode.thinking": "Thinking",
  "settings.newChatDefaults.model.name": "Default model",
  "settings.newChatDefaults.model.desc": "Chat model profile a new chat starts with.",
  "settings.newChatDefaults.model.empty": "No available chat model profiles",
  "settings.newChatDefaults.activeFile.name": "Include active file as context",
  "settings.newChatDefaults.activeFile.desc":
    "Automatically include the currently open supported file as explicit chat context.",

  "settings.webSources.heading": "External sources",
  "settings.webSources.desc":
    "Web search over the enabled sources. Only your typed question is sent, never vault content.",
  "settings.webSources.count": "{enabled} of {total} enabled",
  "settings.webSources.column.source": "Source",
  "settings.webSources.column.actions": "Actions",
  "settings.webSources.column.state": "State",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "General web search",
  "settings.webSources.category.neural": "AI search",
  "settings.webSources.category.academic": "Academic",
  "settings.webSources.category.encyclopedia": "Encyclopedia",
  "settings.webSources.category.community": "Developer & community",
  "settings.webSources.category.news": "News",
  "settings.webSources.category.fetch": "Page fetch fallback",
  "settings.webSources.category.image": "Image search",
  "settings.webSources.activation.off": "Off",
  "settings.webSources.activation.auto": "Auto — used when the planner picks it",
  "settings.webSources.activation.always": "Always — queried on every web search",
  "settings.webSources.issue.unauthorized": "Credentials rejected — check the API key",
  "settings.webSources.issue.rateLimited": "Rate limit exceeded — retries automatically later",
  "settings.webSources.issue.paymentRequired":
    "Payment required — the quota or balance is used up; retries later",
  "settings.webSources.setUp": "Set up…",
  "settings.webSources.setUpAria": "Set up {source}",
  "settings.webSources.configure": "Configure {source}",
  "settings.webSources.lampIssueTitle": '{issue} — click to switch to "{next}"',
  "settings.webSources.lampTitle": '{source}: {current} — click to switch to "{next}"',
  "settings.webSources.meta.required": "{fields} required",
  "settings.webSources.meta.configured": "configured",
  "settings.webSources.manage": "Manage…",
  "settings.webSources.noneEnabled": "None enabled",
  "settings.webSources.configureAction": "Configure…",
  "settings.webSources.activationShort.off": "Off",
  "settings.webSources.activationShort.auto": "Auto",
  "settings.webSources.activationShort.always": "Always",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.resetIssue": "Reset issue",
  "settings.webSources.managerTitle": "External sources",

  "settings.webSourceModal.title": "Configure {source}",
  "settings.webSourceModal.info": "{note}. ",
  "settings.webSourceModal.providerDocs": "Provider documentation",
  "settings.webSourceModal.field.optional": "Optional.",
  "settings.webSourceModal.field.required": "Required to enable this source.",
  "settings.webSourceModal.imageSearch.name": "Use for image search",
  "settings.webSourceModal.imageSearch.desc":
    "Off by default. When on, search_images may query this engine's image endpoint, which spends the same quota as text search.",
  "settings.webSourceModal.disabledNotice": "{source} disabled: required credentials are missing.",
};

export type EnSettingsMessages = Record<keyof typeof settings, string>;
