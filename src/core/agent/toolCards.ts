import { parsePageOutcomes } from "./pageOutcomes";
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
    const pages = parsePageOutcomes(resultJson);
    if (pages.length > 0) {
      return pages.map((page, index) => ({
        label: page.host || fetchTargets[index] || `#${index + 1}`,
        state: page.ok ? "ok" : "failed",
      }));
    }
  }
  return fetchTargets.map((label) => ({ label, state }));
}

function queryLabels(args?: Record<string, unknown>): string[] {
  if (Array.isArray(args?.queries)) {
    return (args.queries as unknown[]).filter(
      (query): query is string => typeof query === "string",
    );
  }
  return typeof args?.query === "string" ? [args.query] : [];
}
