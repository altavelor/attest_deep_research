import { ContextDiagnostics } from "@core/diagnostics";
import { redactSensitiveData } from "@shared";
import { computeFindings } from "../findings";
import { elideRoundOnePrompt, promptFromRounds } from "../promptFromRounds";
import { redactPromptSections } from "../promptSections";
import { runPromptOf, runSettingsOf, runUsageOf, withValidRunData } from "../runData";
import {
  buildAnswerSection,
  buildMcpSection,
  buildModelSection,
  buildPreflightSection,
  buildReasoningSection,
  buildRequestSection,
  buildStatsSection,
} from "../sections";
import { sessionTracesOf } from "../sessionTraces";
import { withholdSubAgentDiagnostics } from "../subAgentProjection";
import { RunFlow } from "../types";

export interface RunFlowOptions {
  elideRoundOne?: boolean;
}

const finishedFlows = new WeakMap<ContextDiagnostics, RunFlow>();
const finishedElidedFlows = new WeakMap<ContextDiagnostics, RunFlow>();

/**
 * Builds the redacted flow of one run from its saved diagnostics. A finished run (one with
 * `run`) is built once per diagnostics object and variant; a run in progress is rebuilt on every call.
 * With `elideRoundOne`, a prompt derived from round 1 is not repeated as text in the run trace.
 */
export function buildRunFlow(saved: ContextDiagnostics, options: RunFlowOptions = {}): RunFlow {
  const elide = options.elideRoundOne === true;
  if (!saved.run) return assembleFlow(saved, elide);
  const cache = elide ? finishedElidedFlows : finishedFlows;
  const cached = cache.get(saved);
  if (cached) return cached;
  const flow = assembleFlow(saved, elide);
  cache.set(saved, flow);
  return flow;
}

function assembleFlow(saved: ContextDiagnostics, elide: boolean): RunFlow {
  const withheld = withholdSubAgentDiagnostics(saved);
  const stored = runPromptOf(withheld.prompt);
  const derived =
    stored ?? promptFromRounds(withheld.thinking?.promptDeltas, withheld.thinking?.promptSections);
  const prompt = derived && redactPromptSections(derived);
  const diagnostics = elide && derived && !stored ? elideRoundOnePrompt(withheld) : withheld;
  const model = buildModelSection(diagnostics);
  const preflight = buildPreflightSection(diagnostics);
  const request = buildRequestSection(diagnostics);
  const reasoning = buildReasoningSection(diagnostics);
  const answer = buildAnswerSection(diagnostics);
  const stats = buildStatsSection(diagnostics);
  const mcp = buildMcpSection(diagnostics);
  const findings = computeFindings({ model, preflight, request, reasoning, answer, mcp });

  return redactSensitiveData({
    question: diagnostics.question ?? "",
    settings: runSettingsOf(diagnostics.settings),
    prompt,
    findings,
    model,
    preflight,
    request,
    reasoning,
    answer,
    stats,
    mcp,
    deepResearch: withValidRunData(diagnostics.deepResearch),
    usage: runUsageOf(diagnostics.usage),
    subAgents: sessionTracesOf(diagnostics.subAgentSessions),
  });
}
