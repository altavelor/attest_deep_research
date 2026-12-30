import type { SubAgentDelegationGrant } from "@application/ports/subAgent";
import {
  BranchUnavailableError,
  RESEARCH_BRANCH_MAX_RESULT_CHARS,
} from "@application/use-cases/research/deep-research";
import {
  MAX_SUB_AGENT_SEARCHES,
  type ParentRunBinding,
  type SubAgentSourcePolicy,
} from "@core/research";
import {
  intersectScope,
  researchScopeId,
  type BranchAllocation,
  type ResearchBranch,
} from "@core/research/deepResearch";

/**
 * Builds the grant of one Deep Research branch attempt: bound to the branch's budget scope, with
 * the branch source scope intersected with the chat's policy, no active file or note mutation, and
 * the allocation's rounds and searches as limits. Throws when the branch shares no source with the
 * chat, unless the chat offers MCP tools, which then run the branch with no built-in source.
 */
export function researchGrant(
  binding: ParentRunBinding,
  chatPolicy: SubAgentSourcePolicy,
  branch: ResearchBranch,
  allocation: BranchAllocation,
  researchId: string,
  mcpTools: boolean,
): SubAgentDelegationGrant {
  const chat = chatPolicy.searchMode === "none" ? null : chatPolicy.searchMode;
  const scope = chat ? intersectScope(branch.sourceScope, chat) : null;
  if (!scope && !mcpTools)
    throw new BranchUnavailableError("The branch has no source available in this chat.");
  const searchMode = scope ?? "none";
  return {
    binding,
    callerMode: "deep-research",
    budgetPolicy: { type: "required-scope", scopeId: researchScopeId(researchId, branch.branchId) },
    maximumSourcePolicy: {
      ...chatPolicy,
      searchMode,
      indexScope:
        searchMode === "webOnly" || searchMode === "none" ? "none" : chatPolicy.indexScope,
      allowActiveFile: false,
      allowNoteMutation: false,
    },
    origin: "direct",
    limits: {
      maxRounds: allocation.modelRounds,
      maxResultChars: RESEARCH_BRANCH_MAX_RESULT_CHARS,
      maxSearches: Math.min(allocation.searches, MAX_SUB_AGENT_SEARCHES),
    },
  };
}
