import {
  DEEP_RESEARCH_SCHEMA,
  MAX_PLAN_LIST_ITEMS,
  applyDecision,
  applyPlanEdit,
  parsePlanDecisionPayload,
  parsePlanDraft,
  OUTLINE_RULE,
  planGenerationPrompt,
  presetLimits,
  validatePlan,
  validateResearchSection,
  initialPlanReview,
  type ResearchPlan,
  type ResearchState,
} from "@core/research/deepResearch";
import { pendingResearch, researchBranch, researchPlan } from "../support/deepResearch";

const CONTEXT = { now: "2026-01-02T00:00:00.000Z", nextDecisionId: "decision-2" };

function regenerate(state: ResearchState, regenerated: ResearchPlan | null) {
  return applyDecision(
    state,
    {
      researchId: state.researchId,
      decisionId: state.pending!.decisionId,
      expectedRevision: state.revision,
      payload: { action: "regenerate", instruction: null },
    },
    { ...CONTEXT, regenerated },
  );
}

describe("deep research plan validity", () => {
  it("rejects a dependency cycle", () => {
    const plan = researchPlan([
      researchBranch(1, { dependsOn: ["branch-2"] }),
      researchBranch(2, { dependsOn: ["branch-1"] }),
    ]);
    expect(validatePlan(plan)).toBe("Branch dependencies form a cycle.");
  });

  it("rejects a twenty-fifth branch", () => {
    const branches = Array.from({ length: 25 }, (_, index) =>
      researchBranch(index + 1, { enabled: index < 8 }),
    );
    expect(validatePlan(researchPlan(branches))).toBe("A plan needs between one and 24 branches.");
  });

  it("lets the user enable four branches beyond the preset but not a fifth", () => {
    const branches = Array.from({ length: 8 }, (_, index) => researchBranch(index + 1));
    expect(validatePlan(researchPlan(branches, "conservative"))).toBe(
      "A plan runs at most 7 enabled branches; disable or remove one.",
    );
    branches[7] = researchBranch(8, { enabled: false });
    expect(validatePlan(researchPlan(branches, "conservative"))).toBeNull();
  });

  it("rejects an enabled branch depending on a disabled one", () => {
    const plan = researchPlan([
      researchBranch(1, { enabled: false, priority: "optional" }),
      researchBranch(2, { dependsOn: ["branch-1"] }),
    ]);
    expect(validatePlan(plan)).toBe('Branch "Branch 2" depends on a disabled branch.');
  });
});

