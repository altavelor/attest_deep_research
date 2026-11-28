import type { DeepResearchDiagnostics, RunUsageDiagnostics } from "@core/diagnostics";
import { qualityOf } from "./qualityData";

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

/** Returns the Deep Research block with every saved-in-this-version field dropped when its type is wrong. */
export function withValidRunData(
  research: DeepResearchDiagnostics | undefined,
): DeepResearchDiagnostics | null {
  if (!research) return null;
  const valid: DeepResearchDiagnostics = {
    ...research,
    ...(Array.isArray(research.tokensByStage)
      ? { tokensByStage: research.tokensByStage.map((entry) => keepValid(entry, STAGE_FIELDS)) }
      : {}),
    ...(research.plan && Array.isArray(research.plan.branches)
      ? {
          plan: {
            ...research.plan,
            branches: research.plan.branches.map((branch) => keepValid(branch, BRANCH_FIELDS)),
          },
        }
      : {}),
    ...(Array.isArray(research.works)
      ? {
          works: research.works.map((work) =>
            keepValid(
              isRecord(work) && Array.isArray(work.runs)
                ? { ...work, runs: work.runs.map((run) => keepValid(run, RUN_FIELDS)) }
                : work,
              WORK_FIELDS,
            ),
          ),
        }
      : {}),
  };
  const quality = qualityOf(research.quality);
  if (quality) valid.quality = quality;
  else delete valid.quality;
  return valid;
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
