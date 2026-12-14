import { WEB_FETCH_TOOL, WEB_LOAD_TOOL } from "@core/agent";
import { ChainItem } from "@core/conversation";

export function fetchTargetsByResultId(chain: ChainItem[]): Map<string, string> {
  const targets = new Map<string, string>();
  for (const item of chain) {
    if (item.kind !== "tool-call" || item.name !== "search_web" || !item.resultJson) continue;
    try {
      const parsed = JSON.parse(item.resultJson) as { value?: { results?: unknown } };
      if (!Array.isArray(parsed.value?.results)) continue;
      for (const result of parsed.value.results) {
        if (typeof result !== "object" || result === null) continue;
        const entry = result as { resultId?: unknown; url?: unknown };
        if (typeof entry.resultId === "string" && typeof entry.url === "string") {
          targets.set(entry.resultId, siteName(entry.url));
        }
      }
    } catch {
      continue;
    }
  }
  return targets;
}

export function fetchTargetsFor(
  item: Extract<ChainItem, { kind: "tool-call" }>,
  targetsById: Map<string, string>,
): string[] | undefined {
  if (item.name !== WEB_FETCH_TOOL && item.name !== WEB_LOAD_TOOL) return undefined;
  const resultIds: unknown[] = Array.isArray(item.args?.resultIds) ? item.args.resultIds : [];
  const urls: unknown[] = Array.isArray(item.args?.urls) ? item.args.urls : [];
  const targets = [
    ...resultIds.flatMap((id) =>
      typeof id === "string" && targetsById.has(id) ? [targetsById.get(id)!] : [],
    ),
    ...urls.flatMap((url) => (typeof url === "string" ? [siteName(url)] : [])),
  ];
  return targets.length > 0 ? targets : undefined;
}

function siteName(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
