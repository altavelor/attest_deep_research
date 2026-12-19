import { toolIconKey, WEB_FETCH_TOOL, WEB_LOAD_TOOL, WEB_SEARCH_TOOL } from "@core/agent";
import type { AssistantResearchProgress, ChainItem } from "@core/conversation";
import { isNonTerminalChatSessionStatus, type ChatSessionStatus } from "./chatSession";

export type RunStateKind =
  "idle" | "running" | "waiting" | "toolFailed" | "failed" | "stopped" | "done";
export type RunLabel = "thinking" | "searching" | "fetching" | "working" | "finalizing" | "writing";
export type RunDetail =
  | { kind: "queries" | "pages" | "silent"; count: number }
  | { kind: "elapsed"; ms: number }
  | { kind: "text"; text: string };

export interface RunState {
  kind: RunStateKind;
  label: RunLabel | null;
  tool?: string;
  detail: RunDetail | null;
}

export interface RunStateInput {
  status: ChatSessionStatus;
  pendingTool?: { name: string; args?: Record<string, unknown> };
  lastToolFailed?: string;
  finalizing: boolean;
  hasAnswerText: boolean;
  activityText?: string;
  silentMs: number;
  elapsedMs?: number;
}

export const STALL_AFTER_MS = 3000;

export function runStateOf(input: RunStateInput): RunState {
  const { status, activityText, pendingTool, finalizing, silentMs, lastToolFailed, hasAnswerText } =
    input;
  if (!isNonTerminalChatSessionStatus(status)) return inactiveRunState(status, input.elapsedMs);
  if (status === "queued") return { kind: "running", label: "thinking", detail: null };
  if (activityText)
    return { kind: "running", label: null, detail: { kind: "text", text: activityText } };
  if (pendingTool) {
    const { name, args } = pendingTool;
    const icon = toolIconKey(name);
    const label = icon === "search" ? "searching" : icon === "fetch-page" ? "fetching" : "working";
    return { kind: "running", label, detail: toolDetail(name, args) };
  }
  if (finalizing) return { kind: "running", label: "finalizing", detail: null };
  if (silentMs >= STALL_AFTER_MS) {
    return {
      kind: "waiting",
      label: null,
      detail: { kind: "silent", count: Math.floor(silentMs / 1000) },
    };
  }
  if (lastToolFailed)
    return { kind: "toolFailed", label: null, tool: lastToolFailed, detail: null };
  return { kind: "running", label: hasAnswerText ? "writing" : "thinking", detail: null };
}

export function chainRunSignals(progress: AssistantResearchProgress | undefined): {
  pendingTool?: { name: string; args?: Record<string, unknown> };
  lastToolFailed?: string;
  finalizing: boolean;
} {
  const finalizing =
    progress?.checkpoints.some((checkpoint) => checkpoint.status === "finalizing") ?? false;
  const last: ChainItem | undefined = progress?.chain.at(-1);
  if (last?.kind === "tool-call") {
    if (last.status === "pending") {
      const { name, args } = last;
      return { pendingTool: { name, ...(args === undefined ? {} : { args }) }, finalizing };
    }
    if (last.status === "failed") return { lastToolFailed: last.name, finalizing };
  }
  return { finalizing };
}

function inactiveRunState(status: ChatSessionStatus, elapsedMs: number | undefined): RunState {
  if (status === "completed" || status === "interrupted") {
    const detail: RunDetail | null =
      elapsedMs !== undefined && Number.isFinite(elapsedMs) && elapsedMs >= 0
        ? { kind: "elapsed", ms: elapsedMs }
        : null;
    return { kind: status === "completed" ? "done" : "stopped", label: null, detail };
  }
  return { kind: status === "failed" ? "failed" : "idle", label: null, detail: null };
}

function toolDetail(name: string, args: Record<string, unknown> | undefined): RunDetail | null {
  if (name === WEB_SEARCH_TOOL) {
    const count = Array.isArray(args?.queries)
      ? args.queries.length
      : typeof args?.query === "string"
        ? 1
        : 0;
    return count > 0 ? { kind: "queries", count } : null;
  }
  if (name === WEB_FETCH_TOOL || name === WEB_LOAD_TOOL) {
    const resultIds = Array.isArray(args?.resultIds) ? args.resultIds.length : 0;
    const urls = Array.isArray(args?.urls) ? args.urls.length : 0;
    const count = resultIds + urls;
    return count > 0 ? { kind: "pages", count } : null;
  }
  return null;
}
