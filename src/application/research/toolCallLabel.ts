import { parseWebQuery, webQueryText } from "@core/web";
import {
  humanizeToolName,
  isWebFetchTool,
  WEB_FETCH_SECTION_TOOL,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
  webFetchAttribution,
} from "@core/agent";

const MAX_LABEL_CHARS = 60;

function truncate(value: string): string {
  return value.length > MAX_LABEL_CHARS ? `${value.slice(0, MAX_LABEL_CHARS)}…` : value;
}

function basename(path: unknown): string {
  if (typeof path !== "string" || !path) return "";
  const last = path.split("/").pop() ?? path;
  return last.endsWith(".md") ? last.slice(0, -3) : last;
}

function queryLabel(entry: unknown): string {
  if (typeof entry === "string") return entry;
  const query = parseWebQuery(entry);
  return query ? webQueryText(query) : "";
}

export function toolCallChainLabel(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case "search_index":
    case "search_notes":
    case "search_web": {
      if (typeof args.query === "string" && args.query) return truncate(args.query);
      const queries = Array.isArray(args.queries)
        ? args.queries.map(queryLabel).filter((entry) => entry.length > 0)
        : [];
      return queries.length > 0 ? truncate(queries.join(" · ")) : humanizeToolName(name);
    }
    case "fetch_web_page": {
      const count = Array.isArray(args.resultIds) ? args.resultIds.length : 0;
      return count > 1 ? `Fetching ${count} pages` : "Fetching page";
    }
    case WEB_LOAD_TOOL: {
      const count = [args.resultIds, args.urls].reduce<number>(
        (total, value) => total + (Array.isArray(value) ? value.length : 0),
        0,
      );
      return count > 1 ? `Loading ${count} pages` : "Loading page";
    }
    case "list_index_urls":
      return typeof args.sourcePath === "string" && args.sourcePath
        ? `URLs: ${truncate(args.sourcePath)}`
        : "Index URLs";
    case "check_urls":
      return Array.isArray(args.urls) ? `Checking ${args.urls.length} URLs` : "Checking URLs";
    case "run_subagent":
      return typeof args.task === "string" && args.task
        ? `Sub-agent: ${truncate(args.task)}`
        : "Sub-agent";
    case "map_sources":
      return typeof args.question === "string" && args.question
        ? `Fan-out: ${truncate(args.question)}`
        : "Fan-out over sources";
    case "get_map_sources_result":
      return "Fan-out result";
    case "run_js":
      return typeof args.purpose === "string" && args.purpose.trim()
        ? truncate(args.purpose.trim())
        : "Calculation";
    case "read_note":
      return basename(args.path) || humanizeToolName(name);
    case "get_active_note":
      return "Active note";
    case "list_notes":
      return typeof args.prefix === "string" && args.prefix ? truncate(args.prefix) : "All notes";
    case "create_note":
      return basename(args.path) || humanizeToolName(name);
    case "update_note":
      return basename(args.path) || humanizeToolName(name);
    case "delete_note":
      return basename(args.path) || humanizeToolName(name);
    default:
      return humanizeToolName(name);
  }
}

export function resolveLabelFromResult(name: string, resultJson: string): string | undefined {
  if (name !== WEB_FETCH_TOOL && name !== WEB_LOAD_TOOL) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as unknown;
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = (parsed as Record<string, unknown>).value as Record<string, unknown> | undefined;
    const pages = value?.pages;
    if (!Array.isArray(pages)) return undefined;
    const hosts = new Set<string>();
    for (const page of pages) {
      const entry = page as Record<string, unknown>;
      if (entry.ok !== true) continue;
      const url = (entry.finalUrl ?? entry.url) as string | undefined;
      if (url) hosts.add(new URL(url).hostname);
    }
    if (hosts.size === 0) return undefined;
    return hosts.size === 1 ? [...hosts][0] : `${hosts.size} hosts`;
  } catch {
    return undefined;
  }
}

