# Changelog

Each release lists the main features and changes you will notice, grouped by topic. The project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2026-12-31

Connect MCP servers, work with images and attached files, and explore alternate answers with chat forks.

### MCP servers

- Connect Model Context Protocol servers over Streamable HTTP or run a local server command on
  desktop. Check the connection, choose which tools, skills and resources to expose, and control
  when calls need confirmation.
- Enable servers for new chats or select them per chat. Servers configured for web search or
  database lookups can supply cited sources.

### Images and attachments

- Add supported documents and images from disk or paste files into the composer. Image input
  requires a vision-capable model with **Images** enabled in its profile.
- Thinking can inspect images from notes, documents and web pages, show figures in answers, and
  inspect rendered PDF pages when their text cannot be read. Rebuild an existing vault index to
  add image descriptions and positions to its documents.
- With **Vault edit tools** enabled, Thinking can save images or draw SVG illustrations and embed
  them in vault notes.

### Chat and settings

- Use **Fork chat** to continue in a separate chat with a link back to the original. Use
  **Roll back last turn** on an eligible turn to remove its answer and bring the question and
  attachments back to the composer. Saved vault notes are kept.
- Add custom instructions to system prompts in **Settings → Advanced**.
- See live token counts and tool progress, with search and page outcomes in the timeline.
  Expand the summary of a finished run to review its steps.
- Settings group models, data sources and general options. The health summary points to profiles
  that need attention, and the chat history popover can be resized.

### Fixes

- Deep Research live generation-speed metrics now account for output across agents.

### Web reading fixes

- Web extraction preserves more of the page, including formatted code, tables, publication dates
  and chart data. The model can also list visible links and follow them to related pages.

## [0.7.1] - 2026-12-16

A fix for the chat not opening.

### Fixes

- The ribbon icon and the **Open Attest chat** command show the chat again. Before, nothing seemed
  to happen when the sidebar was collapsed or another tab was open in front of the chat.

## [0.7.0] - 2026-12-15

Deep Research becomes a reviewable, bounded and better-cited workflow, and web pages stay available across a chat.

### Deep Research plans you can shape

- The plan appears as a card grouped by stage, with a dependency map above it. Open the editor to
  reorder branches within a stage, add or remove them, and set what each branch waits for.
- Ask for a revised plan in your own words and regenerate it as many times as you need. In **Auto**
  plan mode Attest adds the steps it proposes during a review pause by itself, except steps that
  would send your notes to the web; **Propose** is the default.
- A branch receives its objectives and expected output, and a branch whose optional predecessor did
  not finish still runs and is told what is missing.
- Branches return key claims with checked quotes, so the report can cite what a source actually
  says.
- The work log and final answer of a sub-agent session open by default when they have content.

### Better reports

- The report is drafted first, then reviewed against its sources, and only then published. Sections
  that fail the review are rewritten before you see them.
- Charts stand where the writer placed them instead of after the whole report.
- Hypothesis testing and observations are gone: gathering now leads straight to the report. A
  research saved by an earlier version keeps its hypotheses and continues to a report.
- A stopped research can be written up from what it collected with **Write report from collected**.
- Reports state which citations were never opened, treat a page opened under another address form
  (`www`, mobile, trailing slash) as read, and no longer pass a cut-off answer off as complete.
- Reports and answers keep their text, tables and punctuation intact when citations are removed, and
  copying an answer leaves out chart markers and empty table columns.

### Work levels instead of time limits

- Thinking has a **Work level**, and Deep Research has a depth of **Economy**, **Balanced** or
  **Thorough**. A level sets how many model rounds and searches a run may use.
- Time never ends a run. A run that reaches its limit writes its answer in a reserved last round,
  and the model is told when that round is near.
- Sub-agents of one turn share a pool of rounds, and required branches always get their first
  attempt.

### Web pages that last the whole chat

- Pages a chat has read are kept in a per-chat index and searched by meaning and by words, so later
  turns reuse them instead of downloading them again. Search results are indexed in the background.
