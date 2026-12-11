import type {
  DeepResearchBranchDiagnostic,
  DeepResearchChildRunDiagnostic,
  DeepResearchDiagnostics,
  DeepResearchWorkDiagnostic,
  RunUsageDiagnostics,
} from "@core/diagnostics";
import { capPromptInput, capPromptText } from "@core/diagnosticsPrompt";
import {
  MAX_PROMPT_SECTION_ID_CHARS,
  MAX_PROMPT_SECTIONS,
  MAX_PROMPT_SYSTEM_CHARS,
  PROMPT_ROLES,
  type PromptHistoryMark,
  type PromptRole,
  type PromptSectionMark,
  type PromptText,
  type RunPromptSnapshot,
} from "@core/diagnosticsPromptTypes";
import { MAX_STAGE_ENTRIES } from "@core/diagnosticsRun";
import {
  MAX_SETTING_VALUE_CHARS,
  SETTINGS_FIELDS,
  type RunSettingsSnapshot,
} from "@core/diagnosticsSettingsTypes";
import {
  MAX_DIAGNOSTIC_ENTRIES,
  MAX_DIAGNOSTIC_RUNS_PER_WORK,
  MAX_DIAGNOSTIC_WORKS,
} from "@core/research/deepResearch";
import { qualityOf } from "./qualityData";
import { reviewOf } from "./reviewData";
import { recordsOf } from "./rowReaders";

type Check = (value: unknown) => boolean;

const isCount: Check = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isText: Check = (value) => typeof value === "string";
const isTextList: Check = (value) => Array.isArray(value) && value.every(isText);

const STAGE_FIELDS = {
  requests: isCount,
  limitedRequests: isCount,
  extractionRequests: isCount,
  limitedExtractionRequests: isCount,
  startedAt: isText,
  endedAt: isText,
};
const BRANCH_FIELDS = { dependsOn: isTextList };
const RUN_FIELDS = {
  startedAt: isText,
  endedAt: isText,
  sessionId: isText,
  runId: isText,
  fetches: isCount,
  sources: isCount,
  claims: isCount,
  quotedClaims: isCount,
};
const WORK_FIELDS = {
  unreadSources: isCount,
  citedUnreadSources: isCount,
  citedUnreadTokens: isCount,
};

/** Returns the run's token and request totals when all four counts are valid, else null. */
export function runUsageOf(value: unknown): RunUsageDiagnostics | null {
  if (!isRecord(value)) return null;
  const { inputTokens, outputTokens, requests, limitedRequests } = value;
  if (![inputTokens, outputTokens, requests, limitedRequests].every(isCount)) return null;
  return {
    inputTokens: inputTokens as number,
    outputTokens: outputTokens as number,
    requests: requests as number,
    limitedRequests: limitedRequests as number,
  };
}

const SECTION_ID = /^[a-z0-9][a-z0-9-]*$/;

const RUN_MODES: readonly string[] = ["instant", "thinking", "deep-research"];

/** Returns the settings a run recorded, keeping only known keys with text values cut to the stored cap, or null when the run mode is missing or unknown. */
export function runSettingsOf(value: unknown): RunSettingsSnapshot | null {
  if (!isRecord(value)) return null;
  const { runMode } = value;
  if (typeof runMode !== "string" || !RUN_MODES.includes(runMode)) return null;
  const snapshot: Record<string, string> = { runMode };
  for (const field of SETTINGS_FIELDS) {
    const entry = value[field];
    if (typeof entry === "string") snapshot[field] = entry.slice(0, MAX_SETTING_VALUE_CHARS);
  }
  return snapshot as RunSettingsSnapshot;
}

/** Returns the prompt a run recorded as new objects, cutting each text to the stored caps and recomputing every truncation count, or null when nothing usable is stored. Section marks are kept per text only when the whole list is valid. */
export function runPromptOf(value: unknown): RunPromptSnapshot | null {
  if (!isRecord(value)) return null;
  const system = promptTextOf(value.system, MAX_PROMPT_SYSTEM_CHARS);
  const history = historyMarkOf(value.history);
  const entries = (Array.isArray(value.input) ? value.input : []).flatMap((entry) => {
    const text = isRecord(entry) ? rawPromptTextOf(entry) : null;
    const role = isRecord(entry) ? entry.role : null;
    return text && isPromptRole(role) ? [{ role, ...text }] : [];
  });
  const input = capPromptInput(entries.map(({ role, text, chars }) => ({ role, text, chars }))).map(
    (message, index) => withSections(message, entries[index].sections),
  );
  if (!system && !history && input.length === 0) return null;
  return { system, history, input };
}

