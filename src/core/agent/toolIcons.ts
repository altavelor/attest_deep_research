import {
  ASK_CLARIFICATION_TOOL,
  CHECK_URLS_TOOL,
  CREATE_NOTE_TOOL,
  DELETE_NOTE_TOOL,
  DOWNLOAD_DOCUMENT_TOOL,
  FETCH_IMAGES_TOOL,
  SAVE_VAULT_IMAGE_TOOL,
  FIND_CLAIMS_TOOL,
  FIND_IN_INDEX_TOOL,
  FIND_IN_PAGES_TOOL,
  GET_ACTIVE_NOTE_TOOL,
  GET_INDEX_SOURCE_OUTLINE_TOOL,
  GET_SOURCE_METADATA_TOOL,
  GET_SOURCE_SUMMARY_TOOL,
  IMAGE_SEARCH_TOOL,
  INDEX_ADD_TOOL,
  INDEX_SEARCH_TOOL,
  LIST_INDEX_CHUNKS_TOOL,
  LIST_INDEX_SOURCES_TOOL,
  LIST_INDEX_URLS_TOOL,
  LIST_NOTES_TOOL,
  LIST_SHARED_REFERENCES_TOOL,
  MAP_SOURCES_RESULT_TOOL,
  MAP_SOURCES_TOOL,
  PRESENT_CHART_TOOL,
  PRESENT_IMAGE_GALLERY_TOOL,
  PROBE_DOCUMENT_URL_TOOL,
  READ_INDEX_CHUNK_TOOL,
  READ_INDEX_SECTION_TOOL,
  READ_NOTE_TOOL,
  READ_PAGE_RANGE_TOOL,
  RUN_JS_TOOL,
  SEARCH_INDEX_BY_METADATA_TOOL,
  SEARCH_NOTES_TOOL,
  SUB_AGENT_RESULT_TOOL,
  SUB_AGENT_TOOL,
  SUB_AGENT_WAIT_TOOL,
  SUMMARIZE_INDEX_SOURCE_TOOL,
  UPDATE_NOTE_TOOL,
  WEB_FETCH_SECTION_TOOL,
  WEB_FETCH_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
  WEB_PAGE_LINKS_TOOL,
  WEB_PAGE_METADATA_TOOL,
  WEB_SEARCH_TOOL,
} from "./toolNames";

export type ToolIconKey =
  | "search"
  | "database"
  | "document"
  | "outline"
  | "summary"
  | "info"
  | "link"
  | "fetch-page"
  | "check-box"
  | "download-file"
  | "note"
  | "plus"
  | "edit"
  | "trash"
  | "calculator"
  | "images"
  | "chart"
  | "question"
  | "robot"
  | "check"
  | "clock"
  | "layers";

export const TOOL_ICON_KEYS: Readonly<Record<string, ToolIconKey>> = {
  [INDEX_SEARCH_TOOL]: "search",
  [FIND_IN_INDEX_TOOL]: "search",
  [SEARCH_INDEX_BY_METADATA_TOOL]: "search",
  [FIND_CLAIMS_TOOL]: "search",
  [WEB_SEARCH_TOOL]: "search",
  [FIND_IN_PAGES_TOOL]: "search",
  [IMAGE_SEARCH_TOOL]: "search",
  [SEARCH_NOTES_TOOL]: "search",
  [LIST_INDEX_SOURCES_TOOL]: "database",
  [LIST_INDEX_CHUNKS_TOOL]: "database",
  [INDEX_ADD_TOOL]: "database",
  [READ_INDEX_CHUNK_TOOL]: "document",
  [READ_INDEX_SECTION_TOOL]: "document",
  [READ_PAGE_RANGE_TOOL]: "document",
  [GET_INDEX_SOURCE_OUTLINE_TOOL]: "outline",
  [LIST_NOTES_TOOL]: "outline",
  [SUMMARIZE_INDEX_SOURCE_TOOL]: "summary",
  [GET_SOURCE_SUMMARY_TOOL]: "summary",
  [GET_SOURCE_METADATA_TOOL]: "info",
  [WEB_PAGE_METADATA_TOOL]: "info",
  [LIST_SHARED_REFERENCES_TOOL]: "link",
  [LIST_INDEX_URLS_TOOL]: "link",
  [WEB_PAGE_LINKS_TOOL]: "link",
  [WEB_FETCH_TOOL]: "fetch-page",
  [WEB_LOAD_TOOL]: "fetch-page",
  [WEB_FETCH_URL_TOOL]: "fetch-page",
  [WEB_FETCH_SECTION_TOOL]: "fetch-page",
  [CHECK_URLS_TOOL]: "check-box",
  [PROBE_DOCUMENT_URL_TOOL]: "check-box",
  [DOWNLOAD_DOCUMENT_TOOL]: "download-file",
  [READ_NOTE_TOOL]: "note",
  [GET_ACTIVE_NOTE_TOOL]: "note",
  [CREATE_NOTE_TOOL]: "plus",
  [UPDATE_NOTE_TOOL]: "edit",
  [DELETE_NOTE_TOOL]: "trash",
  [RUN_JS_TOOL]: "calculator",
  [PRESENT_IMAGE_GALLERY_TOOL]: "images",
  [FETCH_IMAGES_TOOL]: "images",
  [SAVE_VAULT_IMAGE_TOOL]: "images",
  [PRESENT_CHART_TOOL]: "chart",
  [ASK_CLARIFICATION_TOOL]: "question",
  [SUB_AGENT_TOOL]: "robot",
  [SUB_AGENT_RESULT_TOOL]: "check",
  [SUB_AGENT_WAIT_TOOL]: "clock",
  [MAP_SOURCES_TOOL]: "layers",
  [MAP_SOURCES_RESULT_TOOL]: "layers",
};

export function toolIconKey(name: string): ToolIconKey | undefined {
  return Object.hasOwn(TOOL_ICON_KEYS, name) ? TOOL_ICON_KEYS[name] : undefined;
}
