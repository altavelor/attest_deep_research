import {
  ASK_CLARIFICATION_TOOL,
  humanizeToolName,
  RUN_JS_TOOL,
  TOOL_UNAVAILABLE_CODE,
  toolIntent,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
} from "@core/agent";
import type { MessageKey, Translate } from "@adapters/i18n";
import { computeLineDiff, DiffHunk, diffHasChanges } from "@apps/obsidian/ui/shared/lineDiff";

export type ToolCell =
  | { kind: "code"; text: string }
  | { kind: "text"; text: string }
  | { kind: "diff"; hunks: DiffHunk[] };

export interface ToolCallView {
  intent: string;

  fetchTargets: string[];

  inCell?: ToolCell;

  outCell?: ToolCell;

  badge?: { text: string; tooltip?: string };

  cellsAlwaysVisible?: boolean;
}

export interface ToolCallViewInput {
  name: string;
  label: string;
  status: "pending" | "complete" | "failed";
  args?: Record<string, unknown>;
  resultJson?: string;

  fetchTargets?: string[];

  searchSources?: string[];

  t: Translate;
}

export function describeToolCall(input: ToolCallViewInput): ToolCallView {
  const { name, args = {}, resultJson, status } = input;
  const fetchTargets =
    (name === WEB_FETCH_TOOL || name === WEB_LOAD_TOOL) && status === "pending"
      ? unique(input.fetchTargets ?? fetchedPageHosts(resultJson))
      : [];
  const intent = describeIntent(name, args, input.label, fetchTargets.length, input.searchSources);

  if (name === RUN_JS_TOOL) return describeCalculation(intent, args, resultJson);

  if (status === "failed") {
    const badge = unavailableToolBadge(input.t, resultJson);
    return {
      intent,
      fetchTargets,
      ...(badge ? { badge } : {}),
      inCell: argsCell(args),
      outCell: resultJson ? { kind: "code", text: compactJson(resultJson) } : undefined,
    };
  }

  switch (name) {
    case "read_note":
    case "get_active_note":
    case "delete_note":
    case ASK_CLARIFICATION_TOOL:
      return { intent, fetchTargets };

    case "create_note": {
      const content = typeof args.content === "string" ? args.content : "";
      return {
        intent,
        fetchTargets,
        outCell: content ? { kind: "text", text: content } : undefined,
      };
    }

    case "update_note": {
      const diff = noteEditDiff(resultJson);
      return {
        intent,
        fetchTargets,
        outCell: diff ? { kind: "diff", hunks: diff } : undefined,
      };
    }

    default:
      return {
        intent,
        fetchTargets,
        inCell: argsCell(args),
        outCell: resultJson ? { kind: "code", text: compactJson(resultJson) } : undefined,
        ...(name === "search_index" ? { badge: degradedSearchBadge(input.t, resultJson) } : {}),
      };
  }
}

/**
 * Shows a sandboxed calculation to every user, not only in debug mode: the inputs and
 * code go in, the result or the failure code comes out, so a derived figure can be
 * checked against its source figures.
 */
function describeCalculation(
  intent: string,
  args: Record<string, unknown>,
  resultJson?: string,
): ToolCallView {
  const code = typeof args.code === "string" ? args.code : "";
  const inputs = args.inputs === undefined || args.inputs === null ? undefined : args.inputs;
  const source = inputs === undefined ? code : `const inputs = ${prettyJson(inputs)};\n\n${code}`;
  const outText = resultJson ? calculationOutcome(resultJson) : undefined;
  return {
    intent,
    fetchTargets: [],
    cellsAlwaysVisible: true,
    ...(source ? { inCell: { kind: "code", text: source } } : { inCell: argsCell(args) }),
    ...(outText ? { outCell: { kind: "code", text: outText } } : {}),
  };
}

function calculationOutcome(resultJson: string): string {
  try {
    const parsed = JSON.parse(resultJson) as {
      ok?: unknown;
      result?: unknown;
      logs?: unknown;
      error?: { code?: unknown; message?: unknown; details?: { logs?: unknown } };
    };
    if (parsed.ok === true && "result" in parsed) {
      return [prettyJson(parsed.result), ...logComments(parsed.logs)].join("\n");
    }
    const error = parsed.error;
    if (error && typeof error.code === "string") {
      const summary =
        typeof error.message === "string" ? `${error.code}: ${error.message}` : error.code;
      return [summary, ...logComments(error.details?.logs)].join("\n");
    }
    return compactJson(resultJson);
  } catch {
    return compactJson(resultJson);
  }
}