- Agents search long pages and read ranges of them instead of receiving whole pages. Pages up to
  24,000 characters reach the model whole, and a longer page yields at least five passages.
- Modes read pages at their own depth, with the same tools used for the vault index.
- **Settings → Retrieval** can turn the web index off, give it its own embedding model, and set a
  size limit per chat and for all chats together. Uncited pages of the least recently used chats are
  removed first.
- Web search lists hits without a fixed count, suspends a source that answers HTTP 402 for a while,
  and decodes pages in their declared charset.

### Answers

- Answers are written as short text with charts and figure blocks where they explain more than
  prose.
- Tool-call markup that a model writes as text is cut out of answers and never shown as an answer.
- Thinking can run calculations in an isolated JavaScript sandbox, and shows the code and result of
  each calculation in the chain so a derived figure can be checked. Turn it off with **Sandboxed
  calculations** in **Settings → Retrieval**.

### Diagnostics

- One diagnostic report covers a whole chat: every run in turn, the settings each run started
  with, settings changes and history compactions.
- The report opens in the window as it appears in the downloaded file. An attention card lists
  errors and warnings, and the header shows total tokens, searches and provider request counts.
- Deep Research runs show tool counts, claims and quoted claims per sub-agent.

### Setup

- Attest no longer opens the setup wizard on its own. While no chat model is configured, the chat
  window shows a single button that opens it, and everything else stays disabled.

### Removed

- The built-in SearXNG web source. Saved SearXNG profiles are dropped when settings load.

## [0.6.0] - 2026-11-26

Deep Research arrives in the chat composer.

### Deep Research

- Choose **Deep Research** in the composer. Attest clarifies the question, plans research branches
  you can edit, runs them as chat sub-agent sessions that show their progress and can be stopped one
  by one, and ends in a cited report.
- The report lists supported claims, conflicts, unsupported claims and uncovered objectives, and is
  written in the language of your question.
- Pause or stop a running research; a stopped turn keeps its progress.
- Export a finished report as a Markdown note into a folder set in the settings. Embeds, HTML,
  non-web links and reference definitions are neutralised in the exported note.
- The option is always shown, and disabled with a reason when the model has no verified tool
  calling.

### Reliability

- Research agents read the pages they cite and report them as evidence.
- Citations resolve through the conversation's source registry, and unresolved ones are removed.
- Stuck or interrupted researches end or resume cleanly, and a stale plan is replanned without
  losing its budget.

## [0.5.0] - 2026-11-22

A lighter plugin with one provider format.

- Every provider now speaks the OpenAI-compatible format through a built-in client. Saved Ollama
  profiles move to `http://localhost:11434/v1`, and saved Anthropic profiles move to Anthropic's
  OpenAI-compatible endpoint with the same key. Anthropic models are also available through
  OpenRouter.
- The plugin bundle is about 64% smaller: PDF parsing uses Obsidian's built-in PDF.js, and the
  provider SDKs are gone.
- Ollama servers on a LAN or remote host work on Obsidian Mobile; only loopback endpoints stay
  blocked there.
- The diagnostic report shows cached input tokens and their share.
- Code blocks in chat use Obsidian's reading-view styling with the copy button in the corner.
- Desktop requests to a local Ollama server no longer fail with a mobile-only error, streams stop
  promptly on cancel, and provider errors are redacted before they are cut, so an API key cannot
  leak.

Upgrade notes: migrated Ollama profiles keep tool calling off until you run the connection test
again, and Anthropic's OpenAI-compatible endpoint returns no thinking and has no prompt caching;
use OpenRouter for those.

## [0.4.5] - 2026-08-31

- The Community Plugins description highlights cited web search alongside vault research.
- Settings are searchable through Obsidian's settings search.
- Fixes for the remaining automated review findings.

## [0.4.4] - 2026-08-30

Fixes for the Obsidian plugin review.

- Compatible with iOS regular expressions, supported host APIs and custom configuration folders.
- Popout windows render citations, saved chats, external links and diagnostic downloads correctly.
- Web source changes are applied one at a time and rolled back when they fail.
- Release files carry build-provenance attestations.