function rawPromptTextOf(
  entry: Record<string, unknown>,
): { text: string; chars: number; sections: unknown } | null {
  if (typeof entry.text !== "string") return null;
  return {
    text: entry.text,
    chars: isSafeCount(entry.chars) ? entry.chars : entry.text.length,
    sections: entry.sections,
  };
}

function promptTextOf(value: unknown, limit: number): PromptText | null {
  const raw = isRecord(value) ? rawPromptTextOf(value) : null;
  return raw ? withSections(capPromptText(raw.text, raw.chars, limit), raw.sections) : null;
}

function withSections<T extends PromptText>(capped: T, stored: unknown): T {
  const sections = sectionMarksOf(stored, capped.text.length);
  return sections ? { ...capped, sections } : capped;
}

function sectionMarksOf(value: unknown, textLength: number): PromptSectionMark[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PROMPT_SECTIONS) {
    return null;
  }
  const marks: PromptSectionMark[] = [];
  const seen = new Set<string>();
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) return null;
    const { id, start } = entry;
    const previous = marks.length > 0 ? marks[marks.length - 1].start : -1;
    const validId =
      typeof id === "string" && id.length <= MAX_PROMPT_SECTION_ID_CHARS && SECTION_ID.test(id);
    const validStart =
      typeof start === "number" &&
      Number.isSafeInteger(start) &&
      start < textLength &&
      (marks.length === 0 ? start === 0 : start > previous);
    if (!validId || !validStart || seen.has(id)) return null;
    seen.add(id);
    marks.push({ id, start });
  }
  return marks;
}

function historyMarkOf(value: unknown): PromptHistoryMark | null {
  if (!isRecord(value) || !isSafeCount(value.messages) || !isSafeCount(value.chars)) return null;
  return { messages: value.messages, chars: value.chars };
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPromptRole(value: unknown): value is PromptRole {
  return PROMPT_ROLES.some((role) => role === value);
}

/** Returns the Deep Research block with every list read as records only, cut to the size the writer keeps, and every saved-in-this-version field dropped when its type is wrong. */
export function withValidRunData(
  research: DeepResearchDiagnostics | undefined,
): DeepResearchDiagnostics | null {
  if (!research) return null;
  const valid: DeepResearchDiagnostics = {
    ...research,
    works: recordList<DeepResearchWorkDiagnostic>(research.works, MAX_DIAGNOSTIC_WORKS).map(
      (work) =>
        keepValid(
          {
            ...work,
            runs: recordList<DeepResearchChildRunDiagnostic>(
              work.runs,
              -MAX_DIAGNOSTIC_RUNS_PER_WORK,
            ).map((run) => keepValid(run, RUN_FIELDS)),
          },
          WORK_FIELDS,
        ),
    ),
    hypotheses: recordList(research.hypotheses, MAX_DIAGNOSTIC_ENTRIES),
    cycleDecisions: recordList(research.cycleDecisions, MAX_DIAGNOSTIC_ENTRIES),
    plan: isRecord(research.plan)
      ? {
          ...research.plan,
          branches: recordList<DeepResearchBranchDiagnostic>(
            research.plan.branches,
            MAX_DIAGNOSTIC_ENTRIES,
          ).map((branch) => keepValid(branch, BRANCH_FIELDS)),
        }
      : null,
  };
  if (Array.isArray(research.tokensByStage)) {
    valid.tokensByStage = recordList<NonNullable<DeepResearchDiagnostics["tokensByStage"]>[number]>(
      research.tokensByStage,
      MAX_STAGE_ENTRIES,
    ).map((entry) => keepValid(entry, STAGE_FIELDS));
  }
  const quality = qualityOf(research.quality);
  if (quality) valid.quality = quality;
  else delete valid.quality;
  const review = reviewOf(research.review);
  if (review) valid.review = review;
  else delete valid.review;
  return valid;
}

function recordList<T>(value: unknown, limit: number): T[] {
  const records = recordsOf(value) as unknown as T[];
  return limit < 0 ? records.slice(limit) : records.slice(0, limit);
}

function keepValid<T>(entry: T, checks: Record<string, Check>): T {
  if (!isRecord(entry)) return entry;
  const copy: Record<string, unknown> = { ...entry };
  for (const [key, valid] of Object.entries(checks)) {
    if (key in copy && !valid(copy[key])) delete copy[key];
  }
  return copy as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
