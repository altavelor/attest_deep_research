import type { ResearchStatePort } from "@application/ports/researchState";
import type { ResearchAnswer } from "@core/answer";
import { deepResearchRejected, type ResearchState } from "@core/research/deepResearch";
import type { ResearchExecutionContext } from "../strategies/ResearchStrategy";
import { citationIdsFromText } from "../strategies/citations";
import type { DeepResearchStrategyDeps } from "./DeepResearchStrategy";
import { withEvidenceCitations, type TurnEvents } from "./deepResearchRun";
import { ReportRewriteService, rewriteExcerpts } from "./ReportRewriteService";
import { ReportSynthesisService } from "./ReportSynthesisService";

/**
 * Writes the report of a finished research again, as a new answer of the chat that points at the
 * same research. It needs no research in progress, the report the chat holds for it and the
 * sources that report cites, and it neither searches nor changes the research state.
 */
export async function* rewriteReportTurn(
  deps: DeepResearchStrategyDeps,
  ctx: ResearchExecutionContext,
  port: ResearchStatePort,
  active: ResearchState | null,
  turn: { researchId: string; instruction: string | null },
): TurnEvents {
  if (active) {
    throw deepResearchRejected(
      "research-active",
      "A research is in progress in this chat; finish or cancel it before writing a report again.",
    );
  }
  const view = port.read();
  const entry =
    view.status === "ready"
      ? view.history.find((candidate) => candidate.researchId === turn.researchId)
      : undefined;
  const previous = ctx.request.finishedReport?.(turn.researchId);
  if (!entry?.report || !previous) {
    throw deepResearchRejected(
      "research-report-unavailable",
      "This chat holds no finished report of that research to write again.",
    );
  }
  yield { type: "status", message: "Writing the research report again…" };
  const evidence = ctx.request.resolveEvidence?.([...citationIdsFromText(previous.markdown)]) ?? [];
  const written = await new ReportRewriteService(
    new ReportSynthesisService({
      chatModel: deps.chatModel,
      model: deps.chatModelName,
      chatOptions: deps.chatOptions,
    }),
  ).rewrite({
    question: entry.question,
    report: previous.markdown,
    excerpts: rewriteExcerpts(previous.markdown, evidence),
    instruction: turn.instruction?.trim() || null,
    now: deps.now(),
    ...(ctx.request.signal ? { signal: ctx.request.signal } : {}),
  });
  const draft: ResearchAnswer = {
    question: entry.question,
    answer: written.markdown,
    citations: [],
    evidence: [],
    followUpQuestions: [],
    ...(written.blocks.length > 0 ? { artifacts: [...written.blocks] } : {}),
    createdAt: deps.now().toISOString(),
  };
  const answer = withEvidenceCitations(ctx.request.finalizeAnswer?.(draft) ?? draft);
  yield {
    type: "research",
    reference: { researchId: turn.researchId, artifact: "plan", revision: previous.revision + 1 },
  };
  yield { type: "delta", content: answer.answer };
  yield { type: "complete", answer };
  return { kind: "completed" };
}