## [0.4.3] - 2026-08-30

- The plugin is listed as **Attest AI Deep Research**.
- Mobile cloud providers no longer depend on browser CORS headers for chat, model discovery or
  embeddings; their responses are buffered through Obsidian's request API.

## [0.4.2] - 2026-08-30

Easier setup and more reliable research.

- A first-run setup wizard with server presets and readable model names.
- Web pages and vault files in the source registry open when clicked, and the active file can be
  attached to a chat.
- Notes can be cited when read, and Thinking diagnostics summarise sub-agent work.
- Thinking follows clearer prompts, bounded tool results and more careful citation checks.
- Web search recovers results from DuckDuckGo anomaly pages.
- Provider and web-source guides.

## [0.3.0] - 2026-08-29

Background chats and commands.

- Chats run as background sessions that keep their state, survive a restart and continue without
  the chat view being open.
- Commands to open chat, ask about the current note or selected text, find related notes, summarise
  a note and update the index, plus a ribbon button for chat.

## [0.2.0] - 2026-08-27

Mobile support, images and charts, and verifiable sources.

- Attest works on Obsidian Mobile.
- Answers can include image galleries, charts and tables, and keep them in saved notes and reopened
  chats. Image search uses Wikimedia Commons and Openverse.
- A conversation-wide source registry binds each citation to the revision of the source it came
  from, with a sources popup and an export.
- Instant and Thinking replace the eager and agentic modes, and a switch in chat chooses between
  them. Instant is faster, and Thinking streams its final answer and runs independent tool calls in
  parallel.
- A live timeline shows what Thinking is reading and fetching.
- Skills from the vault, saved chat favourites and defaults for new chats.
- The interface is localised, and the plugin is renamed from Ixplorer to Attest.
- Hardened handling of untrusted pages, images and index paths, and secrets are redacted from logs
  and diagnostics.

## [0.1.0] - 2026-08-08

First public release for Obsidian Desktop.

- Research over your vault with embeddings plus keyword search, in Instant and multi-round Thinking
  flows.
- Markdown, TXT, PDF, EPUB, FB2 and DOCX documents, indexed on a schedule you control with pause,
  resume and rebuild.
- Anthropic, OpenAI-compatible and Ollama providers, with separate profiles for servers, chat
  models, embeddings and indexes.
- Optional web research, off by default.
- Citations that open files, pages, headings and canonical URLs.
- Streaming answers, a downloadable diagnostic report with secrets redacted, and saving an answer
  as a new note or appending it to the active one.

[unreleased]: https://github.com/altavelor/attest_deep_research/compare/0.8.0...HEAD
[0.8.0]: https://github.com/altavelor/attest_deep_research/compare/0.7.1...0.8.0
[0.7.1]: https://github.com/altavelor/attest_deep_research/compare/0.7.0...0.7.1
[0.7.0]: https://github.com/altavelor/attest_deep_research/compare/0.6.0...0.7.0
[0.6.0]: https://github.com/altavelor/attest_deep_research/compare/0.5.0...0.6.0
[0.5.0]: https://github.com/altavelor/attest_deep_research/compare/0.4.5...0.5.0
[0.4.5]: https://github.com/altavelor/attest_deep_research/compare/0.4.4...0.4.5
[0.4.4]: https://github.com/altavelor/attest_deep_research/compare/0.4.3...0.4.4
[0.4.3]: https://github.com/altavelor/attest_deep_research/compare/0.4.2...0.4.3
[0.4.2]: https://github.com/altavelor/attest_deep_research/compare/0.3.0...0.4.2
[0.3.0]: https://github.com/altavelor/attest_deep_research/compare/0.2.0...0.3.0
[0.2.0]: https://github.com/altavelor/attest_deep_research/compare/0.1.0...0.2.0
[0.1.0]: https://github.com/altavelor/attest_deep_research/releases/tag/0.1.0
