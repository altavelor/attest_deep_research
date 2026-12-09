import { ContextDiagnostics } from "@core/diagnostics";
import { redactSensitiveData } from "@shared";
import { computeFindings } from "../findings";
import { elideRoundOnePrompt, promptFromRounds } from "../promptFromRounds";
import { runPromptOf, runSettingsOf, runUsageOf, withValidRunData } from "../runData";
import {
  buildAnswerSection,
  buildModelSection,
  buildPreflightSection,
  buildReasoningSection,
  buildRequestSection,
  buildStatsSection,
} from "../sections";
import { sessionTracesOf } from "../sessionTraces";
import { withholdSubAgentDiagnostics } from "../subAgentProjection";
import { RunFlow } from "../types";

const finishedFlows = new WeakMap<ContextDiagnostics, RunFlow>();

/**
 * Builds the redacted flow of one run from its saved diagnostics. A finished run (one with
 * `run`) is built once per diagnostics object; a run in progress is rebuilt on every call.
 */
export function buildRunFlow(saved: ContextDiagnostics): RunFlow {
  if (!saved.run) return assembleFlow(saved);
  const cached = finishedFlows.get(saved);
  if (cached) return cached;
  const flow = assembleFlow(saved);
  finishedFlows.set(saved, flow);
  return flow;
}

function assembleFlow(saved: ContextDiagnostics): RunFlow {
  const withheld = withholdSubAgentDiagnostics(saved);
  const stored = runPromptOf(withheld.prompt);
  const prompt = stored ?? promptFromRounds(withheld.thinking?.promptDeltas);
  const diagnostics = prompt && !stored ? elideRoundOnePrompt(withheld) : withheld;
  const model = buildModelSection(diagnostics);
  const preflight = buildPreflightSection(diagnostics);
  const request = buildRequestSection(diagnostics);
  const reasoning = buildReasoningSection(diagnostics);
  const answer = buildAnswerSection(diagnostics);
  const stats = buildStatsSection(diagnostics);
  const findings = computeFindings({ model, preflight, request, reasoning, answer });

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
    deepResearch: withValidRunData(diagnostics.deepResearch),
    usage: runUsageOf(diagnostics.usage),
    subAgents: sessionTracesOf(diagnostics.subAgentSessions),
  });
}
