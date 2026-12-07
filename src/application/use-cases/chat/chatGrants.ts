import type { SubAgentDelegationGrant } from "@application/ports/subAgent";
import type { MapSourcesWorkerLimits } from "@application/use-cases/map-sources";
import {
  MAX_SUB_AGENT_SEARCHES,
  type ParentRunBinding,
  type SubAgentSourcePolicy,
} from "@core/research";
import type { ResearchSearchMode } from "@core/research/searchMode";
import type { ChatRunRequest } from "./chatSessionTypes";

/**
 * Builds the source policy a chat run allows its children: the chat's search mode, the run's
 * context paths as index scope, the given active file permission and no note mutation.
 */
export function chatSourcePolicy(
  searchMode: ResearchSearchMode,
  request: ChatRunRequest,
  allowActiveFile: boolean,
): SubAgentSourcePolicy {
  const usesIndex = searchMode === "indexOnly" || searchMode === "indexAndWeb";
  return {
    searchMode,
    contextPaths: [...request.contextPaths],
    indexScope: !usesIndex ? "none" : request.contextPaths.length > 0 ? "paths" : "all-allowed",
    allowActiveFile,
    allowNoteMutation: false,
  };
}

/**
 * Builds the grant of map_sources document workers: origin map_sources with index-only search
 * of the chat policy's index scope, no active file or note mutation, and the batch's limits.
 */
export function mapSourcesGrant(
  binding: ParentRunBinding,
  policy: SubAgentSourcePolicy,
  limits: MapSourcesWorkerLimits,
): SubAgentDelegationGrant {
  const usesIndex = policy.indexScope !== "none";
  return {
    binding,
    callerMode: "thinking",
    budgetPolicy: { type: "local" },
    maximumSourcePolicy: {
      ...policy,
      searchMode: usesIndex ? "indexOnly" : "none",
      allowActiveFile: false,
      allowNoteMutation: false,
    },
    origin: "map_sources",
    limits: { ...limits, maxSearches: MAX_SUB_AGENT_SEARCHES },
  };
}
