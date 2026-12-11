import { ChatResearchState } from "@application/use-cases/chat/ChatResearchState";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import {
  MAX_BRANCH_FINDING_BYTES,
  MAX_RESEARCH_SECTION_BYTES,
  MAX_REPORT_DRAFT_CHARS,
  fitResearchSection,
  nextResearchSection,
  startResearchState,
  type BranchClaim,
  type BranchExecution,
  type BranchFinding,
  type DeepResearchSection,
  type ResearchState,
} from "@core/research/deepResearch";
import { pendingResearch } from "../support/deepResearch";

const token = (index: number) => `source-${index}:revision-1`;
const sectionBytes = (section: unknown) => new TextEncoder().encode(JSON.stringify(section)).length;

function claims(count: number, length: number, source: string): BranchClaim[] {
  return Array.from({ length: count }, (_, index) => ({
    text: `${index}`.padEnd(length, "c"),
    citationTokens: [source],
    quote: "q".repeat(length),
    quoteTokens: [source],
  }));
}

function found(workId: string, finding: Partial<BranchFinding>): BranchExecution {
  return {
    workId,
    branchId: "branch-1",
    state: "completed",
    path: "main",
    attempts: 0,
    terminalReason: null,
    finding: { text: "", citationTokens: [], partial: false, ...finding },
  };
}

/** Builds a section whose research, padded in its question, is exactly `excess` bytes over the cap. */
function overCapBy(
  excess: number,
  executions: readonly BranchExecution[],
  tests: readonly BranchExecution[],
  followUps: readonly BranchExecution[] = [],
): DeepResearchSection {
  const active: ResearchState = {
    ...startResearchState("research-1", "", "2026-01-01T00:00:00.000Z"),
    executions,
    discovery: {
      hypotheses: [],
      tests: [],
      observations: [],
      cycles: [],
      notes: [],
      executions: tests,
      omissions: [],
    },
    verification: {
      claims: [],
      assessments: [],
      coverage: [],
      verifiedWorks: [],
      followUps,
      followUpsUsed: 0,
    },
  };
  const room =
    MAX_RESEARCH_SECTION_BYTES + excess - sectionBytes({ schema: 1, active, history: [] });
  return { schema: 1, active: { ...active, question: "q".repeat(room) }, history: [] };
}

function oldHistory(): DeepResearchSection["history"] {
  return Array.from({ length: 10 }, (_, index) => ({
    researchId: `research-old-${index}`,
    question: "h".repeat(20_000),
    phase: "completed",
    terminalReason: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    report: null,
  }));
}

function port() {
  const state = createIdleSessionState("session-1", {
    chatModelProfileId: "profile",
    searchMode: "indexOnly",
  });
  const research = new ChatResearchState({
    state,
    persist: async () => undefined,
    persistLater: () => undefined,
  });
  return { state, research };
}

