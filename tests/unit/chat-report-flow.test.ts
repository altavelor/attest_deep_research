import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { finishedRun } from "../support/chatReport";
import { minimalDiagnostics } from "../support/diagnosticReport";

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
});
