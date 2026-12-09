import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import type { RunFlow } from "@apps/obsidian/ui/diagnostics/report/types";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { flowNodes } from "@apps/obsidian/ui/diagnostics/view/chat/turn";
import { finishedRun } from "../support/chatReport";
import { minimalDiagnostics } from "../support/diagnosticReport";

const drawn = (flow: RunFlow) => emitHtml(flowNodes(flow));

describe("buildRunFlow", () => {
  it("builds a finished run once per object and rebuilds a run in progress after it changes", () => {
    const finished = finishedRun();
    expect(buildRunFlow(finished)).toBe(buildRunFlow(finished));

    const live = minimalDiagnostics({ question: "Draft" });
    const draft = buildRunFlow(live);
    live.question = "Final";
    live.run = finishedRun().run;
    const done = buildRunFlow(live);

    expect(done).not.toBe(draft);
    expect(done.question).toBe("Final");
    expect(done.stats.status).toBe("completed");
    expect(buildRunFlow(live)).toBe(done);
  });

  it("keeps the round-1 text variant and the elided variant of one finished run apart", () => {
    const saved = finishedRun(
      {},
      {
        executionStrategy: "thinking",
        thinking: {
          policyReason: "thinking-eligible",
          requiredTools: [],
          satisfiedTools: [],
          repairedTools: [],
          rounds: 2,
          phases: ["bootstrap", "research"],
          totalCalls: 0,
          duplicateCalls: 0,
          duplicatedCost: false,
          promptDeltas: [
            {
              round: 1,
              toolChoice: "auto",
              messages: [{ role: "user", chars: 9, content: "ROUND-ONE" }],
            },
          ],
        },
      },
    );

    const elided = buildRunFlow(saved, { elideRoundOne: true });
    const plain = buildRunFlow(saved);

    expect(buildRunFlow(saved, { elideRoundOne: true })).toBe(elided);
    expect(buildRunFlow(saved)).toBe(plain);
    expect(drawn(plain).split("ROUND-ONE")).toHaveLength(2);
    expect(drawn(elided)).not.toContain("ROUND-ONE");
    expect(elided.prompt).toEqual(plain.prompt);
    expect(saved.thinking?.promptDeltas?.[0].messages[0].content).toBe("ROUND-ONE");
  });
});
