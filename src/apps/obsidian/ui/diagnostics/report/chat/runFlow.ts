import { ContextDiagnostics } from "@core/diagnostics";
import { redactSensitiveData } from "@shared";
import { computeFindings } from "../findings";
import { runSettingsOf, runUsageOf, withValidRunData } from "../runData";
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
import { DiagnosticReportV3 } from "../types";

const finishedFlows = new WeakMap<ContextDiagnostics, DiagnosticReportV3>();

/**
 * Builds the redacted flow of one run from its saved diagnostics. A finished run (one with
 * `run`) is built once per diagnostics object; a run in progress is rebuilt on every call.
 */
export function buildRunFlow(saved: ContextDiagnostics): DiagnosticReportV3 {
  if (!saved.run) return assembleFlow(saved);
  const cached = finishedFlows.get(saved);
  if (cached) return cached;
  const flow = assembleFlow(saved);
  finishedFlows.set(saved, flow);
  return flow;
}

function assembleFlow(saved: ContextDiagnostics): DiagnosticReportV3 {
  const diagnostics = withholdSubAgentDiagnostics(saved);
  const model = buildModelSection(diagnostics);
  const preflight = buildPreflightSection(diagnostics);
  const request = buildRequestSection(diagnostics);
  const reasoning = buildReasoningSection(diagnostics);
  const answer = buildAnswerSection(diagnostics);
  const stats = buildStatsSection(diagnostics);
  const findings = computeFindings({ model, preflight, request, reasoning, answer });

  return redactSensitiveData({
    schemaVersion: 5,
    question: diagnostics.question ?? "",
    settings: runSettingsOf(diagnostics.settings),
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