describe("deep research decisions", () => {
  it("rejects a stale revision and a foreign decision id", () => {
    const state = pendingResearch();
    const decision = {
      researchId: state.researchId,
      decisionId: "decision-1",
      expectedRevision: state.revision,
      payload: { action: "approve" },
    };
    const approved = applyDecision(state, decision, CONTEXT);
    if (!approved.ok) throw new Error(approved.message);
    expect(approved.state.plan?.approvedAt).toBe(CONTEXT.now);
    expect(approved.state.review).toEqual(initialPlanReview());
    expect(applyDecision(approved.state, decision, CONTEXT)).toMatchObject({
      ok: false,
      code: "research-stale-decision",
    });
    expect(applyDecision(state, { ...decision, decisionId: "decision-9" }, CONTEXT)).toMatchObject({
      ok: false,
      code: "research-stale-decision",
    });
  });

  it("clears the expected output only when the task changes", () => {
    const plan = researchPlan([
      researchBranch(1, { expectedOutput: "A table" }),
      researchBranch(2, { expectedOutput: "A summary" }),
    ]);
    const edited = applyPlanEdit(plan, {
      branches: [
        { branchId: "branch-1", task: "Examine a different dataset" },
        { branchId: "branch-2", title: "Renamed branch", task: plan.branches[1]!.task },
      ],
    });
    expect(edited.ok && edited.plan.branches.map((branch) => branch.expectedOutput)).toEqual([
      "",
      "A summary",
    ]);
  });

  it("removes a branch that others depend on and records its objective as omitted", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2, { objectives: [], dependsOn: ["branch-1"], handoffFrom: ["branch-1"] }),
      researchBranch(3, {
        objectives: [],
        dependsOn: ["branch-1", "branch-2"],
        handoffFrom: ["branch-1", "branch-2"],
      }),
      researchBranch(4, {
        enabled: false,
        objectives: [],
        dependsOn: ["branch-1"],
        handoffFrom: ["branch-1"],
      }),
    ]);
    const removed = applyPlanEdit(plan, { branches: [{ branchId: "branch-1", enabled: false }] });
    if (!removed.ok) throw new Error(removed.message);
    expect(
      Object.fromEntries(
        removed.plan.branches.map(({ branchId, dependsOn, handoffFrom }) => [
          branchId,
          { dependsOn, handoffFrom },
        ]),
      ),
    ).toEqual({
      "branch-1": { dependsOn: [], handoffFrom: undefined },
      "branch-2": { dependsOn: [], handoffFrom: undefined },
      "branch-3": { dependsOn: ["branch-2"], handoffFrom: ["branch-2"] },
      "branch-4": { dependsOn: ["branch-1"], handoffFrom: ["branch-1"] },
    });
    expect(removed.plan.knownOmissions).toEqual(["Objective"]);
    const restored = applyPlanEdit(removed.plan, {
      branches: [{ branchId: "branch-1", enabled: true }],
    });
    expect(restored.ok && restored.plan.knownOmissions).toEqual([]);
  });

  it("removes, reprioritises, adds and saves branches in stage order in one edit", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2, { dependsOn: ["branch-1"], handoffFrom: ["branch-1"] }),
      researchBranch(3, { sourceScope: "webOnly" }),
    ]);
    const edit = {
      removed: ["branch-1"],
      branches: [
        {
          branchId: "branch-3",
          priority: "optional" as const,
          dependsOn: ["branch-2", "branch-2", "branch-1", "branch-4"],
          handoffFrom: ["branch-2", "branch-9"],
        },
      ],
      added: [
        {
          title: " Costs ",
          task: "Compare costs",
          dependsOn: ["branch-3", "branch-4"],
          handoffFrom: ["branch-3", "branch-4"],
        },
        { title: "Risks", task: "List risks" },
      ],
      order: ["branch-3", 1, 0, "branch-2"],
    };
    const edited = applyPlanEdit(plan, edit);
    if (!edited.ok) throw new Error(edited.message);
    expect(edited.plan.branches.map((branch) => branch.branchId)).toEqual([
      "branch-5",
      "branch-2",
      "branch-3",
      "branch-4",
    ]);
    expect(edited.plan.branches[2]).toMatchObject({
      priority: "optional",
      dependsOn: ["branch-2"],
      handoffFrom: ["branch-2"],
    });
    expect(edited.plan.branches[3]).toEqual({
      branchId: "branch-4",
      title: "Costs",
      task: "Compare costs",
      expectedOutput: "",
      priority: "optional",
      enabled: true,
      objectives: [],
      sourceScope: "indexAndWeb",
      dependsOn: ["branch-3"],
      handoffFrom: ["branch-3"],
    });
    expect(edited.plan.branches.slice(0, 2).map((branch) => branch.dependsOn)).toEqual([[], []]);
    expect(edited.plan.branches[1]).not.toHaveProperty("handoffFrom");
    const stored = (plan: unknown) =>
      validateResearchSection({ schema: 1, active: pendingResearch(plan as never), history: [] });
    expect(stored(edited.plan)).toMatchObject({ value: { active: { plan: edited.plan } } });
    expect(
      stored({ ...plan, branches: [{ ...plan.branches[0], handoffFrom: "branch-2" }] }).ok,
    ).toBe(false);
    const unlinked = applyPlanEdit(plan, { branches: [{ branchId: "branch-2", dependsOn: [] }] });
    if (!unlinked.ok) throw new Error(unlinked.message);
    expect(unlinked.plan.branches[1]).not.toHaveProperty("handoffFrom");
    expect(
      applyPlanEdit(plan, {
        branches: [{ branchId: "branch-2", dependsOn: [], handoffFrom: ["branch-1"] }],
      }),
    ).toMatchObject({
      ok: false,
      message: 'Branch "Branch 2" receives results from a branch it does not wait for.',
    });
    expect(
      applyPlanEdit(plan, { branches: [{ branchId: "branch-1", dependsOn: ["branch-2"] }] }),
    ).toMatchObject({ ok: false, message: "Branch dependencies form a cycle." });
    expect(applyPlanEdit(plan, { ...edit, order: ["branch-3", 0, 0, 1] })).toMatchObject({
      ok: false,
      message: "The edit order does not match the branches.",
    });
    expect(applyPlanEdit(plan, { added: [{ title: "Costs", task: " " }] })).toMatchObject({
      ok: false,
      message: "Every branch needs a title and a task.",
    });
  });

  it("keeps a failed regeneration's plan and accepts new plans at the stored counter cap", () => {
    const start = pendingResearch();
    const second = regenerate(start, researchPlan());
    if (!second.ok) throw new Error(second.message);
    expect(second.state.plan?.generationsUsed).toBe(2);

    const failed = regenerate(second.state, null);
    if (!failed.ok) throw new Error(failed.message);
    expect(failed.state).toMatchObject({
      revision: second.state.revision + 1,
      plan: { ...second.state.plan, generationsUsed: 3 },
    });

    const candidate = researchPlan([researchBranch(1, { title: "New branch" })], "thorough", {
      planId: "new-plan",
    });
    const fourth = regenerate(failed.state, candidate);
    if (!fourth.ok) throw new Error(fourth.message);
    const plan = fourth.state.plan!;
    expect(plan).toMatchObject({
      planId: start.plan!.planId,
      revision: failed.state.plan!.revision + 1,
      branches: candidate.branches,
      generationsUsed: 3,
    });
    expect(
      validateResearchSection({
        schema: DEEP_RESEARCH_SCHEMA,
        active: fourth.state,
        history: [],
      }),
    ).toMatchObject({
      ok: true,
      value: { active: { plan } },
    });
    expect(validatePlan({ ...plan, generationsUsed: 4 })).toBe(
      "The plan used more generations than allowed.",
    );
  });
});

