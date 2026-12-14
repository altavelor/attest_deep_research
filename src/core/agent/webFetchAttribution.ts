import {
  WEB_FETCH_SECTION_TOOL,
  WEB_FETCH_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
} from "./toolNames";

const SAFE_CODE = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const MARKER = /^search-provider \([a-z0-9][a-z0-9-]{0,63}(?:, [a-z0-9][a-z0-9-]{0,63})?\)$/u;

export function isWebFetchTool(name: unknown): boolean {
  return (
    name === WEB_FETCH_TOOL ||
    name === WEB_FETCH_URL_TOOL ||
    name === WEB_FETCH_SECTION_TOOL ||
    name === WEB_LOAD_TOOL
  );
}

export function safeWebFetchError(code: unknown): string {
  return typeof code === "string" && SAFE_CODE.test(code) ? code : "unknown";
}

export function webFetchAttribution(results: readonly unknown[]) {
  const directFetchErrors = new Set<string>();
  for (const result of results) {
    if (typeof result !== "object" || result === null || !("origin" in result)) continue;
    if (result.origin !== "search-provider") continue;
    directFetchErrors.add(
      safeWebFetchError("directFetchError" in result ? result.directFetchError : undefined),
    );
    if (directFetchErrors.size === 2) break;
  }
  return directFetchErrors.size > 0
    ? { origin: "search-provider" as const, directFetchErrors: [...directFetchErrors] }
    : undefined;
}

export function webFetchAttributionMarker(summary: unknown): string | undefined {
  if (typeof summary !== "string") return undefined;
  const marker = summary.split(" · ").at(-1);
  return marker && MARKER.test(marker) ? marker : undefined;
}