describe("chat research state port", () => {
  it("advances the last current plan reference when a failed regeneration leaves a revision gap", async () => {
    const { state, research } = port();
    const plan = pendingResearch();
    const active = { ...plan, revision: plan.revision + 1 };
    state.deepResearch = { status: "ready", section: nextResearchSection(null, active) };
    state.messages = [plan.revision, plan.revision, plan.revision - 1, active.revision + 1].map(
      (revision) => ({
        role: "assistant",
        content: "Research plan",
        createdAt: active.updatedAt,
        research: { researchId: active.researchId, artifact: "plan", revision },
      }),
    );

    await research.editPlan(
      {
        researchId: active.researchId,
        decisionId: active.pending!.decisionId,
        expectedRevision: active.revision,
        branches: [{ branchId: active.plan!.branches[0]!.branchId, task: "Measure the tides" }],
      },
      { now: active.updatedAt, nextDecisionId: "decision-edit" },
    );

    expect(state.messages.map(({ research }) => research?.revision)).toEqual([
      plan.revision,
      active.revision + 1,
      plan.revision - 1,
      active.revision + 1,
    ]);
  });

  it("refuses a commit whose expected revision is stale", async () => {
    const { research } = port();
    const planning = startResearchState("research-1", "Q", "2026-01-01T00:00:00.000Z");
    await research.commit(planning, null);
    await expect(research.commit(planning, 0)).rejects.toMatchObject({
      details: { reason: "research-revision-conflict" },
    });
  });

  it("refuses a section over 2 MB and keeps the committed one", async () => {
    const { state, research } = port();
    const planning = startResearchState("research-1", "Q", "2026-01-01T00:00:00.000Z");
    await research.commit(planning, null);
    const huge = { ...planning, revision: 2, question: "q".repeat(20_000) };
    const plan = pendingResearch().plan!;
    const branches = Array.from({ length: 600 }, () => ({
      ...plan.branches[0]!,
      task: "t".repeat(4000),
    }));
    const oversized = { ...huge, plan: { ...plan, branches } };
    await expect(research.commit(oversized, 1)).rejects.toMatchObject({
      message: "The research state is larger than 2 MB and was not saved.",
      details: { reason: "research-section-too-large" },
    });
    expect(research.read()).toMatchObject({ status: "ready", active: planning });
    expect(state.deepResearch?.status).toBe("ready");
  });

  it("drops the oldest history entries of an oversized section until it fits", () => {
    const planning = startResearchState("research-1", "Q", "2026-01-01T00:00:00.000Z");
    const active = { ...planning, question: "q".repeat(MAX_RESEARCH_SECTION_BYTES - 70_000) };
    const history = oldHistory();

    const fitted = fitResearchSection({ schema: 1, active, history });
    expect(fitted?.active).toBe(active);
    expect(fitted?.history.map((entry) => entry.researchId)).toEqual([
      "research-old-0",
      "research-old-1",
      "research-old-2",
    ]);
  });

  it("drops history first, then cuts the longest texts to one length and leaves claims and small findings", () => {
    const [cut, kept, quoted] = [token(1), token(2), token(3)];
    const executions = [
      found("w-1", {
        text: `[${kept}] `.padEnd(19_970, "a") + ` [${cut}]`,
        citationTokens: [kept, cut, quoted],
        claims: claims(2, 100, quoted),
      }),
    ];
    const followUps = [found("w-2", { text: "b".repeat(14_000), omittedChars: 7 })];
    const tests = [found("t-1", { text: "t".repeat(6_000) })];
    const history = oldHistory().slice(0, 1);

    const slight = fitResearchSection({
      ...overCapBy(4_000, executions, tests, followUps),
      history,
    })!;
    const deep = fitResearchSection(overCapBy(9_000, executions, tests, followUps))!;

    expect(slight.history).toEqual([]);
    expect(slight.active!.verification!.followUps[0]!.finding).toBe(followUps[0]!.finding);
    expect(sectionBytes(slight)).toBeLessThanOrEqual(MAX_RESEARCH_SECTION_BYTES);
    expect(sectionBytes(slight)).toBeGreaterThan(MAX_RESEARCH_SECTION_BYTES - 100);
    const first = deep.active!.executions[0]!.finding;
    const second = deep.active!.verification!.followUps[0]!.finding;
    const length = first!.text.length;
    expect(second!.text).toHaveLength(length);
    expect(first!.citationTokens).toEqual([kept, quoted]);
    expect(first!.claims).toEqual(executions[0]!.finding!.claims);
    expect([first!.omittedChars, second!.omittedChars]).toEqual([
      executions[0]!.finding!.text.length - length,
      14_007 - length,
    ]);
    expect(deep.active!.discovery!.executions[0]).toBe(tests[0]);
  });

  it("drops claims from the largest lists once texts are short, then cuts further, or gives up", () => {
    const executions = [
      found("w-1", {
        text: "a".repeat(13_000),
        citationTokens: [token(1)],
        claims: claims(3, 300, token(1)),
      }),
      found("w-2", { text: "`".repeat(13_000), claims: claims(2, 100, token(2)) }),
    ];
    const tests = [found("t-1", { text: "t".repeat(6_000) })];
    const shortened = (excess: number) => fitResearchSection(overCapBy(excess, executions, tests));
    const findings = (excess: number) =>
      shortened(excess)!.active!.executions.map((execution) => execution.finding!);

    const [first, second] = findings(2_500);
    expect([first!.text.length, second!.text.length]).toEqual([12_000, 12_000]);
    expect(first!.claims).toEqual(executions[0]!.finding!.claims!.slice(0, 2));
    expect(first!.omittedClaims).toBe(1);
    expect(second!.claims).toHaveLength(2);

    const emptied = shortened(12_000)!.active!;
    const bare = emptied.executions.map((execution) => execution.finding!);
    expect(bare.map((finding) => [finding.claims, finding.omittedClaims])).toEqual([
      [undefined, 3],
      [undefined, 2],
    ]);
    expect(bare[0]!.citationTokens).toEqual([]);
    expect(bare[0]!.text.length).toBeLessThan(12_000);
    expect(bare[0]!.text.length).toBeGreaterThan(6_000);
    expect(emptied.discovery!.executions[0]).toBe(tests[0]);
    const deeper = shortened(20_000)!.active!;
    const tested = deeper.discovery!.executions[0]!.finding!;
    expect(tested.text).toHaveLength(deeper.executions[0]!.finding!.text.length);
    expect(tested.omittedChars).toBe(6_000 - tested.text.length);
    expect(shortened(40_000)).toBeNull();
  });

  it("fits findings around a report draft at its bound and never shortens the draft", () => {
    const draft = "\u6f6e".repeat(MAX_REPORT_DRAFT_CHARS);
    const draftBytes = sectionBytes(draft);
    const length = Math.ceil((MAX_RESEARCH_SECTION_BYTES * 1.5 - draftBytes) / 48);
    const executions = Array.from({ length: 24 }, (_, index) =>
      found(`w-${index}`, { text: "\u044f".repeat(length) }),
    );
    const active: ResearchState = {
      ...startResearchState("research-1", "", "2026-01-01T00:00:00.000Z"),
      executions,
      reportReview: { draft, concise: false, cut: false, rounds: [], done: false },
    };

    const fitted = fitResearchSection({ schema: 1, active, history: [] })!;

    expect(fitted.active!.reportReview!.draft).toBe(draft);
    const lengths = new Set(
      fitted.active!.executions.map((execution) => execution.finding!.text.length),
    );
    expect([...lengths]).toHaveLength(1);
    expect([...lengths][0]).toBeGreaterThanOrEqual(12_000);
    expect([...lengths][0]).toBeLessThan(length);
    expect(sectionBytes(fitted)).toBeLessThanOrEqual(MAX_RESEARCH_SECTION_BYTES);
  });

  it("keeps 24 findings at their stored bound and a draft at its bound whole", () => {
    const draft = "\u6f6e".repeat(MAX_REPORT_DRAFT_CHARS);
    const text = "\u6f6e".repeat(Math.floor((MAX_BRANCH_FINDING_BYTES - 2) / 3));
    const active: ResearchState = {
      ...startResearchState("research-1", "", "2026-01-01T00:00:00.000Z"),
      executions: Array.from({ length: 24 }, (_, index) => found(`w-${index}`, { text })),
      reportReview: { draft, concise: false, cut: false, rounds: [], done: false },
    };
    const section: DeepResearchSection = { schema: 1, active, history: [] };

    expect(sectionBytes(section)).toBeGreaterThan(1024 * 1024);
    expect(fitResearchSection(section)!.active).toBe(active);
  });
});