function logComments(logs: unknown): string[] {
  if (!Array.isArray(logs)) return [];
  return logs.filter((line): line is string => typeof line === "string").map((l) => `// ${l}`);
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

/**
 * Surfaces degraded index search (vault not searched, or keyword-only ranking)
 * as a warning chip, so silent quality loss is visible outside the raw report.
 */
function degradedSearchBadge(
  t: Translate,
  resultJson?: string,
): { text: string; tooltip?: string } | undefined {
  if (!resultJson) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as {
      diagnostics?: {
        usedKeywordFallback?: boolean;
        semanticError?: string;
        vaultSearchFailed?: boolean;
      };
    };
    const diagnostics = parsed.diagnostics;
    if (diagnostics?.vaultSearchFailed) {
      return {
        text: t("chat.toolCall.badge.vaultFailed"),
        tooltip: t("chat.toolCall.badge.vaultFailedHint"),
      };
    }
    if (!diagnostics?.usedKeywordFallback && !diagnostics?.semanticError) return undefined;
    return {
      text: t("chat.toolCall.badge.keywordOnly"),
      tooltip: diagnostics.semanticError
        ? t("chat.toolCall.badge.semanticFailed", { error: diagnostics.semanticError })
        : t("chat.toolCall.badge.semanticEmpty"),
    };
  } catch {
    return undefined;
  }
}

/** Localizes the failure of a call to a tool the run did not offer, read from its result payload. */
function unavailableToolBadge(t: Translate, resultJson?: string): { text: string } | undefined {
  if (!resultJson) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as {
      error?: {
        code?: unknown;
        details?: { userMessageKey?: unknown; params?: { tool?: unknown } };
      };
    };
    const error = parsed.error;
    const key = error?.details?.userMessageKey;
    const tool = error?.details?.params?.tool;
    if (error?.code !== TOOL_UNAVAILABLE_CODE || typeof key !== "string") return undefined;
    if (!key.startsWith("chat.toolUnavailable.") || typeof tool !== "string") return undefined;
    return { text: t(key as MessageKey, { tool }) };
  } catch {
    return undefined;
  }
}

function argsCell(args: Record<string, unknown>): ToolCell | undefined {
  if (!args || Object.keys(args).length === 0) return undefined;
  return { kind: "code", text: JSON.stringify(args) };
}

/**
 * Delegates to the shared presentation catalog; an unregistered tool falls back
 * to its chain label and then to a humanized name, never to raw snake_case.
 */
function describeIntent(
  name: string,
  args: Record<string, unknown>,
  label: string,
  fetchTargetCount: number,
  searchSources?: string[],
): string {
  const intent = toolIntent(name, {
    args,
    fetchTargetCount,
    ...(searchSources ? { searchSources } : {}),
  });
  if (intent) return intent;
  return label && label !== name ? label : humanizeToolName(name);
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function fetchedPageHosts(resultJson?: string): string[] {
  if (!resultJson) return [];
  try {
    const parsed = JSON.parse(resultJson) as { value?: { pages?: unknown } };
    if (!Array.isArray(parsed.value?.pages)) return [];
    const hosts = new Set<string>();
    for (const page of parsed.value.pages) {
      if (typeof page !== "object" || page === null) continue;
      const entry = page as { ok?: unknown; finalUrl?: unknown; url?: unknown };
      const target = typeof entry.finalUrl === "string" ? entry.finalUrl : entry.url;
      if (entry.ok === true && typeof target === "string") hosts.add(hostOf(target));
    }
    return [...hosts];
  } catch {
    return [];
  }
}

function hostOf(target: string): string {
  try {
    return new URL(target).hostname || target;
  } catch {
    return target;
  }
}

function noteEditDiff(resultJson?: string): DiffHunk[] | undefined {
  if (!resultJson) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as Record<string, unknown>;
    const before = typeof parsed.before === "string" ? parsed.before : undefined;
    const after = typeof parsed.after === "string" ? parsed.after : undefined;
    if (before === undefined || after === undefined) return undefined;
    const hunks = computeLineDiff(before, after);
    return diffHasChanges(hunks) ? hunks : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Single-line, whitespace-free rendering for the inline Out preview. Keeps the
 * clamped 3-line window information-dense; the pretty, indented payload lives in
 * the detail tab that opens on click.
 */
function compactJson(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value.replace(/\s+/g, " ").trim();
  }
}
