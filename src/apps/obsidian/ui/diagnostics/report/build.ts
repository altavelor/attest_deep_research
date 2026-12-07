import { withholdSubAgentDiagnostics } from "./subAgentProjection";
import { ContextDiagnostics } from "@core/diagnostics";
import {
  buildAnswerSection,
  buildModelSection,
  buildPreflightSection,
  buildReasoningSection,
  buildRequestSection,
  buildStatsSection,
} from "./sections";
import { computeFindings } from "./findings";
import { DiagnosticReportV3 } from "./types";
import { runSettingsOf, runUsageOf, withValidRunData } from "./runData";
import { sessionTracesOf } from "./sessionTraces";
import { redactSensitiveData } from "@shared";

export function buildDiagnosticReportV3(saved: ContextDiagnostics): DiagnosticReportV3 {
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
