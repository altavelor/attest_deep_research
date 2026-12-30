import type { ResearchRetriever, UrlStatusChecker } from "@application/contracts/research";
import type {
  ChatWebPages,
  McpTurnToolset,
  SearchProvider,
  WebPageReader,
} from "@application/ports";
import type { NoteToolService, ResearchToolsetOptions } from "@application/research/toolPorts";
import type { PageToolSet } from "@core/agent";
import { mcpRoleIsSource } from "@core/mcp";
import type {
  ResearchModeWebParameters,
  SubAgentSourcePolicy,
  SubAgentTaskOrigin,
} from "@core/research";
import { pathScopedRetriever } from "./pathScopedRetriever";

export interface SubAgentToolSources {
  noteTools?: NoteToolService;
  retriever?: ResearchRetriever;
  searchProvider?: SearchProvider;
  webPageReader?: WebPageReader;
  webPages?: ChatWebPages;
  pageToolSet?: PageToolSet;
  urlStatusChecker?: UrlStatusChecker;
  mcp?: McpTurnToolset;
}

/**
 * Builds the read-only toolset options of one child run from its effective source
 * policy: no note mutation, no live active-note access, web only in a web search mode
 * and the index only when the policy grants an index scope. A path scope binds the
 * retriever itself to those paths, and a map_sources worker gets no note access and no MCP tools.
 * MCP results become evidence only when the session does not restrict hosts, since the import
 * refuses MCP evidence then; that same session gets the chat's pages too when an MCP source can
 * fill them, without a web search mode.
 */
export function subAgentToolContext(
  sources: SubAgentToolSources,
  policy: SubAgentSourcePolicy,
  web: ResearchModeWebParameters,
  origin: SubAgentTaskOrigin = "direct",
  hostsRestricted = false,
): ResearchToolsetOptions {
  const usesWeb = policy.searchMode === "webOnly" || policy.searchMode === "indexAndWeb";
  const usesIndex = policy.indexScope !== "none";
  const notes = origin === "direct" ? sources.noteTools : undefined;
  const mcp = origin === "direct" ? sources.mcp : undefined;
  const keepsMcpPages =
    !hostsRestricted && mcp?.sources().some((source) => mcpRoleIsSource(source.role)) === true;
  const retriever =
    sources.retriever && policy.indexScope === "paths"
      ? pathScopedRetriever(sources.retriever, policy.contextPaths, origin === "map_sources")
      : sources.retriever;
  return {
    availability: {
      searchMode: policy.searchMode,
      noteAccess: notes !== undefined,
      activeFileAccess: false,
      noteMutationAccess: false,
      retrieverAvailable: usesIndex && sources.retriever !== undefined,
      webProviderAvailable: usesWeb && sources.searchProvider !== undefined,
    },
    ...(notes ? { noteTools: notes } : {}),
    ...(usesIndex && retriever ? { retriever } : {}),
    ...(usesWeb && sources.searchProvider ? { searchProvider: sources.searchProvider } : {}),
    ...(usesWeb && sources.webPageReader ? { webPageReader: sources.webPageReader } : {}),
    ...((usesWeb || keepsMcpPages) && sources.webPages ? { webPages: sources.webPages } : {}),
    ...(sources.pageToolSet ? { pageToolSet: sources.pageToolSet } : {}),
    ...(sources.urlStatusChecker ? { urlStatusChecker: sources.urlStatusChecker } : {}),
    ...(mcp ? { mcp, ...(hostsRestricted ? {} : { mcpEvidence: true }) } : {}),
    ...(policy.indexScope === "paths" ? { indexSourcePaths: policy.contextPaths } : {}),
    web,
  };
}
