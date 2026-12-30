import {
  ASK_CLARIFICATION_TOOL,
  CHECK_URLS_TOOL,
  DOWNLOAD_DOCUMENT_TOOL,
  FETCH_IMAGES_TOOL,
  FIND_CLAIMS_TOOL,
  GET_ACTIVE_NOTE_TOOL,
  IMAGE_SEARCH_TOOL,
  INDEX_SEARCH_TOOL,
  LIST_INDEX_URLS_TOOL,
  MAP_SOURCES_TOOL,
  NOTE_MUTATION_TOOLS,
  PRESENT_CHART_TOOL,
  PRESENT_IMAGE_GALLERY_TOOL,
  PROBE_DOCUMENT_URL_TOOL,
  READ_NOTE_TOOL,
  RUN_JS_TOOL,
  SUB_AGENT_TOOL,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
  WEB_SEARCH_TOOL,
} from "@core/agent/toolNames";
import type { PageToolScope, PageToolSet } from "@core/agent/tool";

export type ToolSet = ReadonlySet<string>;

export type PageContent = "web" | "mcp";

export interface PromptCapabilities {
  tools: ToolSet;
  web: boolean;
  webFetch: boolean;
  index: boolean;
  pageIndex: boolean;
  pageSections: boolean;
  indexUrlAudit: boolean;
  noteRead: boolean;
  noteMutation: boolean;
  download: boolean;
  downloadProbe: boolean;
  subAgent: boolean;
  mapSources: boolean;
  findClaims: boolean;
  richMedia: boolean;
  imageSearch: boolean;
  viewImages: boolean;
  clarification: boolean;
  calculations: boolean;

  parallelToolCalls: boolean;

  pageContent?: PageContent;
}

export interface PromptCapabilityInput {
  availableTools: readonly string[];

  parallelToolCalls?: boolean;

  pageScope?: PageToolScope;

  pageToolSet?: PageToolSet;

  pageContent?: PageContent;
}

/** Derives the capability flags the prompt branches on from the registered tool names. */
export function resolvePromptCapabilities(input: PromptCapabilityInput): PromptCapabilities {
  const tools: ToolSet = new Set(input.availableTools);
  const webFetch = tools.has(WEB_FETCH_TOOL) || tools.has(WEB_LOAD_TOOL);
  const imageSearch = tools.has(IMAGE_SEARCH_TOOL);
  const pageIndex = tools.has(INDEX_SEARCH_TOOL) && input.pageScope !== undefined;
  const index = tools.has(INDEX_SEARCH_TOOL) && input.pageScope !== "pages";
  const noteRead = tools.has(READ_NOTE_TOOL) || tools.has(GET_ACTIVE_NOTE_TOOL);
  return {
    tools,
    web: tools.has(WEB_SEARCH_TOOL),
    webFetch,
    index,
    pageIndex,
    pageSections: pageIndex && input.pageToolSet === "full",
    indexUrlAudit: tools.has(LIST_INDEX_URLS_TOOL) || tools.has(CHECK_URLS_TOOL),
    noteRead,
    noteMutation: NOTE_MUTATION_TOOLS.some((name) => tools.has(name)),
    download: tools.has(DOWNLOAD_DOCUMENT_TOOL),
    downloadProbe: tools.has(PROBE_DOCUMENT_URL_TOOL),
    subAgent: tools.has(SUB_AGENT_TOOL),
    mapSources: tools.has(MAP_SOURCES_TOOL),
    findClaims: tools.has(FIND_CLAIMS_TOOL),
    richMedia:
      tools.has(PRESENT_CHART_TOOL) ||
      (tools.has(PRESENT_IMAGE_GALLERY_TOOL) &&
        hasImageHandles({ imageSearch, webFetch, noteRead, index })),
    imageSearch,
    viewImages: tools.has(FETCH_IMAGES_TOOL),
    clarification: tools.has(ASK_CLARIFICATION_TOOL),
    calculations: tools.has(RUN_JS_TOOL),
    parallelToolCalls: input.parallelToolCalls === true,
    ...(input.pageContent ? { pageContent: input.pageContent } : {}),
  };
}

/** Tells whether any registered tool can return an image handle for the answer to place. */
export function hasImageHandles(
  capabilities: Pick<PromptCapabilities, "imageSearch" | "webFetch" | "noteRead" | "index">,
): boolean {
  return (
    capabilities.imageSearch || capabilities.webFetch || capabilities.noteRead || capabilities.index
  );
}

/** Keeps only the names the profile actually registered, preserving the given order. */
export function registered(tools: ToolSet, names: readonly string[]): string[] {
  return names.filter((name) => tools.has(name));
}