describe("deep research untrusted plan input", () => {
  const draftContext = {
    planId: "plan-1",
    preset: "balanced" as const,
    chatScope: "indexOnly" as const,
    generationsUsed: 1,
  };

  it("keeps host scope, limits and identifiers and bounds the text of a model plan", () => {
    const reply = JSON.stringify({
      objectives: ["Goal"],
      limits: { searchesTotal: 999 },
      branches: [
        {
          branchId: "evil",
          title: "T".repeat(500),
          task: "Do",
          sourceScope: "webOnly",
          objectives: [1],
          limits: {},
        },
      ],
    });
    const parsed = parsePlanDraft(reply, draftContext);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.value.limits).toEqual(presetLimits("balanced"));
    expect(parsed.value.branches[0]).toMatchObject({
      branchId: "branch-1",
      sourceScope: "indexOnly",
    });
    expect(parsed.value.branches[0]!.title).toHaveLength(200);
  });

  it("keeps dependency and handoff identifiers when saving a generated plan in stage order", () => {
    const rows: [Record<string, unknown>, string[] | undefined][] = [
      [{ buildsOn: [1, 2] }, undefined],
      [{ buildsOn: [1] }, ["branch-1"]],
      [{ dependsOn: [1] }, undefined],
      [{ buildsOn: [4, 5, 99, 0, -1, 1.5, "2", 3, 3] }, ["branch-3"]],
      [{ buildsOn: [1, 1, 2, 3, 4] }, ["branch-1", "branch-2", "branch-3"]],
      [{ buildsOn: 1 }, undefined],
    ];
    const branches = rows.map(([links]) => ({ title: "T", task: "Do", objectives: [1], ...links }));
    const parsed = parsePlanDraft(JSON.stringify({ objectives: ["Goal"], branches }), draftContext);
    if (!parsed.ok) throw new Error(parsed.message);

    expect(
      parsed.value.branches.map(({ branchId, dependsOn, handoffFrom }) => [
        branchId,
        dependsOn,
        handoffFrom,
      ]),
    ).toEqual(
      [1, 3, 6, 2, 4, 5].map((number) => {
        const linked = rows[number - 1]![1];
        return [`branch-${number}`, linked ?? [], linked];
      }),
    );
    const prompt = planGenerationPrompt(3);
    expect(prompt).toContain('"buildsOn": number[]');
    expect(prompt).not.toContain("dependsOn");
    expect(prompt).toMatch(
      /refer to another branch by its title.*never by its number or position/iu,
    );
    expect(prompt).toMatch(/objectives every distinct thing.*cause, comparison and consequence/iu);
    expect(prompt).toMatch(/Assign every objective to a branch.*knownOmissions/u);
    expect(prompt).toMatch(/latest data.*current year/iu);
    expect(prompt).toContain(OUTLINE_RULE);
  });

  it("appends uncovered objectives once, in order and within the omission limit", () => {
    const existing = [
      "Omitted by the model",
      ...Array.from({ length: MAX_PLAN_LIST_ITEMS - 2 }, (_, index) => `Other gap ${index}`),
    ];
    const reply = JSON.stringify({
      objectives: ["Assigned", "Omitted by the model", "Uncovered", "Beyond the limit"],
      knownOmissions: ["Assigned", ...existing],
      branches: [{ title: "T", task: "Do", objectives: [1] }],
    });
    const parsed = parsePlanDraft(reply, draftContext);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.value.knownOmissions).toEqual([...existing, "Uncovered"]);
  });

  it("rejects a generated plan above the preset branch count", () => {
    const branches = Array.from({ length: 7 }, () => ({ title: "T", task: "Do", objectives: [1] }));
    const reply = JSON.stringify({ objectives: ["Goal"], branches });
    expect(parsePlanDraft(reply, draftContext)).toEqual({
      ok: false,
      message: "A generated plan has at most 6 branches.",
    });
  });

  it("resolves objective positions against the list the model sent", () => {
    const reply = JSON.stringify({
      objectives: ["", "First", "First", "Second"],
      branches: [{ title: "T", task: "Do", objectives: [4] }],
    });
    const parsed = parsePlanDraft(reply, draftContext);
    expect(parsed.ok && parsed.value.branches[0]!.objectives).toEqual(["Second"]);
  });

  it("rejects malformed decision payloads and ignores extra fields", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `branch-${index}`);
    for (const payload of [
      { action: "launch" },
      { action: "edit", edit: { branches: [{ branchId: "branch-1", enabled: "yes" }] } },
      { action: "edit", edit: { added: [{ title: 1, task: "Do" }] } },
      { action: "edit", edit: { branches: [{ branchId: "branch-1", priority: "high" }] } },
      { action: "edit", edit: { order: [-1] } },
      { action: "edit", edit: { branches: [{ branchId: "branch-1", dependsOn: "branch-2" }] } },
      { action: "edit", edit: { branches: [{ branchId: "branch-1", dependsOn: ["no id"] }] } },
      { action: "edit", edit: { added: [{ title: "A", task: "Do", dependsOn: ids(25) }] } },
      { action: "edit", edit: { branches: [{ branchId: "branch-1", handoffFrom: "branch-2" }] } },
      { action: "edit", edit: { added: [{ title: "A", task: "Do", handoffFrom: ids(25) }] } },
      { action: "regenerate", instruction: "x".repeat(4001) },
    ]) {
      expect(parsePlanDecisionPayload(payload), JSON.stringify(payload).slice(0, 40)).toBeNull();
    }
    expect(
      parsePlanDecisionPayload({
        action: "edit",
        limits: { searchesTotal: 999 },
        edit: {
          branches: [
            {
              branchId: "branch-1",
              enabled: false,
              dependsOn: ids(24),
              handoffFrom: ids(24),
              limits: {},
            },
          ],
          added: [{ title: "A", task: "Do", dependsOn: ["branch-1"], handoffFrom: [], limits: {} }],
        },
      }),
    ).toEqual({
      action: "edit",
      edit: {
        branches: [
          { branchId: "branch-1", enabled: false, dependsOn: ids(24), handoffFrom: ids(24) },
        ],
        added: [{ title: "A", task: "Do", dependsOn: ["branch-1"], handoffFrom: [] }],
      },
    });
    expect(applyPlanEdit(researchPlan(), { branches: [{ branchId: "branch-9" }] })).toEqual({
      ok: false,
      code: "research-invalid-plan",
      message: "The edit names an unknown branch.",
    });
  });
});
