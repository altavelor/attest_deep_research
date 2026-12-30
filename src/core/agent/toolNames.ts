export const INDEX_SEARCH_TOOL = "search_index";
export const LIST_INDEX_SOURCES_TOOL = "list_index_sources";
export const LIST_INDEX_CHUNKS_TOOL = "list_index_chunks";
export const READ_INDEX_CHUNK_TOOL = "read_index_chunk";
export const READ_INDEX_SECTION_TOOL = "read_index_section";
export const FIND_IN_INDEX_TOOL = "find_in_index";
export const SUMMARIZE_INDEX_SOURCE_TOOL = "summarize_index_source";
export const GET_INDEX_SOURCE_OUTLINE_TOOL = "get_index_source_outline";
export const SEARCH_INDEX_BY_METADATA_TOOL = "search_index_by_metadata";
export const GET_SOURCE_METADATA_TOOL = "get_source_metadata";
export const GET_SOURCE_SUMMARY_TOOL = "get_source_summary";
export const LIST_SHARED_REFERENCES_TOOL = "list_shared_references";
export const FIND_CLAIMS_TOOL = "find_claims";

export const LIST_INDEX_URLS_TOOL = "list_index_urls";
export const CHECK_URLS_TOOL = "check_urls";

export const WEB_SEARCH_TOOL = "search_web";
export const WEB_FETCH_TOOL = "fetch_web_page";
export const WEB_FETCH_URL_TOOL = "fetch_url";
export const WEB_FETCH_SECTION_TOOL = "fetch_web_section";
export const WEB_PAGE_METADATA_TOOL = "get_page_metadata";
export const WEB_PAGE_LINKS_TOOL = "list_page_links";
export const WEB_LOAD_TOOL = "load_web_pages";
export const INDEX_ADD_TOOL = "add_to_index";
export const FIND_IN_PAGES_TOOL = "find_in_pages";
export const READ_PAGE_RANGE_TOOL = "read_page_range";

export interface PageReadingTools {
  open: string;
  find: string;
  read: string;
}

export const DIRECT_PAGE_READING: PageReadingTools = {
  open: WEB_FETCH_TOOL,
  find: FIND_IN_PAGES_TOOL,
  read: READ_PAGE_RANGE_TOOL,
};

export const INDEXED_PAGE_READING: PageReadingTools = {
  open: WEB_LOAD_TOOL,
  find: INDEX_SEARCH_TOOL,
  read: READ_INDEX_CHUNK_TOOL,
};

export const IMAGE_SEARCH_TOOL = "search_images";
export const PRESENT_IMAGE_GALLERY_TOOL = "present_image_gallery";
export const FETCH_IMAGES_TOOL = "fetch_images";
export const SAVE_VAULT_IMAGE_TOOL = "save_vault_image";
export const PRESENT_CHART_TOOL = "present_chart";

export const ASK_CLARIFICATION_TOOL = "ask_clarification";
export const RUN_JS_TOOL = "run_js";

export const SUB_AGENT_TOOL = "run_subagent";
export const SUB_AGENT_RESULT_TOOL = "get_subagent_result";
export const SUB_AGENT_WAIT_TOOL = "wait_subagents";

export const MAP_SOURCES_TOOL = "map_sources";
export const MAP_SOURCES_RESULT_TOOL = "get_map_sources_result";

export const PROBE_DOCUMENT_URL_TOOL = "probe_document_url";
export const DOWNLOAD_DOCUMENT_TOOL = "download_document";

export const READ_NOTE_TOOL = "read_note";
export const SEARCH_NOTES_TOOL = "search_notes";
export const LIST_NOTES_TOOL = "list_notes";
export const GET_ACTIVE_NOTE_TOOL = "get_active_note";

export const CREATE_NOTE_TOOL = "create_note";
export const UPDATE_NOTE_TOOL = "update_note";
export const DELETE_NOTE_TOOL = "delete_note";

export const WEB_EVIDENCE_TOOLS = [WEB_SEARCH_TOOL, WEB_FETCH_TOOL] as const;

export const NOTE_EDIT_TOOLS = [
  SEARCH_NOTES_TOOL,
  READ_NOTE_TOOL,
  LIST_NOTES_TOOL,
  GET_ACTIVE_NOTE_TOOL,
] as const;

export const NOTE_MUTATION_TOOLS = [CREATE_NOTE_TOOL, UPDATE_NOTE_TOOL, DELETE_NOTE_TOOL] as const;

export const PROMPT_TOOL_NAMES = [
  INDEX_SEARCH_TOOL,
  READ_INDEX_CHUNK_TOOL,
  READ_INDEX_SECTION_TOOL,
  GET_SOURCE_SUMMARY_TOOL,
  WEB_SEARCH_TOOL,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
  FIND_IN_PAGES_TOOL,
  READ_PAGE_RANGE_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_PAGE_LINKS_TOOL,
  SUB_AGENT_TOOL,
  SUB_AGENT_RESULT_TOOL,
  SUB_AGENT_WAIT_TOOL,
  MAP_SOURCES_TOOL,
  MAP_SOURCES_RESULT_TOOL,
  FIND_CLAIMS_TOOL,
  LIST_INDEX_URLS_TOOL,
  CHECK_URLS_TOOL,
  PROBE_DOCUMENT_URL_TOOL,
  DOWNLOAD_DOCUMENT_TOOL,
  IMAGE_SEARCH_TOOL,
  PRESENT_IMAGE_GALLERY_TOOL,
  FETCH_IMAGES_TOOL,
  SAVE_VAULT_IMAGE_TOOL,
  PRESENT_CHART_TOOL,
  RUN_JS_TOOL,
  ...NOTE_EDIT_TOOLS,
  ...NOTE_MUTATION_TOOLS,
] as const;

export const SUB_AGENT_TOOLS = [
  SUB_AGENT_TOOL,
  SUB_AGENT_RESULT_TOOL,
  SUB_AGENT_WAIT_TOOL,
] as const;

export const CATALOGUE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...PROMPT_TOOL_NAMES,
  LIST_INDEX_SOURCES_TOOL,
  LIST_INDEX_CHUNKS_TOOL,
  INDEX_ADD_TOOL,
  FIND_IN_INDEX_TOOL,
  SUMMARIZE_INDEX_SOURCE_TOOL,
  GET_INDEX_SOURCE_OUTLINE_TOOL,
  SEARCH_INDEX_BY_METADATA_TOOL,
  GET_SOURCE_METADATA_TOOL,
  LIST_SHARED_REFERENCES_TOOL,
  WEB_FETCH_SECTION_TOOL,
  WEB_PAGE_METADATA_TOOL,
  ASK_CLARIFICATION_TOOL,
]);
