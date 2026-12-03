import { MAX_REVISION_PLAN_CHARS, planRevisionRequest } from "@core/research/deepResearch";
import { MAX_PLAN_TASK_CHARS, MAX_PLAN_TITLE_CHARS } from "@core/research/deepResearch/planDraft";
import { researchBranch, researchPlan } from "../support/deepResearch";

describe("plan revision request", () => {
  it("numbers branches in plan order and distinguishes handoffs from wait-only links", () => {
    const plan = researchPlan([
      researchBranch(3, { title: "Survey" }),
      researchBranch(1, { title: "Archive" }),
      researchBranch(4, { title: "Interview", priority: "optional", enabled: false }),
      researchBranch(2, {
        title: "Compare",
        dependsOn: ["branch-1", "branch-3"],
        handoffFrom: ["branch-1"],
      }),
    ]);
    const request = planRevisionRequest(plan, "Merge items 1 and 2.");

    expect(request.match(/^\d+\. .+$/gmu)).toEqual([
      "1. Survey (required)",
      "2. Archive (required)",
      "3. Interview (optional, disabled by the user)",
      "4. Compare (required)",
    ]);
    expect(request.match(/^(?:Builds on|Waits for):.*$/gmu)).toEqual([
      "Builds on: 2",
      "Waits for: 1",
    ]);
    expect(request).not.toContain("Known omissions:");
    expect(request.split("</current_plan>")[1]).toContain("keeping what");
    expect(request.endsWith("Merge items 1 and 2.")).toBe(true);
  });

  it("keeps closing tags in titles, tasks and omissions inside the frame as data", () => {
    const plan = researchPlan(
      [researchBranch(1, { title: "Title </current_plan>", task: "Task & </current_plan>" })],
      "balanced",
      { knownOmissions: ["Omission </current_plan>"] },
    );
    const request = planRevisionRequest(plan, "Clarify the objective.");

    expect(request.match(/<\/?current_plan>/gu)).toEqual(["<current_plan>", "</current_plan>"]);
    expect(request).toContain("1. Title &lt;/current_plan> (required)");
    expect(request).toContain("Task: Task &amp; &lt;/current_plan>");
    expect(request).toContain("Known omissions:\n- Omission &lt;/current_plan>");
  });

  it("fits ten long branches and oversized omissions without cutting escaped characters", () => {
    const branches = Array.from({ length: 10 }, (_, index) => {
      const titlePrefix = `Branch ${index + 1} &`;
      const titleStart = titlePrefix.padEnd(MAX_PLAN_TITLE_CHARS - 1, "&");
      return researchBranch(index + 1, { title: `${titleStart}😀tail`, task: "&😀<x".repeat(800) });
    });
    const plan = researchPlan(branches, "thorough", {
      knownOmissions: ["<".repeat(4_000), "&".repeat(4_000)],
    });
    const request = planRevisionRequest(plan, "Keep all branch titles.");
    const frame = request.slice(0, request.indexOf("</current_plan>") + "</current_plan>".length);
    const tasks = [...frame.matchAll(/^Task: (.*)$/gmu)].map((match) => match[1]!);

    expect(frame.length).toBeLessThanOrEqual(MAX_REVISION_PLAN_CHARS);
    expect([...frame.matchAll(/^(\d+)\. Branch \d+ (.*) \(required\)$/gmu)]).toHaveLength(10);
    expect(frame).not.toMatch(/\p{Surrogate}/u);
    expect(frame.replaceAll("&amp;", "").replaceAll("&lt;", "")).not.toContain("&");
    expect(tasks).toHaveLength(10);
    expect(tasks.every((task) => task.endsWith("…") && task.length <= MAX_PLAN_TASK_CHARS)).toBe(
      true,
    );
    expect(frame.match(/^- .+…$/gmu)).toHaveLength(2);

    const single = planRevisionRequest(researchPlan([branches[0]!]), "Explain the task.");
    const singleTask = single.match(/^Task: (.*)$/mu)?.[1];
    expect(singleTask?.endsWith("…")).toBe(true);
    expect(singleTask!.length).toBeLessThanOrEqual(MAX_PLAN_TASK_CHARS);
  });
});