export function resolveResultSummary(name: string, resultJson: string): string | undefined {
  try {
    const parsed = JSON.parse(resultJson) as unknown;
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const root = parsed as Record<string, unknown>;

    if (
      name === "search_index" ||
      name === "search_web" ||
      name === "search_notes" ||
      name === "list_index_urls"
    ) {
      const value = root.value as Record<string, unknown> | undefined;
      const results = name === "list_index_urls" ? value?.items : value?.results;
      if (Array.isArray(results)) {
        const noun = name === "list_index_urls" ? "URLs" : "results";
        return results.length === 0 ? `no ${noun}` : `${results.length} ${noun}`;
      }
      return undefined;
    }

    if (name === "check_urls") {
      const value = root.value as Record<string, unknown> | undefined;
      const results = value?.results;
      if (!Array.isArray(results)) return undefined;
      const ok = results.filter((item) => (item as Record<string, unknown>).ok === true).length;
      return `${ok}/${results.length} reachable`;
    }

    if (isWebFetchTool(name)) return summarizeFetch(name, root);

    if (name === "read_note" || name === "get_active_note") {
      const value = root.value as Record<string, unknown> | undefined;
      const chunks = value?.chunks;
      if (Array.isArray(chunks)) {
        let totalChars = 0;
        for (let index = 0; index < chunks.length; index += 1) {
          const chunk: unknown = chunks[index];
          if (isRecord(chunk) && typeof chunk.text === "string") {
            totalChars += chunk.text.length;
          }
        }
        if (totalChars > 0) return `~${(totalChars / 1024).toFixed(1)} kb`;
      }
      return undefined;
    }

    if (name === "create_note" || name === "update_note" || name === "delete_note") {
      return root.ok === true ? "done" : undefined;
    }

    if (name === "run_subagent") {
      const value = root.value as Record<string, unknown> | undefined;
      const sources = typeof value?.sourceCount === "number" ? value.sourceCount : undefined;
      return sources === undefined ? undefined : `${sources} sources`;
    }

    if (name === "map_sources" || name === "get_map_sources_result") {
      const value = root.value as Record<string, unknown> | undefined;
      const result = value?.result as Record<string, unknown> | undefined;
      const rows = result?.rows ?? value?.rows;
      if (Array.isArray(rows)) {
        const failed = rows.filter((row) => (row as Record<string, unknown>).ok === false).length;
        return failed > 0 ? `${rows.length} docs (${failed} failed)` : `${rows.length} docs`;
      }
      return undefined;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

function summarizeFetch(name: string, root: Record<string, unknown>): string | undefined {
  if (root.ok === false) return undefined;
  const value = isRecord(root.value) ? root.value : root;
  if (name === WEB_FETCH_SECTION_TOOL) {
    if (!Array.isArray(value.sections)) return undefined;
    const count = value.sections.length;
    return appendAttribution(`${count} ${count === 1 ? "section" : "sections"}`, [value]);
  }
  const pages =
    name === WEB_FETCH_TOOL || name === WEB_LOAD_TOOL ? value.pages : [{ ...value, ok: true }];
  if (!Array.isArray(pages)) return undefined;
  const fetched = pages.filter(
    (page: unknown): page is Record<string, unknown> => isRecord(page) && page.ok === true,
  );
  const counted =
    name === WEB_LOAD_TOOL ? fetched.map(({ totalChars }) => ({ totalChars })) : fetched;
  const totalChars = counted.reduce((total, page) => total + pageChars(page), 0);
  const failed = pages.length - fetched.length;
  const size = `~${(totalChars / 1024).toFixed(1)} kb`;
  const sized = failed > 0 ? `${size} (${failed} failed)` : size;
  return appendAttribution(appendTaskRead(sized, fetched), fetched);
}

const TASK_READ_OUTCOMES = ["extracts", "fallback", "whole"] as const;

function appendTaskRead(summary: string, pages: readonly Record<string, unknown>[]): string {
  const seen = TASK_READ_OUTCOMES.filter((outcome) =>
    pages.some((page) => page.taskRead === outcome),
  );
  return seen.length > 0 ? `${summary} · task: ${seen.join(", ")}` : summary;
}

function pageChars(page: Record<string, unknown>): number {
  const { totalChars, content, head, extracts } = page;
  if (Array.isArray(extracts)) {
    return extracts.reduce(
      (total: number, extract: unknown) =>
        total + (isRecord(extract) && typeof extract.text === "string" ? extract.text.length : 0),
      typeof head === "string" ? head.length : 0,
    );
  }
  if (typeof totalChars === "number" && Number.isSafeInteger(totalChars) && totalChars >= 0)
    return totalChars;
  return typeof content === "string" ? content.length : 0;
}

function appendAttribution(summary: string, pages: readonly unknown[]): string {
  const attribution = webFetchAttribution(pages);
  if (!attribution) return summary;
  return `${summary} · ${attribution.origin} (${attribution.directFetchErrors.join(", ")})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
