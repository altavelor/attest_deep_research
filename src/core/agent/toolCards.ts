import { parsePageOutcomeSlots } from "./pageOutcomes";
import { WEB_FETCH_TOOL, WEB_LOAD_TOOL, WEB_SEARCH_TOOL } from "./toolNames";

export type ToolCardState = "loading" | "ok" | "failed" | "stopped";

export interface ToolCard {
  label: string;
  state: ToolCardState;
}

const MAX_QUERY_CARDS = 6;
const CALL_STATES = {
  pending: "loading",
  complete: "ok",
  failed: "failed",
  stopped: "stopped",
} satisfies Record<string, ToolCardState>;

export function toolCards(input: {
  name: string;
  args?: Record<string, unknown>;
  status: "pending" | "complete" | "failed" | "stopped";
  fetchTargets?: readonly string[];
  resultJson?: string;
}): ToolCard[] {
  const { name, args, status, fetchTargets = [], resultJson } = input;
  const state = CALL_STATES[status];
  if (name === WEB_SEARCH_TOOL) {
    const queries = queryLabels(args);
    const labels = queries.slice(0, MAX_QUERY_CARDS);
    if (queries.length > MAX_QUERY_CARDS) labels.push(`+${queries.length - MAX_QUERY_CARDS}`);
    return labels.map((label) => ({ label, state }));
  }
  if (name !== WEB_FETCH_TOOL && name !== WEB_LOAD_TOOL) return [];

  if (status === "complete" || status === "failed") {
    const pages = parsePageOutcomeSlots(resultJson);
    const targetIndex = pageTargetIndex(args, fetchTargets.length, pages.length);
    const cards = pages.flatMap<ToolCard>((page, index) =>
      page
        ? [
            {
              label:
                page.host || fetchTargets[targetIndex(page.resultId, index)] || `#${index + 1}`,
              state: page.ok ? "ok" : "failed",
            },
          ]
        : [],
    );
    if (cards.length > 0) return cards;
  }
  return fetchTargets.filter(Boolean).map((label) => ({ label, state }));
}

/** Resolves named requests by ID and permits positional fallback only for aligned batches. */
function pageTargetIndex(
  args: Record<string, unknown> | undefined,
  targetCount: number,
  pageCount: number,
): (resultId: string | undefined, index: number) => number {
  const ids: unknown[] = Array.isArray(args?.resultIds) ? args.resultIds : [];
  const requested = ids.length + (Array.isArray(args?.urls) ? args.urls.length : 0);
  if (requested === 0) return (_resultId, index) => index;
  if (targetCount !== requested) return () => -1;

  return (resultId, index) => {
    if (resultId && ids.length > 0) {
      const namedIndex = ids.findIndex((id) => typeof id === "string" && id.trim() === resultId);
      if (namedIndex !== -1 || index < ids.length) return namedIndex;
    }
    return pageCount === requested ? index : -1;
  };
}

function queryLabels(args?: Record<string, unknown>): string[] {
  if (Array.isArray(args?.queries)) {
    return (args.queries as unknown[]).filter(
      (query): query is string => typeof query === "string",
    );
  }
  return typeof args?.query === "string" ? [args.query] : [];
}
