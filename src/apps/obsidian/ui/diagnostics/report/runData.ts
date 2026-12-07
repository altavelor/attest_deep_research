import type {
  DeepResearchBranchDiagnostic,
  DeepResearchChildRunDiagnostic,
  DeepResearchDiagnostics,
  DeepResearchWorkDiagnostic,
  RunUsageDiagnostics,
} from "@core/diagnostics";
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
import { recordsOf } from "./rowReaders";

type Check = (value: unknown) => boolean;

const isCount: Check = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isText: Check = (value) => typeof value === "string";
const isTextList: Check = (value) => Array.isArray(value) && value.every(isText);

const STAGE_FIELDS = {
  requests: isCount,
  limitedRequests: isCount,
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
const WORK_FIELDS = { unreadSources: isCount };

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
