import { ChatResearchState } from "@application/use-cases/chat/ChatResearchState";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { MAX_RESEARCH_SECTION_BYTES, type ResearchState } from "@core/research/deepResearch";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";

const token = (index: number) => `source-${index}:revision-1`;
const cjk = (length: number) => "\u6f6e".repeat(length);
const sectionBytes = (section: unknown) => new TextEncoder().encode(JSON.stringify(section)).length;

/** Builds a thorough plan of twelve generated and twelve review branches with long CJK objectives, every finding at its stored bound and holding eight claims. */
function oversizedResearch(): ResearchState {
  const objectives = Array.from({ length: 12 }, (_, index) => `${index}`.padEnd(2_000, cjk(1)));
  const start = gatheringResearch(
    researchPlan(
      Array.from({ length: 24 }, (_, index) =>
        researchBranch(index + 1, {
          task: cjk(666),
          objectives: index < 12 ? objectives : [],
          ...(index < 12 ? {} : { origin: "review" }),
        }),
      ),
      "thorough",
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
    expect(state.deepResearch).toMatchObject({ status: "ready" });
    const section = state.deepResearch!.status === "ready" ? state.deepResearch!.section : null;
    expect(sectionBytes(section)).toBeLessThanOrEqual(MAX_RESEARCH_SECTION_BYTES);
    expect(stored.active!.plan).toEqual(full.plan);
    expect(findings.map((finding) => [finding.text.length, finding.omittedChars])).toEqual(
      Array(24).fill([12_000, 4_383]),
    );
    expect(findings.some((finding) => finding.omittedClaims! > 0)).toBe(true);
    expect(resumed.active!.executions).toEqual(stored.active!.executions);
    expect(research.read()).toMatchObject({
      active: { revision: 3, executions: stored.active!.executions },
    });
  });
});
