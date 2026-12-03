import { ChatResearchState } from "@application/use-cases/chat/ChatResearchState";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import {
  ReportSynthesisService,
  ResearchDiscoveryService,
  type BranchRunner,
} from "@application/use-cases/research/deep-research";
import {
  runResearch,
  type SuppliedObservation,
} from "@application/use-cases/research/deep-research/researchRun";
import type { ChatModelProvider } from "@core/agent";
import {
  ENGLISH_RESEARCH_LABELS,
  MAX_DISCOVERY_BYTES,
  MAX_RESEARCH_SECTION_BYTES,
  type ResearchState,
  type ResearchTestKind,
} from "@core/research/deepResearch";
import {
  PlanAndReportModel,
  gatheringResearch,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";
import { markdownSource, retrieved } from "../support/factories";

const token = (index: number) => `source-${index}:revision-1`;
const cjk = (length: number) => "\u6f6e".repeat(length);
const sectionBytes = (section: unknown) => new TextEncoder().encode(JSON.stringify(section)).length;

/** Builds a balanced plan of six generated and four added branches with long CJK objectives, every finding at its stored bound and holding eight claims. */
function oversizedResearch(): ResearchState {
  const objectives = Array.from({ length: 12 }, (_, index) => `${index}`.padEnd(2_000, cjk(1)));
  const start = gatheringResearch(
    researchPlan(
      Array.from({ length: 10 }, (_, index) =>
        researchBranch(index + 1, { task: cjk(666), objectives: index < 6 ? objectives : [] }),
      ),
      "balanced",
      { objectives },
    ),
  );
  return {
    ...start,
    revision: 1,
    executions: start.executions.map((execution, index) => ({
      ...execution,
      state: "completed",
      path: "main",
      finding: {
        text: `[${token(index)}] `.padEnd(16_383, cjk(1)),
        citationTokens: [token(index)],
        partial: false,
        claims: Array.from({ length: 8 }, () => ({
          text: cjk(300),
          citationTokens: [token(index)],
          quote: cjk(458),
          quoteTokens: [token(index)],
        })),
      },
    })),
  };
}

/** A model that proposes one hypothesis with 600-character CJK fields per test kind and judges every check inconclusive. */
function longHypothesisModel(kinds: readonly ResearchTestKind[]): ChatModelProvider {
  const report = new PlanAndReportModel();
  const hypotheses = kinds.map((kind) => ({
    branch: 1,
    claim: cjk(600),
    alternative: cjk(600),
    prediction: cjk(600),
    disconfirmation: cjk(600),
    test: { kind: kind === "literature-check" ? "literature" : "observation", method: cjk(600) },
  }));
  return {
    listModels: () => report.listModels(),
    async *streamChat(request) {
      const system = String(request.messages[0]?.content);
      if (system.startsWith("You find contradictions")) {
        yield { content: JSON.stringify({ hypotheses }), isComplete: true };
      } else if (system.startsWith("You judge one hypothesis")) {
        yield { content: JSON.stringify({ verdict: "inconclusive" }), isComplete: true };
      } else yield* report.streamChat(request);
    },
  };
}

/** Runs research turns of one branch, whose every test returns 6000 CJK characters, on the real chat state port. */
async function discoveringChat(kinds: readonly ResearchTestKind[]) {
  const state = createIdleSessionState("session-1", {
    chatModelProfileId: "profile",
    searchMode: "indexOnly",
  });
  const port = new ChatResearchState({
    state,
    persist: async () => undefined,
    persistLater: () => undefined,
  });
  const start = {
    ...gatheringResearch(researchPlan([researchBranch(1)], "balanced")),
    revision: 1,
  };
  await port.commit(start, null);
  const model = longHypothesisModel(kinds);
  const runner: BranchRunner = {
    path: "main",
    run: async (work) => ({
      text: `[${token(1)}] `.padEnd(work.kind === "test" ? 6_000 : 40, cjk(1)),
      citationTokens: [token(1)],
      partial: false,
    }),
    usage: () => ({ modelRounds: 1, searches: 1, evidenceItems: 0 }),
  };
  const committed: ResearchState[] = [];
  let id = 0;
  const createId = (prefix: string) => `${prefix}-${(id += 1)}`;
  const turn = (observation?: SuppliedObservation) => {
    const view = port.read();
    if (view.status !== "ready") throw new Error("unreadable");
    return runResearch(view.active!, {
      port,
      runner,
      synthesis: new ReportSynthesisService({ chatModel: model, model: "model", chatOptions: {} }),
      labels: ENGLISH_RESEARCH_LABELS,
      createDiscovery: (options) =>
        new ResearchDiscoveryService({
          chatModel: model,
          model: "model",
          chatOptions: {},
          createId,
          now: () => "2026-01-01T01:00:00.000Z",
          ...options,
        }),
      resolveEvidence: (ids) =>
        ids.map((entry) => retrieved(entry, markdownSource("Notes/tides.md"), "Tides.")),
      ...(observation ? { observation } : {}),
      now: () => new Date("2026-01-01T01:00:00.000Z"),
      setTimer: () => () => undefined,
      createId,
      onState: (next) => committed.push(next),
      onStatus: () => undefined,
    });
  };
  return { turn, committed };
}

describe("deep research section size", () => {
  it("commits an oversized plan with shortened findings and keeps committing as it continues", async () => {
    const state = createIdleSessionState("session-1", {
      chatModelProfileId: "profile",
      searchMode: "indexOnly",
    });
    const research = new ChatResearchState({
      state,
      persist: async () => undefined,
      persistLater: () => undefined,
    });
    const full = oversizedResearch();

    await research.commit(full, null);
    const stored = research.read();
    await research.commit({ ...full, revision: 2 }, 1);
    const resumed = research.read();
    if (stored.status !== "ready" || resumed.status !== "ready") throw new Error("unreadable");
    await research.commit({ ...resumed.active!, revision: 3 }, 2);

    const findings = stored.active!.executions.map((execution) => execution.finding!);
    expect(sectionBytes(state.deepResearch)).toBeLessThanOrEqual(MAX_RESEARCH_SECTION_BYTES);
    expect(stored.active!.plan).toEqual(full.plan);
    expect(findings.map((finding) => [finding.text.length, finding.omittedChars])).toEqual(
      Array(10).fill([12_000, 4_383]),
    );
    expect(findings.some((finding) => finding.omittedClaims! > 0)).toBe(true);
    expect(resumed.active!.executions).toEqual(stored.active!.executions);
    expect(research.read()).toMatchObject({
      active: { revision: 3, executions: stored.active!.executions },
    });
  });

  it("cuts the test findings of a discovery evenly when the committed tests pass its byte cap", async () => {
    const chat = await discoveringChat(Array(8).fill("literature-check"));

    const result = await chat.turn();

    const barrier = chat.committed.find(
      (entry) =>
        entry.discovery?.executions.filter((test) => test.state === "completed").length === 8,
    )!.discovery!;
    const findings = barrier.executions.map((test) => test.finding!);
    const kept = findings[0]!.text.length;
    expect(findings.map((finding) => [finding.text.length, finding.omittedChars])).toEqual(
      Array(8).fill([kept, 6_000 - kept]),
    );
    expect(findings[0]!.citationTokens).toEqual([token(1)]);
    expect(MAX_DISCOVERY_BYTES - sectionBytes(barrier)).toBeLessThan(8 * 3);
    expect(result.state.phase).toBe("completed");
  });

  it("fits a user observation of a resumed turn into a discovery at its byte cap", async () => {
    const chat = await discoveringChat([
      ...Array(7).fill("literature-check"),
      "supplied-observation",
    ]);
    const paused = await chat.turn();
    const testId = paused.state.pending!.subjectId!;
    const before = paused.state.discovery!.executions[0]!.finding!.text.length;

    const resumed = await chat.turn({ testId, text: cjk(600) });

    const { observations, executions } = resumed.state.discovery!;
    expect(observations.at(-1)).toMatchObject({ producer: "user", testId, quote: cjk(300) });
    const finding = executions[0]!.finding!;
    expect(finding.text.length).toBeLessThan(before);
    expect(finding.omittedChars).toBe(6_000 - finding.text.length);
  });
});
