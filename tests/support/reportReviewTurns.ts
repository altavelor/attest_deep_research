import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchServiceOptions } from "@application/use-cases/research";
import type {
  ResearchBranch,
  ResearchReportReview,
  ResearchState,
  ResearchTurnInput,
} from "@core/research/deepResearch";
import { collectAsync } from "./async";
import {
  BranchModelRounds,
  REVIEW_QUOTE,
  ResearchRegistry,
  collectedResearch,
  deepResearchService,
  researchBranch,
  type MemoryResearchState,
  type ReviewModel,
} from "./deepResearch";
import { markdownSource, retrieved } from "./factories";
import { FakeRetriever } from "./researchFakes";

export async function turn(
  chat: ConstructorParameters<typeof ReviewModel>[2] & object,
  port: MemoryResearchState,
  type: "continue" | "report" | "cancel" | ResearchTurnInput = "continue",
  request: Partial<ResearchRequest> = {},
  service: Partial<ResearchServiceOptions> = {},
) {
  const research: ResearchTurnInput =
    typeof type === "string" ? { type, researchId: "research-1" } : type;
  const events = await collectAsync(
    deepResearchService(chat, service).answer({
      question: research.type,
      mode: "deep-research",
      researchState: port,
      research,
      ...request,
    }),
  );
  const last = events.at(-1);
  return { events, answer: last?.type === "complete" ? last.answer : null };
}

export const final = (port: MemoryResearchState): ResearchState => port.commits.at(-1)!;

export const reviews = (port: MemoryResearchState): ResearchReportReview[] =>
  port.commits.flatMap((state) => (state.phase === "reviewing" ? [state.reportReview!] : []));

export const user = (request: { messages: readonly { content: unknown }[] }): string =>
  String(request.messages.at(-1)!.content);

export const ANCHOR_CLAIM = "The anchor saw one tide.";
export const CHECK = "Find the date of the sighting.";

export function anchored(anchor: Partial<ResearchBranch> = {}): ResearchState {
  const state = collectedResearch();
  const claims = [{ text: ANCHOR_CLAIM, citationTokens: ["source-9:revision-1"], quote: null }];
  return {
    ...state,
    plan: {
      ...state.plan!,
      branches: [researchBranch(1, anchor)],
      approvedAt: "2026-05-15T23:00:00.000Z",
    },
    executions: state.executions.map((execution) => ({
      ...execution,
      finding: { ...execution.finding!, claims },
    })),
    budget: { ...state.budget!, consumed: { ...state.budget!.consumed, searches: 0 } },
  };
}

export const researchReply = (...tasks: string[]) =>
  JSON.stringify({
    remarks: tasks.map((task) => ({
      section: 2,
      problem: "Two dates.",
      needs: "research",
      title: "Check the date",
      task,
    })),
  });

/** The agents of a chat that can search one note and cite what they found. */
export function agents(mode: "auto" | "propose" | "strict" = "auto") {
  const rounds = new BranchModelRounds();
  rounds.closing = (_task, id) => `\n\nKEY CLAIMS\n- The moon matters [${id}] || "${REVIEW_QUOTE}"`;
  const registry = new ResearchRegistry();
  const note = retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), REVIEW_QUOTE);
  return {
    rounds,
    request: {
      researchPlanModeOf: () => mode,
      finalizeAnswer: registry.finalizeAnswer,
      resolveEvidence: registry.resolveEvidence,
    },
    service: {
      modelRound: rounds,
      retriever: new FakeRetriever({ chunks: [note], citations: [], usedFallback: false }),
    },
  };
}
