export const settings = {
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

  "settings.advanced.systemPromptAdditions.name": "System prompt additions",
  "settings.advanced.systemPromptAdditions.desc":
    "Extra instructions sent with the standard system prompt in Instant and Thinking chats. Leave blank to use the standard prompt alone.",
  "settings.advanced.systemPromptAdditions.saveError":
    "Could not save the system prompt additions.",

  "settings.advanced.debugMode.name": "Debug mode",
  "settings.advanced.debugMode.desc":
    "Log plugin request and response details. API keys are redacted.",
  "settings.advanced.deleteChats.name": "Delete all chats",
  "settings.advanced.deleteChats.desc":
    "Permanently removes every saved chat and its saved web pages. Running chats are kept. This cannot be undone.",
  "settings.advanced.deleteChats.action": "Delete",
  "settings.advanced.deleteChats.confirmTitle": "Delete all chats?",
  "settings.advanced.deleteChats.confirmText":
    "Every saved chat will be deleted permanently. Chats that are running are kept.",
  "settings.advanced.deleteChats.confirm": "Delete",
  "settings.advanced.deleteChats.done": "Deleted chats: {count}.",
  "settings.advanced.deleteChats.incomplete":
    "Deleted chats: {deleted}. Not deleted: {rest} (running or could not be removed).",
  "settings.advanced.deleteChats.pagesKept":
    "Saved web pages of {count} deleted chats could not be removed. Run Delete again to retry.",

  "settings.dataSources.heading": "Data sources",
  "settings.dataSources.desc": "What the chat can read besides the model's own knowledge.",
  "settings.general.heading": "General",
  "settings.retrieval.heading": "Retrieval",
  "settings.retrieval.desc": "Where Attest looks before it answers.",
  "settings.retrieval.graph.heading": "Obsidian graph",
  "settings.retrieval.group.searchCalc.heading": "Search and calculations",
  "settings.retrieval.useLinkedNotes.name": "Use linked notes",
  "settings.retrieval.useLinkedNotes.desc":
    "Follow links from @mentions, the active file and attachments.",
  "settings.retrieval.includeBacklinks.name": "Include backlinks",
  "settings.retrieval.includeBacklinks.desc": "Add notes that link to those notes, one hop.",
  "settings.retrieval.expandFilteredContextThroughLinks.name":
    "Expand filtered files through links",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "Also search linked neighbours of files attached in Filter mode.",
  "settings.retrieval.graphDepth.name": "Graph depth",
  "settings.retrieval.graphDepth.desc": "Depth 1: direct links, embeds and backlinks.",
  "settings.retrieval.expandSearchQuery.name": "Expand search query",
  "settings.retrieval.expandSearchQuery.desc":
    "Search in other languages too; one extra model call per search.",
  "settings.retrieval.scriptCalculations.name": "Sandboxed calculations",
  "settings.retrieval.scriptCalculations.desc":
    "Let the agent run JavaScript in an isolated sandbox (no network, no vault).",
  "settings.retrieval.web.heading": "Web",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "Use web for freshness questions",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "Give web evidence more budget for current or latest questions.",
  "settings.retrieval.webIndex.enabled.name": "Use the external sources index",
  "settings.retrieval.webIndex.enabled.desc":
    "Keep the web pages a chat reads in a per-chat index and search them by meaning. Turn off to read pages directly, in every mode and at every depth.",
  "settings.retrieval.webIndex.model.name": "External sources index model",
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
    "A fast model that reads loaded pages and returns quotes. The page text, your question and your previous message go to its server.",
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
    "Past this size, a chat's uncited pages are removed.",
  "settings.retrieval.webIndex.totalLimit.name": "Size limit for all chats",
  "settings.retrieval.webIndex.totalLimit.desc":
    "Past this size, uncited pages of the least recently used chats go first.",
  "settings.retrieval.webIndex.totalLimit.used": "Used now: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} MB",
  "settings.retrieval.webIndex.unit.mb": "MB",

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
  "settings.webSources.summaryMore": "+{count}",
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
