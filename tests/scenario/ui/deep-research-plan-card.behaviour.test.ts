// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import type { ResearchPlanMode } from "@core/research/deepResearch";
import {
  disposeChatTranscript,
  patchActiveAssistantMessage,
  renderChatTranscript,
} from "@apps/obsidian/ui/chat/ChatTranscript";
import {
  renderResearchCard,
  type ResearchCardContext,
} from "@apps/obsidian/ui/chat/deep-research/researchPlanCard";
import type { PlanViewState } from "@apps/obsidian/ui/chat/deep-research/researchPlanViewState";
import { tickStageClocks } from "@apps/obsidian/ui/chat/deep-research/researchStageProgress";
import {
  installObsidianDomHelpers,
  installResizeObserverMock,
  resetDom,
} from "../../support/domHarness";
import {
  collectedResearch,
  gatheringResearch,
  pendingResearch,
  proposingResearch,
  reportRemark,
  researchBranch,
  researchPlan,
  reviewableResearch,
  storedResearch,
} from "../../support/deepResearch";
import { settle } from "../../support/async";
import { markdownSource, retrieved } from "../../support/factories";
import { transcriptOptions } from "../../support/transcriptOptions";
import {
  applyPlanEdit,
  initialExecutions,
  startResearchState,
  type ResearchActivity,
  type ResearchState,
} from "@core/research/deepResearch";
import { planReviewControls } from "../../support/researchCards";

const t = createTranslator("en").t;

function sixBranchResearch(): ResearchState {
  return pendingResearch(
    researchPlan([
      researchBranch(1),
      researchBranch(2),
      researchBranch(3),
      researchBranch(4, { priority: "optional", enabled: false }),
      researchBranch(5, {
        dependsOn: ["branch-1", "branch-2", "branch-3"],
        handoffFrom: ["branch-1", "branch-2", "branch-3"],
      }),
      researchBranch(6, {
        dependsOn: ["branch-1", "branch-2", "branch-5"],
        handoffFrom: ["branch-5", "branch-5"],
      }),
    ]),
  );
}

function stageTranscript(state: ResearchState, patch: Partial<ResearchCardContext> = {}) {
  return {
    ...transcriptOptions(
      {
        messages: [
          {
            role: "assistant",
            content: "",
            createdAt: state.updatedAt,
            research: { researchId: state.researchId, artifact: "plan", revision: state.revision },
          },
        ],
      },
      vi.fn(),
    ),
    research: {
      view: { status: "ready" as const, active: state, history: [] },
      t,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      onTurn: vi.fn(),
      ...patch,
    },
  };
}

function editorButton(parent: ParentNode, label: string): HTMLButtonElement {
  return [...parent.querySelectorAll("button")].find(
    (button) => button.textContent === label || button.getAttribute("aria-label") === label,
  )!;
}

function editableRow(host: ParentNode, id: string): HTMLLIElement {
  return host.querySelector<HTMLLIElement>(`[data-branch-id="${id}"]`)!;
}

function rowAction(row: HTMLElement, label: string): HTMLElement {
  const trigger = row.querySelector<HTMLButtonElement>("[aria-haspopup='menu']")!;
  trigger.focus();
  trigger.click();
  const menu = row.ownerDocument.querySelector(".attest-research-editor__menu")!;
  const item = [...menu.querySelectorAll<HTMLElement>(".menu-item")].find(
    (entry) => entry.textContent === label || entry.firstElementChild?.textContent === label,
  )!;
  expect(item).toBeDefined();
  return item;
}

function editedOrder(host: ParentNode): (string | undefined)[] {
  return [...host.querySelectorAll<HTMLElement>(".attest-research-editor__item")].map(
    (item) => item.dataset.branchId,
  );
}

function editorShortcut(target: HTMLElement, key: "ArrowUp" | "ArrowDown"): KeyboardEvent {
  target.focus();
  const event = new KeyboardEvent("keydown", {
    key,
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function planDrag(host: HTMLElement, from: number) {
  const row = editableRow(host, `branch-${from}`);
  const handle = editorButton(row, `Drag item ${from}`);
  const doc = host.ownerDocument;
  const first = editableRow(host, "branch-1");
  for (const [index, peer] of [1, 2, 3, 4]
    .map((id) => editableRow(host, `branch-${id}`))
    .entries()) {
    vi.spyOn(peer, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 50 * index - host.scrollTop, 300, 44),
    );
  }
  const hit = vi
    .spyOn(doc, "elementFromPoint")
    .mockImplementation((_, y) => (y < 200 ? first : editableRow(host, "branch-5")));
  const pointer = (type: string, y: number, pointerId = 1): void => {
    handle.dispatchEvent(
      new PointerEvent(type, {
        pointerId,
        pointerType: "touch",
        isPrimary: true,
        button: 0,
        clientX: 16,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  return { row, handle, pointer, hit };
}

function sourceCheckbox(row: HTMLElement, id: string): HTMLInputElement {
  return editorSource(row, id).querySelector<HTMLInputElement>("input[type=checkbox]")!;
}

function editorSource(row: HTMLElement, id: string): HTMLElement {
  return row.querySelector<HTMLElement>(
    `.attest-research-editor__source-option[data-source-id="${id}"]`,
  )!;
}

/**
 * Builds a gathering research paused on a proposal of two steps resting on the first, web-only
 * branch, the second also receiving from the index branch, and one cancellation.
 */
function proposedResearch(
  first: Partial<{
    title: string;
    task: string;
    expectedOutput: string;
    reason: string;
    claim: string;
    quote: string;
    sites: string[];
    mayCarryNotes: boolean;
  }> = {},
): ResearchState {
  const base = reviewableResearch([
    researchBranch(1, { sourceScope: "webOnly" }),
    researchBranch(2),
    researchBranch(3, { priority: "optional" }),
  ]);
  const step = (index: number, patch: typeof first, handoffFrom: string[]) => ({
    branch: researchBranch(index, {
      title: patch.title ?? "Check the wind",
      ...(patch.task ? { task: patch.task } : {}),
      expectedOutput: patch.expectedOutput ?? "",
      priority: "optional",
      origin: "review",
      sourceScope: handoffFrom.length > 1 ? "indexAndWeb" : "webOnly",
      dependsOn: handoffFrom,
      handoffFrom,
    }),
    reason: patch.reason ?? "Wind is missing",
    evidence: {
      branchId: "branch-1",
      claim: patch.claim ?? "The moon matters",
      quote: patch.quote ?? "The moon causes tides.",
      citationTokens: [],
      sites: patch.sites ?? [],
    },
    mayCarryNotes: patch.mayCarryNotes ?? false,
  });
  return {
    ...base,
    pending: { decisionId: "decision-r", kind: "plan-review", artifactRevision: 1 },
    review: {
      reviewedLevel: 0,
      rounds: 1,
      proposal: {
        add: [
          step(4, { title: "Check the sun", ...first }, ["branch-1"]),
          step(5, {}, ["branch-1", "branch-2"]),
        ],
        cancel: [{ branchId: "branch-3", reason: "Settled already" }],
      },
    },
  };
}

beforeEach(() => installObsidianDomHelpers());
afterEach(() => resetDom());

describe("deep research plan card", () => {
  it("sends the pending decision identity once, also after a rerender", () => {
    const state = pendingResearch();
    const onTurn = vi.fn();
    const context = {
      view: { status: "ready" as const, active: state, history: [] },
      t,
      sentTurns: new Set<string>(),
      sentDecisions: new Map(),
      ...planReviewControls(),
      onTurn,
    };
    const reference = { researchId: state.researchId, artifact: "plan", revision: state.revision };
    const render = (): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(host, reference, context);
      return host;
    };
    const approve = (host: HTMLElement): HTMLButtonElement =>
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Start research",
      )!;

    const first = render();
    expect(first.textContent).toContain("Investigate aspect 1");
    expect(first.querySelectorAll(".attest-research-plan-stage")).toHaveLength(1);
    expect(first.querySelector(".attest-research-plan-stage__subtitle")?.textContent).toBe(
      "can run in parallel",
    );
    expect(
      first.querySelector(".attest-research-plan__legend, .attest-research-plan-chip"),
    ).toBeNull();
    expect(
      first.querySelector<HTMLElement>(".attest-research-plan-map")!.closest("[hidden]"),
    ).not.toBeNull();
    const start = approve(first);
    start.click();
    start.click();
    const rerendered = render();
    expect(approve(rerendered)).toBeUndefined();
    expect(rerendered.querySelector("[role=status]")?.textContent).toBe("Starting the research…");

    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onTurn).toHaveBeenCalledWith(
      {
        type: "decision",
        decision: {
          researchId: state.researchId,
          decisionId: "decision-1",
          expectedRevision: state.revision,
          payload: { action: "approve" },
        },
      },
      "Approve the research plan",
    );
  });

  it("groups six branches into three stages and distinguishes handoffs from waiting", () => {
    const host = document.createElement("div");
    renderChatTranscript(host, stageTranscript(sixBranchResearch()));
    const stages = [...host.querySelectorAll(".attest-research-plan-stage")];
    const titles = (el: ParentNode, selector: string): (string | null)[] =>
      [...el.querySelectorAll(selector)].map((entry) => entry.textContent);
    expect(stages.map((stage) => stage.querySelectorAll("li").length)).toEqual([4, 1, 1]);
    expect(titles(host, ".attest-research-plan-stage__title")).toEqual([
      "Stage 1",
      "Stage 2",
      "Stage 3",
      "Final · after all items",
    ]);
    expect(titles(host, ".attest-research-plan-stage__subtitle")).toEqual([
      "can run in parallel",
      "starts after items 1, 2, 3",
      "starts after items 1, 2, 5",
    ]);
    expect(
      titles(stages[1]!, ".attest-research-plan-chip--handoff .attest-research-plan-chip__title"),
    ).toEqual(["Branch 1", "Branch 2", "Branch 3"]);
    expect(
      titles(
        stages[2]!,
        ".attest-research-plan-branch__sources .attest-research-plan-branch__source-label",
      ),
    ).toEqual(["Receives results", "Waits for"]);
    expect(
      titles(stages[2]!, ".attest-research-plan-chip--handoff .attest-research-plan-chip__title"),
    ).toEqual(["Branch 5"]);
    expect(
      titles(stages[2]!, ".attest-research-plan-chip--wait .attest-research-plan-chip__title"),
    ).toEqual(["Branch 1", "Branch 2"]);
    expect(titles(host, ".attest-research-plan-branch__badge")).toEqual([
      "result to 5",
      "Waiting for this item: 6",
      "result to 5",
      "Waiting for this item: 6",
      "result to 5",
      "result to 6",
      "only to the report",
    ]);
    expect(
      titles(host, ".attest-research-plan-branch--disabled .attest-research-plan-branch__tag"),
    ).toEqual(["Optional", "Disabled"]);
  });

  it("shows report writing as the only final stage of a new plan and opens its outline independently", () => {
    const host = document.createElement("div");
    const plan = researchPlan(undefined, "balanced", {
      reportOutline: ["Summary", "<b>Risks</b>"],
    });
    renderChatTranscript(host, stageTranscript(pendingResearch(plan)));
    const finals = host.querySelector(".attest-research-plan__final")!;
    expect(finals.textContent).not.toContain("Hypothesis check");
    expect(finals.textContent).toContain("Receives the results of all items");
    expect(finals.textContent).toContain("sections: 2");
    const row = host.querySelector<HTMLButtonElement>(".attest-research-plan-branch__select")!;
    row.click();
    const writing = finals.querySelector("button")!;
    const sections = host.querySelector<HTMLElement>(`#${writing.getAttribute("aria-controls")}`)!;
    expect(writing.textContent).toContain("Report writing");
    expect(sections.hidden).toBe(true);
    writing.click();
    expect(writing.getAttribute("aria-expanded")).toBe("true");
    expect(sections.hidden).toBe(false);
    expect(sections.textContent).toContain("Report sections from the plan");
    expect([...sections.querySelectorAll("ol li")].map((item) => item.textContent)).toEqual([
      "Summary",
      "<b>Risks</b>",
    ]);
    expect(sections.querySelector("b")).toBeNull();
    expect(row.getAttribute("aria-expanded")).toBe("true");
    writing.click();
    expect(sections.hidden).toBe(true);
  });

  it("shows the hypothesis stage of a stored research that holds hypotheses", () => {
    const host = document.createElement("div");
    const state = {
      ...pendingResearch(researchPlan(undefined, "balanced")),
      discovery: {
        hypotheses: [
          {
            hypothesisId: "h-1",
            revision: 1,
            previousRevision: null,
            branchId: "branch-1",
            claim: "Moon drives tides",
            alternative: "Wind",
            prediction: "Lunar cycle",
            disconfirmation: "No cycle",
            status: "untested" as const,
            observationIds: [],
          },
        ],
        tests: [],
        observations: [],
        cycles: [],
        notes: [],
        executions: [],
        omissions: [],
      },
    };
    renderChatTranscript(host, stageTranscript(state));
    const finals = host.querySelector(".attest-research-plan__final")!;
    expect(finals.textContent).toContain("Hypothesis check");
    expect(finals.textContent).toContain("up to 1 cycles");
    expect(finals.textContent).toContain(
      "Receives the results of all items and of the hypothesis check",
    );
  });

  it("shows writing as the sole final stage and skips an empty outline", () => {
    const host = document.createElement("div");
    const plan = researchPlan(undefined, "conservative", { reportOutline: [] });
    renderChatTranscript(host, stageTranscript(pendingResearch(plan)));
    const finals = host.querySelector(".attest-research-plan__final")!;
    expect(finals.textContent).toContain("Receives the results of all items");
    expect(finals.textContent).not.toContain("Hypothesis check");
    expect(finals.querySelector("button, ol")).toBeNull();
    editorButton(host, "Schema").click();
    const writing = editorButton(host, "Report writing");
    expect(writing.getAttribute("aria-describedby")).toBeNull();
    expect(editorButton(host, "Hypothesis check")).toBeUndefined();
    writing.click();
    const details = host.querySelector(".attest-research-plan-map__details")!;
    expect(details.textContent).toContain("Receives the results of all items");
    expect(details.querySelector("ol")).toBeNull();
  });

  it("shows a saved handoff to a disabled item while only enabled items feed the report", () => {
    const host = document.createElement("div");
    const state = pendingResearch(
      researchPlan([
        researchBranch(1),
        researchBranch(2, {
          priority: "optional",
          enabled: false,
          dependsOn: ["branch-1"],
          handoffFrom: ["branch-1"],
          expectedOutput: "A follow-up table",
        }),
      ]),
    );
    renderChatTranscript(host, stageTranscript(state));

    const [source, receiver] = host.querySelectorAll(".attest-research-plan-branch");
    expect(source!.querySelector(".attest-research-plan-branch__badge")?.textContent).toBe(
      "result to 2",
    );
    expect(
      receiver!.querySelector(
        ".attest-research-plan-branch__sources .attest-research-plan-chip__title",
      )?.textContent,
    ).toBe("Branch 1");
    expect(receiver!.querySelector(".attest-research-plan-branch__badge")).toBeNull();

    editorButton(host, "Schema").click();
    const schema = host.querySelector(".attest-research-plan-map")!;
    const handoff = ".attest-research-plan-map__edge--handoff";
    const report = ".attest-research-plan-map__edge--report";
    const selected = ".attest-research-plan-map__edge--selected";
    const details = schema.querySelector(".attest-research-plan-map__details")!;
    expect(schema.querySelectorAll(handoff)).toHaveLength(1);
    expect(schema.querySelectorAll(report)).toHaveLength(1);
    editorButton(schema, "1 Branch 1").click();
    expect(details.textContent).toContain("Passes results to items 2 and to the report");
    expect(schema.querySelector(report + selected)).not.toBeNull();
    editorButton(schema, "2 Branch 2 · Disabled").click();
    expect(schema.querySelector(handoff + selected)).not.toBeNull();
    expect(schema.querySelector(report + selected)).toBeNull();
    expect(details.textContent).toContain("Disabled");
    expect(details.textContent).not.toContain("Receives results");
    expect(details.textContent).not.toContain("A follow-up table");
    disposeChatTranscript(host);
  });

  it("shares the branch selection between tabs and closes the schema details with focus restoration", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const state = sixBranchResearch();
    const planViews = new Map<string, PlanViewState>();
    const options = stageTranscript(state, { ...planReviewControls("propose"), planViews });
    const action = (label: string) => editorButton(host, label);
    const rows = () => [
      ...host.querySelectorAll<HTMLButtonElement>(".attest-research-plan-branch__select"),
    ];
    const row = () => rows()[4]!;
    const node = () =>
      host.querySelectorAll<HTMLButtonElement>(".attest-research-plan-map__node")[4]!;
    const panel = () => document.getElementById(node().getAttribute("aria-controls")!)!;
    const relationships = () =>
      ["selected", "source", "dependent"].map((kind) =>
        rows()
          .filter((button) =>
            button.parentElement!.classList.contains(`attest-research-plan-branch--${kind}`),
          )
          .map(
            (button) => button.querySelector(".attest-research-plan-branch__number")!.textContent,
          ),
      );
    const descriptions = () =>
      rows().map((button) => {
        const id = button.getAttribute("aria-describedby");
        return id === null ? null : document.getElementById(id)?.textContent;
      });
    const edgeCounts = (state: "selected" | "muted") =>
      ["handoff", "wait", "report"].map(
        (kind) =>
          host.querySelectorAll(
            `.attest-research-plan-map__edge--${state}.attest-research-plan-map__edge--${kind}`,
          ).length,
      );
    renderChatTranscript(host, options);
    const decision = host.querySelector(".attest-research-decision");
    expect(action("List").getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById(action("Schema").getAttribute("aria-controls")!)!.hidden).toBe(
      true,
    );

    action("List").focus();
    action("List").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(document.activeElement).toBe(action("Schema"));
    expect(action("Schema").getAttribute("aria-selected")).toBe("true");
    expect(panel().hidden).toBe(true);
    node().click();
    expect(node().getAttribute("aria-expanded")).toBe("true");
    expect(panel().textContent).toContain("Receives results from items 1, 2, 3");
    expect(panel().textContent).toContain("Passes results to items 6 and to the report");
    expect(host.querySelector(".attest-research-decision")).toBe(decision);
    expect(relationships()).toEqual([["5"], ["1", "2", "3"], ["6"]]);
    expect(descriptions()).toEqual([
      "Source for the selected item",
      "Source for the selected item",
      "Source for the selected item",
      null,
      null,
      "Depends on the selected item",
    ]);

    renderChatTranscript(host, options);
    expect(action("Schema").getAttribute("aria-selected")).toBe("true");
    expect(node().getAttribute("aria-expanded")).toBe("true");
    action("Open task in list").click();
    expect(action("List").getAttribute("aria-selected")).toBe("true");
    expect(row().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(row());
    expect(document.getElementById(row().getAttribute("aria-controls")!)!.hidden).toBe(false);
    action("Schema").click();
    action("Close").click();
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(node());
    expect(relationships()).toEqual([[], [], []]);
    expect(descriptions()).toEqual([null, null, null, null, null, null]);
    node().click();
    action("Close").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(node());
    node().click();
    node().click();
    expect(panel().hidden).toBe(true);

    action("4 Branch 4 · Disabled").click();
    expect(panel().textContent).toBe("4Branch 4DisabledOpen task in list");
    action("List").click();
    rows()[5]!.click();
    action("Schema").click();
    expect(action("6 Branch 6").getAttribute("aria-expanded")).toBe("true");
    expect(panel().textContent).toContain("Waits only for items 1, 2");
    expect(edgeCounts("selected")).toEqual([1, 2, 1]);
    expect(edgeCounts("muted")).toEqual([3, 0, 4]);
    expect(
      [...host.querySelectorAll(".attest-research-plan-map__node--related")].map((related) =>
        related.getAttribute("aria-label"),
      ),
    ).toEqual(["1 Branch 1", "2 Branch 2", "5 Branch 5", "Report writing"]);
    action("1 Branch 1").click();
    expect(panel().textContent).toContain("Items waiting for this one: 6");
    const diamond = action("Plan review after stage 1");
    diamond.click();
    expect(panel().getAttribute("aria-label")).toBe("Plan review after stage 1");
    expect(panel().textContent).toContain("may propose a new item or cancel an optional one");
    expect(panel().textContent).toContain("Plan reviews: up to 3 · new items: up to 3");
    expect(edgeCounts("selected")).toEqual([0, 0, 0]);
    expect(edgeCounts("muted")).toEqual([0, 0, 0]);
    action("Close").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.activeElement).toBe(diamond);
    expect(panel().hidden).toBe(true);
    diamond.click();
    expect(action("Hypothesis check")).toBeUndefined();
    const selectedEdge = (kind: "report" | "final") =>
      host.querySelector(
        `.attest-research-plan-map__edge--${kind}.attest-research-plan-map__edge--selected`,
      );
    const review = action("Review 1");
    expect(review.textContent).toBe("Review 1");
    review.click();
    expect(panel().textContent).toBe("Review 1up to 4 reviews");
    expect(selectedEdge("report")).toBeNull();
    expect(selectedEdge("final")).not.toBeNull();
    const writing = action("Report writing");
    writing.click();
    expect(panel().textContent).toContain("Receives the results of all items");
    expect(panel().querySelector("ol li")?.textContent).toBe("Summary");
    expect(selectedEdge("final")).not.toBeNull();
    action("Close").click();
    expect(document.activeElement).toBe(writing);
    action("1 Branch 1").click();
    expect(panel().textContent).toContain("Open task in list");
    writing.click();
    expect(row().getAttribute("aria-expanded")).toBe("false");
    const updated = {
      ...state,
      revision: state.revision + 1,
      plan: { ...state.plan!, revision: state.plan!.revision + 1 },
    };
    renderChatTranscript(host, stageTranscript(updated, { planViews }));
    expect(action("Schema").getAttribute("aria-selected")).toBe("true");
    expect(panel().hidden).toBe(true);
    disposeChatTranscript(host);
  });

  it("warns about notes handed to web search in the schema before selecting a node", () => {
    const host = document.createElement("div");
    const webBranch = {
      sourceScope: "webOnly" as const,
      dependsOn: ["branch-1"],
      handoffFrom: ["branch-1"],
    };
    const state = pendingResearch(
      researchPlan([
        researchBranch(1, { sourceScope: "indexOnly" }),
        researchBranch(2, webBranch),
        researchBranch(3, { ...webBranch, enabled: false }),
      ]),
    );
    renderChatTranscript(host, stageTranscript(state));
    editorButton(host, "Schema").click();
    const schema = host.querySelector(".attest-research-plan-map")!;
    expect(schema.querySelector<HTMLElement>(".attest-research-plan-map__details")!.hidden).toBe(
      true,
    );
    const warning = ".attest-research-card__handoff-warning";
    expect(schema.querySelector(warning)?.textContent).toBe(
      "Results from your notes will reach a branch that searches the web. Items: 2",
    );
    editorButton(schema, "2 Branch 2").click();
    expect(schema.querySelector(`.attest-research-plan-map__details ${warning}`)).not.toBeNull();
    disposeChatTranscript(host);
  });

  it("shows the list and schema on an approved five-item plan with two final-stage handoffs", () => {
    const host = document.createElement("div");
    const state = reviewableResearch([
      researchBranch(1),
      researchBranch(2),
      researchBranch(3),
      researchBranch(4),
      researchBranch(5, {
        dependsOn: ["branch-3", "branch-4"],
        handoffFrom: ["branch-3", "branch-4"],
      }),
    ]);
    const controls = { ...planReviewControls("propose"), planViews: new Map() };
    renderChatTranscript(host, stageTranscript(state, controls));
    expect(editorButton(host, "List").getAttribute("aria-selected")).toBe("true");
    editorButton(host, "Schema").click();
    const schema = host.querySelector(".attest-research-plan-map")!;
    const texts = (selector: string) =>
      [...schema.querySelectorAll(selector)].map((element) => element.textContent);
    expect(texts(".attest-research-plan-map__column")).toEqual(["Stage 1", "Stage 2", "Final"]);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--handoff")).toHaveLength(2);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--report")).toHaveLength(5);
    expect(schema.querySelector(".attest-research-plan__legend")).toBeNull();
    expect(host.querySelector(".attest-research-decision")).toBeNull();
    expect(editorButton(schema, "Plan review after stage 2")).toBeDefined();
    editorButton(schema, "Plan review after stage 1").click();
    const reviewed = { ...state, review: { ...state.review!, reviewedLevel: 0, rounds: 1 } };
    renderChatTranscript(host, stageTranscript(reviewed, controls));
    expect(editorButton(host, "Plan review after stage 1")).toBeUndefined();
    expect(editorButton(host, "Plan review after stage 2")).toBeDefined();
    expect(host.querySelector<HTMLElement>(".attest-research-plan-map__details")!.hidden).toBe(
      true,
    );
    expect(host.querySelector(".attest-research-plan-checkpoint__limits")?.textContent).toContain(
      "Plan reviews: up to 1",
    );
    disposeChatTranscript(host);
  });

  it("redraws only the pending plan when changing modes and keeps its tab, scroll, open row, and focus", () => {
    const host = document.body.createDiv({ cls: "attest-chat__transcript", attr: { dir: "rtl" } });
    const state = pendingResearch(
      researchPlan([researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })], "balanced"),
    );
    let mode: ResearchPlanMode = "strict";
    renderChatTranscript(
      host,
      stageTranscript(state, {
        planViews: new Map(),
        planMode: () => mode,
        onPlanMode: (_researchId, next) => {
          mode = next;
        },
        onEditPlan: vi.fn(),
      }),
    );
    const decision = host.querySelector(".attest-research-decision")!;
    const trigger = editorButton(decision, "Plan mode");
    const rows = () => [...host.querySelectorAll(".attest-research-plan-checkpoint")];
    const diamonds = () => [...host.querySelectorAll(".attest-research-plan-map__checkpoint")];
    const scroller = () => host.querySelector<HTMLElement>(".attest-research-plan-map__scroll")!;
    const modeItem = (label: string): HTMLElement => {
      trigger.focus();
      trigger.click();
      const menu = [...document.querySelectorAll(".menu")].at(-1)!;
      const item = [...menu.querySelectorAll<HTMLElement>(".menu-item")].find((entry) =>
        entry.textContent?.startsWith(label),
      )!;
      item.tabIndex = -1;
      item.focus();
      return item;
    };
    host.querySelector<HTMLButtonElement>(".attest-research-plan-branch__select")!.click();
    editorButton(host, "Schema").click();
    expect(rows()).toEqual([]);
    expect(diamonds()).toEqual([]);
    const initialScroll = scroller();
    initialScroll.scrollLeft = -64;
    host.scrollTop = 24;
    modeItem("Strictly by plan").click();
    expect(scroller()).toBe(initialScroll);
    expect(scroller().scrollLeft).toBe(-64);
    expect(document.activeElement).toBe(trigger);
    modeItem("Propose steps").click();
    expect(scroller()).not.toBe(initialScroll);
    expect(scroller().scrollLeft).toBe(-64);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toContain("after stage 1");
    expect(rows()[0]!.textContent).toContain("may propose a new item");
    expect(rows()[1]!.textContent).toContain("after stage 2, before the final");
    expect(rows()[1]!.textContent).not.toContain("may propose a new item");
    expect(rows().every((row) => !row.querySelector("button"))).toBe(true);
    expect(host.querySelector(".attest-research-plan-checkpoint__limits")?.textContent).toContain(
      "Plan reviews: up to 2 · new items: up to 2",
    );
    expect(diamonds().map((diamond) => diamond.getAttribute("aria-label"))).toEqual([
      "Plan review after stage 1",
      "Plan review after stage 2",
    ]);
    expect(host.querySelector(".attest-research-decision")).toBe(decision);
    expect(document.activeElement).toBe(trigger);
    expect(host.scrollTop).toBe(24);
    expect(editorButton(host, "Schema").getAttribute("aria-selected")).toBe("true");
    expect(
      host.querySelector(".attest-research-plan-branch__select")?.getAttribute("aria-expanded"),
    ).toBe("true");

    editorButton(host, "Plan review after stage 1").click();
    modeItem("Strictly by plan").click();
    expect(rows()).toEqual([]);
    expect(diamonds()).toEqual([]);
    expect(host.querySelector<HTMLElement>(".attest-research-plan-map__details")!.hidden).toBe(
      true,
    );
    expect(document.activeElement).toBe(trigger);

    const proposeWhileEditing = modeItem("Propose steps");
    editorButton(host, "Edit plan").click();
    const editor = host.querySelector("textarea")!;
    editor.value = "Draft task";
    proposeWhileEditing.click();
    expect(mode).toBe("propose");
    expect(host.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("Draft task");
    editorButton(host, "Discard changes").click();
    expect(rows()).toHaveLength(2);
    expect(editorButton(host, "Schema").getAttribute("aria-selected")).toBe("true");
    disposeChatTranscript(host);
  });

  it("retains the selected tab through editor transitions and redraws and disposes panel observers", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const { disconnect } = installResizeObserverMock();
    const options = stageTranscript(pendingResearch(), {
      planViews: new Map(),
      onEditPlan: vi.fn(),
    });
    const body = () => host.querySelector(".attest-research-card__plan")!;
    const action = (label: string) => editorButton(host, label);
    try {
      renderChatTranscript(host, options);
      action("Schema").click();
      expect(host.querySelectorAll(".attest-research-plan-map__node")).toHaveLength(7);
      expect(host.querySelector(".attest-research-plan-map__toggle")).toBeNull();
      expect(host.querySelector("textarea")).toBeNull();
      const initial = body();
      action("Edit plan").click();
      expect(disconnect).toHaveBeenCalledWith([initial]);
      action("Discard changes").click();
      expect(action("Schema").getAttribute("aria-selected")).toBe("true");
      const beforePatch = body();
      disconnect.mockClear();
      expect(patchActiveAssistantMessage(host, options)).toBe(true);
      expect(disconnect).toHaveBeenCalledWith([beforePatch]);
      expect(action("Schema").getAttribute("aria-selected")).toBe("true");
      const patched = body();
      disconnect.mockClear();
      renderChatTranscript(host, options);
      expect(disconnect).toHaveBeenCalledWith([patched]);
      const redrawn = body();
      disconnect.mockClear();
      disposeChatTranscript(host);
      expect(disconnect).toHaveBeenCalledWith([redrawn]);
    } finally {
      disposeChatTranscript(host);
      vi.unstubAllGlobals();
    }
  });

  it("shows a ten-stage chain in the scrollable schema with legacy wait markers", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const state = pendingResearch(
      researchPlan(
        Array.from({ length: 10 }, (_, index) =>
          researchBranch(index + 1, {
            dependsOn: index === 0 ? [] : [`branch-${index}`],
            ...(index >= 8 ? { origin: "review" } : {}),
          }),
        ),
      ),
    );
    renderChatTranscript(host, stageTranscript(state));
    editorButton(host, "Schema").click();
    const scroller = host.querySelector<HTMLElement>(".attest-research-plan-map__scroll")!;
    expect(scroller.querySelectorAll(".attest-research-plan-map__node")).toHaveLength(15);
    expect(scroller.querySelectorAll(".attest-research-plan-map__edge--wait circle")).toHaveLength(
      9,
    );
    expect(scroller.querySelectorAll(".attest-research-plan-map__edge--report")).toHaveLength(10);
    expect(scroller.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const legend = host.querySelector(".attest-research-plan__legend")!;
    expect(legend.textContent).toBe("only waits, nothing is passed");
    expect(legend.querySelector('svg[aria-hidden="true"] path[stroke-dasharray]')).not.toBeNull();
    expect(legend.querySelector('svg[aria-hidden="true"] circle')).not.toBeNull();
    disposeChatTranscript(host);
  });

  it("keeps known omissions closed until requested and retains the choice after a redraw", () => {
    const state = pendingResearch(
      researchPlan(undefined, "thorough", { knownOmissions: ["Costs"] }),
    );
    const options = stageTranscript(state, { planViews: new Map() });
    const host = document.createElement("div");
    const toggle = (): HTMLButtonElement =>
      host.querySelector<HTMLButtonElement>(".attest-research-plan__omissions-toggle")!;
    const list = (): HTMLElement =>
      host.querySelector<HTMLElement>(".attest-research-card__omissions")!;
    renderChatTranscript(host, options);
    expect([toggle().textContent, toggle().getAttribute("aria-expanded"), list().hidden]).toEqual([
      "Known omissions · 1",
      "false",
      true,
    ]);
    toggle().click();
    renderChatTranscript(host, options);
    expect([toggle().getAttribute("aria-expanded"), list().hidden, list().textContent]).toEqual([
      "true",
      false,
      "Costs",
    ]);
    toggle().click();
    expect(list().hidden).toBe(true);
    disposeChatTranscript(host);
  });

  it("shows full tasks on demand and keeps exactly one row open until the plan changes", () => {
    const long = "A".repeat(4000);
    const state = pendingResearch(
      researchPlan([
        researchBranch(1, {
          title: "<b>Literal</b>",
          task: long,
          expectedOutput: "<img src=x> " + "A".repeat(80),
        }),
        researchBranch(2, { expectedOutput: "" }),
      ]),
    );
    const planViews = new Map<string, PlanViewState>();
    const options = stageTranscript(state, { planViews });
    const host = document.body.appendChild(document.createElement("div"));
    const row = (index: number) =>
      host.querySelectorAll<HTMLButtonElement>(".attest-research-plan-branch__select")[index]!;
    const task = (index: number) =>
      document.getElementById(row(index).getAttribute("aria-controls")!)!;
    renderChatTranscript(host, options);
    expect(task(0).hidden).toBe(true);
    expect(row(0).textContent).toContain("<b>Literal</b>");
    expect(row(0).textContent).toContain("Gives: <img src=x>");
    expect(row(0).querySelector("img, b")).toBeNull();
    expect(row(1).querySelector(".attest-research-plan-branch__output")).toBeNull();
    row(1).click();
    row(0).click();
    expect(task(1).hidden).toBe(true);
    expect(task(0).hidden).toBe(false);
    expect(task(0).textContent).toBe("Task" + long);
    expect(patchActiveAssistantMessage(host, options)).toBe(true);
    expect(task(0).hidden).toBe(false);
    const replaced = {
      ...state,
      revision: state.revision + 1,
      plan: { ...state.plan!, revision: state.plan!.revision + 1 },
    };
    renderChatTranscript(host, stageTranscript(replaced, { planViews }));
    expect(task(0).hidden).toBe(true);
    disposeChatTranscript(host);
  });

  it("opens the saved clarifications on demand and remembers them after redraw", () => {
    const state = {
      ...sixBranchResearch(),
      brief: {
        questions: [
          { questionId: "q2", prompt: "Second?", suggestions: [] },
          { questionId: "q1", prompt: "First?", suggestions: [] },
          { questionId: "constructor", prompt: "Which constructor?", suggestions: [] },
          { questionId: "__proto__", prompt: "Which prototype?", suggestions: [] },
        ],
        answers: { q1: "First", q2: "Second" },
        assumptions: ["Scope"],
      },
    };
    const options = stageTranscript(state, { planViews: new Map() });
    const host = document.body.appendChild(document.createElement("div"));
    const toggle = () =>
      host.querySelector<HTMLButtonElement>(".attest-research-plan-brief__toggle")!;
    const content = () => document.getElementById(toggle().getAttribute("aria-controls")!)!;
    const summary = () =>
      toggle().querySelector(".attest-research-plan-brief__summary")?.textContent;
    const answers = () =>
      [
        ...content().querySelectorAll(
          ".attest-research-card__question .attest-research-card__branch-notes",
        ),
      ].map((answer) => answer.textContent);
    renderChatTranscript(host, options);
    expect(summary()).toBe("Second · First · assumptions: 1");
    expect(content().hidden).toBe(true);
    toggle().click();
    renderChatTranscript(host, options);
    expect(content().hidden).toBe(false);
    expect(content().textContent).toContain("Scope");
    expect(answers()).toEqual(["Second", "First", "Not answered", "Not answered"]);

    const answered = {
      ...state,
      brief: {
        ...state.brief,
        answers: {
          ...state.brief.answers,
          constructor: "Stored constructor",
          ["__proto__"]: "Stored prototype",
        },
      },
    };
    renderChatTranscript(host, stageTranscript(answered, { planViews: new Map() }));
    expect(summary()).toBe(
      "Second · First · Stored constructor · Stored prototype · assumptions: 1",
    );
    toggle().click();
    expect(answers()).toEqual(["Second", "First", "Stored constructor", "Stored prototype"]);
    disposeChatTranscript(host);
  });

  it("preserves a stored CRLF task and its expected output on a rename-only save", async () => {
    const task = "Compare costs\r\nCheck assumptions";
    const expectedOutput = "A cost table";
    const plan = researchPlan([researchBranch(1, { task, expectedOutput })]);
    const state = pendingResearch(plan);
    const onEditPlan = vi.fn().mockResolvedValue({ ok: true });
    const host = document.body.appendChild(document.createElement("div"));
    renderChatTranscript(host, stageTranscript(state, { onEditPlan }));

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    const textarea = vi
      .spyOn(HTMLTextAreaElement.prototype, "value", "set")
      .mockImplementation(function (this: HTMLTextAreaElement, value: string) {
        setter.call(this, value.replace(/\r\n?/g, "\n"));
      });
    try {
      editorButton(host, "Edit plan").click();
    } finally {
      textarea.mockRestore();
    }
    const row = editableRow(host, "branch-1");
    editorButton(row, "Expand item 1").click();
    expect(row.querySelector("textarea")!.value).toBe("Compare costs\nCheck assumptions");
    const title = row.querySelector<HTMLInputElement>("input[type=text]")!;
    title.value = "Cost and assumptions";
    title.dispatchEvent(new Event("input"));
    editorButton(host, "Save").click();
    await settle();

    const saved = applyPlanEdit(plan, onEditPlan.mock.lastCall![0]);
    if (!saved.ok) throw new Error(saved.message);
    expect(saved.plan.branches[0]).toMatchObject({ title: title.value, task, expectedOutput });
    disposeChatTranscript(host);
  });

  it("edits the plan in place, cancels without sending and commits without a turn", async () => {
    const state = pendingResearch(
      researchPlan(
        [
          researchBranch(1),
          researchBranch(2, {
            sourceScope: "indexAndWeb",
            dependsOn: ["branch-1"],
            handoffFrom: ["branch-1"],
          }),
          researchBranch(3),
        ],
        "conservative",
      ),
    );
    const onTurn = vi.fn();
    const onEditPlan = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, message: "A required branch is disabled." })
      .mockResolvedValueOnce({ ok: true });
    const host = document.body.appendChild(document.createElement("div"));
    const render = (): void =>
      renderResearchCard(
        host,
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        {
          view: { status: "ready", active: state, history: [] },
          t,
          sentTurns: new Set(),
          ...planReviewControls(),
          onTurn,
          onEditPlan,
        },
      );
    render();
    const click = (label: string, scope: ParentNode = host): void =>
      editorButton(scope, label).click();
    const row = (id: number): HTMLLIElement => editableRow(host, `branch-${id}`);
    const addedRows = (): HTMLLIElement[] => [
      ...host.querySelectorAll<HTMLLIElement>(".attest-research-editor__item--added"),
    ];
    const fill = (item: Element, title: string, task: string): void => {
      const titleInput = item.querySelector<HTMLInputElement>("input[type=text]")!;
      titleInput.value = title;
      titleInput.dispatchEvent(new Event("input"));
      item.querySelector("textarea")!.value = task;
    };

    const notice = ".attest-research-card__handoff-warning";
    const writtenRows = [...host.querySelectorAll(".attest-research-plan-branch")];
    expect(
      writtenRows.map(
        (item) => item.querySelector(".attest-research-plan-branch__number")?.textContent,
      ),
    ).toEqual(["1", "3", "2"]);
    expect(writtenRows.map((item) => item.querySelector(notice)?.textContent)).toEqual([
      undefined,
      undefined,
      "Results from your notes will reach a branch that searches the web.",
    ]);
    const toggle = (id: number, checked: boolean): void => {
      const box = row(id).querySelector<HTMLInputElement>("input[type=checkbox]")!;
      box.checked = checked;
      box.dispatchEvent(new Event("change"));
    };
    const stagedOrder = () => editedOrder(host);

    click("Edit plan");
    expect(host.querySelector("h3")?.textContent).toBe("Edit plan");
    click("Expand item 3");
    expect(row(2).querySelector("textarea")!.getAttribute("maxlength")).toBe("4000");
    expect(row(2).querySelector<HTMLElement>(notice)?.hidden).toBe(false);
    toggle(2, false);
    expect(row(2).closest("section")!.querySelector("h4")!.textContent).toBe("Stage 2");
    expect(row(2).querySelector<HTMLElement>(notice)?.hidden).toBe(true);
    expect(row(2).textContent).not.toContain("ignored while disabled");
    expect(rowAction(row(2), "Move up").getAttribute("aria-disabled")).toBe("true");
    expect(stagedOrder()).toEqual(["branch-1", "branch-3", "branch-2"]);
    click("Save");
    await settle();
    const disabledRequest = onEditPlan.mock.lastCall![0];
    expect(disabledRequest.order).toEqual(stagedOrder());
    const saved = applyPlanEdit(state.plan!, disabledRequest);
    expect(
      saved.ok && saved.plan.branches.map(({ branchId, dependsOn }) => [branchId, dependsOn]),
    ).toEqual([
      ["branch-1", []],
      ["branch-3", []],
      ["branch-2", ["branch-1"]],
    ]);

    const card = host.querySelector(".attest-research-card")!;
    card.remove();
    render();
    onEditPlan.mockClear();
    click("Edit plan");
    click("Discard changes");
    expect(host.querySelector("li textarea")).toBeNull();
    click("Edit plan");
    click("Add branch");
    expect(document.activeElement).toBe(addedRows()[0]!.querySelector("input"));
    for (let added = 1; added < 4; added += 1) click("Add branch");
    expect(editorButton(host, "Add branch").disabled).toBe(true);
    expect(host.textContent).toContain("At most 7 enabled branches");
    toggle(1, false);
    expect(editorButton(host, "Add branch").disabled).toBe(false);
    for (const added of addedRows()) {
      expect(rowAction(added, "Disable item").getAttribute("aria-disabled")).toBe("true");
      const remove = rowAction(added, "Delete");
      expect(remove.classList.contains("is-warning")).toBe(true);
      remove.click();
    }
    rowAction(row(1), "Enable item").click();
    expect(row(1).querySelector("input")!.checked).toBe(true);
    click("Expand item 1");
    fill(row(1), "Tides", "Measure tides");
    rowAction(row(2), "Receive results from…").click();
    expect(document.activeElement).toBe(sourceCheckbox(row(2), "branch-1"));
    const priority = row(2).querySelector("select")!;
    priority.value = "optional";
    priority.dispatchEvent(new Event("change"));
    rowAction(row(2), "Receive no results").click();
    expect(row(2).closest("section")!.querySelector("h4")!.textContent).toBe("Stage 1");
    expect(rowAction(row(2), "Receive no results").getAttribute("aria-disabled")).toBe("true");
    sourceCheckbox(row(2), "branch-1").click();
    expect(row(2).closest("section")!.querySelector("h4")!.textContent).toBe("Stage 2");
    sourceCheckbox(row(2), "branch-1").click();
    expect(row(2).closest("section")!.querySelector("h4")!.textContent).toBe("Stage 1");
    sourceCheckbox(row(2), "branch-3").click();
    rowAction(row(3), "Delete").click();
    click("Add branch");
    fill(addedRows()[0]!, "Dropped", "Gone");
    rowAction(addedRows()[0]!, "Delete").click();
    expect(row(2).querySelector<HTMLElement>(notice)?.hidden).toBe(true);
    sourceCheckbox(row(2), "branch-1").click();
    expect(row(2).querySelector<HTMLElement>(notice)?.hidden).toBe(false);
    click("Add branch");
    const costs = addedRows()[0]!;
    fill(costs, "Costs", "Compare costs");
    click("Add branch");
    expect(costs.querySelectorAll(".attest-research-editor__source-option")).toHaveLength(2);
    expect(costs.querySelector<HTMLElement>(notice)?.hidden).toBe(true);
    sourceCheckbox(costs, "branch-2").click();
    sourceCheckbox(costs, "branch-1").click();
    expect(costs.querySelector<HTMLElement>(notice)?.hidden).toBe(false);
    sourceCheckbox(costs, "branch-1").click();
    expect(rowAction(costs, "Move up").getAttribute("aria-disabled")).toBe("true");
    expect(rowAction(costs, "Move down").getAttribute("aria-disabled")).toBe("true");
    rowAction(row(1), "Disable item").click();
    expect(row(1).querySelector("input")!.checked).toBe(false);
    const empty = addedRows().find((item) => item !== costs)!;
    rowAction(empty, "Move up").click();
    expect(addedRows()[0]).toBe(empty);
    expect(rowAction(row(1), "Move up").getAttribute("aria-disabled")).toBe("true");
    rowAction(row(2), "Move to first in stage").click();
    expect(rowAction(row(2), "Move up").getAttribute("aria-disabled")).toBe("true");
    rowAction(row(2), "Move down").click();
    expect(rowAction(row(2), "Move up").getAttribute("aria-disabled")).toBeNull();
    rowAction(row(2), "Move up").click();
    expect(rowAction(row(2), "Move up").getAttribute("aria-disabled")).toBe("true");

    host.querySelector("summary")!.click();
    click("Add omission");
    const omissions = host.querySelector(".attest-research-card__omissions")!;
    omissions.querySelector("input")!.value = "Dropped";
    click("Remove", omissions);
    click("Add omission");
    const omission = omissions.querySelector("input")!;
    omission.value = " No budget ";
    omission.dispatchEvent(new Event("input"));
    expect(host.querySelector("summary")!.textContent).toBe("Known omissions · 1");
    click("Add omission");
    expect(host.textContent).toContain("Unsaved changes");
    click("Save");
    click("Save");
    await settle();
    expect(host.textContent).toContain("The plan was not saved: A required branch is disabled.");
    expect(costs.querySelector("textarea")!.value).toBe("Compare costs");
    click("Save");
    await settle();

    expect(onTurn).not.toHaveBeenCalled();
    expect(onEditPlan).toHaveBeenCalledTimes(2);
    expect(onEditPlan).toHaveBeenLastCalledWith({
      researchId: state.researchId,
      decisionId: "decision-1",
      expectedRevision: state.revision,
      branches: [
        {
          branchId: "branch-2",
          enabled: true,
          title: "Branch 2",
          task: "Investigate aspect 2",
          priority: "optional",
          dependsOn: ["branch-1"],
          handoffFrom: ["branch-1"],
        },
        {
          branchId: "branch-1",
          enabled: false,
          title: "Tides",
          task: "Measure tides",
          priority: "required",
          dependsOn: [],
          handoffFrom: [],
        },
      ],
      added: [
        {
          title: "Costs",
          task: "Compare costs",
          dependsOn: ["branch-2"],
          handoffFrom: ["branch-2"],
        },
      ],
      removed: ["branch-3"],
      order: ["branch-2", "branch-1", 0],
      knownOmissions: ["No budget"],
    });
  });

  it("moves only from row controls and follows the focused control after renumbering", async () => {
    const state = sixBranchResearch();
    const onEditPlan = vi.fn().mockResolvedValue({ ok: true });
    const host = document.body.appendChild(document.createElement("div"));
    renderChatTranscript(host, stageTranscript(state, { onEditPlan }));
    editorButton(host, "Edit plan").click();
    const before = editedOrder(host);
    const second = editableRow(host, "branch-2");
    const expand = editorButton(second, "Expand item 2");
    expand.click();
    const task = second.querySelector("textarea")!;
    expect(editorShortcut(task, "ArrowUp").defaultPrevented).toBe(false);
    expect(editedOrder(host)).toEqual(before);
    expect(editorShortcut(expand, "ArrowUp").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(expand);
    expect(expand.getAttribute("aria-label")).toBe("Collapse item 1");
    expect(host.querySelector("[aria-live=polite]")?.textContent).toBe("Item moved to position 1");
    expect(editedOrder(host)).toEqual([before[1], before[0], ...before.slice(2)]);

    editorShortcut(editorButton(second, "Drag item 1"), "ArrowDown");
    expect(editedOrder(host)).toEqual(before);
    const menu = editorButton(second, "Actions for item 2");
    editorShortcut(menu, "ArrowDown");
    expect(document.activeElement).toBe(menu);
    expect(editedOrder(host)).toEqual([before[0], before[2], before[1], ...before.slice(3)]);
    rowAction(second, "Move to first in stage").click();
    const fifth = editableRow(host, "branch-5");
    for (const label of ["Move up", "Move down", "Move to first in stage"]) {
      expect(rowAction(fifth, label).getAttribute("aria-disabled")).toBe("true");
    }
    editorButton(host, "Save").click();
    await settle();
    const saved = applyPlanEdit(state.plan!, onEditPlan.mock.lastCall![0]);
    expect(saved.ok && saved.plan.branches.map(({ branchId }) => branchId)).toEqual([
      before[1],
      before[0],
      ...before.slice(2),
    ]);
    disposeChatTranscript(host);
  });

  it("starts after four pixels, stays in its stage and cancels on leaving the editor", () => {
    const host = document.body.appendChild(document.createElement("div"));
    renderChatTranscript(host, stageTranscript(sixBranchResearch(), { onEditPlan: vi.fn() }));
    editorButton(host, "Edit plan").click();
    const before = editedOrder(host);
    const { row, handle, pointer, hit } = planDrag(host, 4);
    const lifted = () => row.classList.contains("attest-research-editor__item--dragging");
    const marker = () => host.querySelector(".attest-research-editor__item--insert-before");
    try {
      pointer("pointerdown", 150);
      expect(handle.hasPointerCapture(1)).toBe(true);
      pointer("pointermove", 147);
      expect(lifted()).toBe(false);
      pointer("pointerup", 147);
      expect(editedOrder(host)).toEqual(before);
      pointer("pointerdown", 150);
      pointer("pointermove", 10, 2);
      pointer("pointerup", 10, 2);
      expect(lifted()).toBe(false);
      expect(handle.hasPointerCapture(1)).toBe(true);
      pointer("pointermove", 146);
      expect(lifted()).toBe(true);
      pointer("pointermove", 10);
      expect(marker()).toBe(editableRow(host, "branch-1"));
      pointer("pointermove", 210);
      expect(marker()).toBeNull();
      pointer("pointerup", 210);
      expect(editedOrder(host)).toEqual(before);
      expect(handle.hasPointerCapture(1)).toBe(false);

      pointer("pointerdown", 150);
      pointer("pointermove", 10);
      hit.mockReturnValueOnce(host);
      pointer("pointermove", 260);
      expect(lifted()).toBe(false);
      expect(marker()).toBeNull();
      expect(handle.hasPointerCapture(1)).toBe(false);
      pointer("pointermove", 10);
      pointer("pointerup", 10);
      expect(editedOrder(host)).toEqual(before);

      pointer("pointerdown", 150);
      pointer("pointermove", 10);
      pointer("pointermove", 210);
      expect(marker()).toBeNull();
      expect(handle.hasPointerCapture(1)).toBe(true);
      pointer("pointermove", 10);
      pointer("pointerup", 10);
      expect(editedOrder(host)).toEqual([before[3], ...before.slice(0, 3), ...before.slice(4)]);
      expect(lifted()).toBe(false);
      expect(marker()).toBeNull();
    } finally {
      disposeChatTranscript(host);
      hit.mockRestore();
    }
  });

  it("scrolls toward either visible transcript edge during a same-stage drag", () => {
    const host = document.body.appendChild(document.createElement("div"));
    host.className = "attest-chat__transcript";
    renderChatTranscript(host, stageTranscript(sixBranchResearch(), { onEditPlan: vi.fn() }));
    editorButton(host, "Edit plan").click();

    Object.defineProperties(host, { clientHeight: { value: 140 }, scrollHeight: { value: 250 } });
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 140));
    const footer = host.querySelector<HTMLElement>(".attest-research-editor__footer")!;
    vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 300, 40));
    const { handle, pointer, hit } = planDrag(host, 1);
    const marker = () => host.querySelector(".attest-research-editor__item--insert-before");
    hit.mockImplementation((_, y) => (y < 100 ? editableRow(host, "branch-2") : footer));

    let frameId = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    const runFrame = (): void => {
      const [id, callback] = [...frames][0]!;
      frames.delete(id);
      callback(0);
    };
    try {
      pointer("pointerdown", 20);
      pointer("pointermove", 23);
      expect(frames.size).toBe(0);

      pointer("pointermove", 80);
      expect(marker()).toBe(editableRow(host, "branch-3"));
      for (let frame = 0; frame < 7; frame++) runFrame();
      const scrolled = host.scrollTop;
      expect(scrolled).toBeGreaterThan(0);
      expect(marker()).toBe(editableRow(host, "branch-4"));

      pointer("pointermove", 6);
      runFrame();
      expect(host.scrollTop).toBeLessThan(scrolled);
      pointer("pointermove", 105);
      expect(frames.size).toBe(0);
      expect(marker()).toBeNull();

      host.scrollTop = 109;
      pointer("pointermove", 80);
      runFrame();
      expect(host.scrollTop).toBe(110);
      expect(frames.size).toBe(0);
      pointer("pointermove", 6);
      expect(frames.size).toBe(1);
      pointer("pointercancel", 6);
      expect(frames.size).toBe(0);

      pointer("pointerdown", 30);
      pointer("pointermove", 6);
      expect(frames.size).toBe(1);
      hit.mockReturnValueOnce(host);
      runFrame();
      expect(frames.size).toBe(0);
      expect(handle.hasPointerCapture(1)).toBe(false);
    } finally {
      disposeChatTranscript(host);
      hit.mockRestore();
      request.mockRestore();
      cancel.mockRestore();
    }
  });

  it("cancels the captured drag on Escape, pointer cancellation, redraw and transcript disposal", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const options = stageTranscript(sixBranchResearch(), { onEditPlan: vi.fn() });
    renderChatTranscript(host, options);
    editorButton(host, "Edit plan").click();
    const before = editedOrder(host);
    const { row, handle, pointer, hit } = planDrag(host, 2);
    const windowRemove = vi.spyOn(window, "removeEventListener");
    const docRemove = vi.spyOn(document, "removeEventListener");
    const handleRemove = vi.spyOn(handle, "removeEventListener");
    try {
      for (const cancel of [
        () => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        () => pointer("pointercancel", 10),
        () => editorButton(row, "Expand item 2").click(),
        () => {
          rowAction(row, "Move up");
          disposeChatTranscript(host);
          expect(document.querySelector(".attest-research-editor__menu")).toBeNull();
        },
      ]) {
        pointer("pointerdown", 54);
        pointer("pointermove", 10);
        expect(row.classList.contains("attest-research-editor__item--dragging")).toBe(true);
        windowRemove.mockClear();
        docRemove.mockClear();
        handleRemove.mockClear();
        cancel();
        expect(windowRemove.mock.calls.map(([type]) => type)).toEqual(
          expect.arrayContaining(["keydown", "blur"]),
        );
        expect(docRemove.mock.calls.map(([type]) => type)).toEqual(
          expect.arrayContaining(["pointermove", "pointerup", "pointercancel"]),
        );
        expect(handleRemove.mock.calls.map(([type]) => type)).toContain("lostpointercapture");
        expect(handle.hasPointerCapture(1)).toBe(false);
        expect(row.classList.contains("attest-research-editor__item--dragging")).toBe(false);
        pointer("pointerup", 10);
        expect(editedOrder(host)).toEqual(before);
      }
    } finally {
      disposeChatTranscript(host);
      hit.mockRestore();
      windowRemove.mockRestore();
      docRemove.mockRestore();
      handleRemove.mockRestore();
    }
  });

  it("groups the compact editor and retains the draft, sources and focus when stages change", async () => {
    const fixture = sixBranchResearch();
    const branches = fixture.plan!.branches.map((branch) => {
      if (branch.branchId === "branch-5") {
        return {
          ...branch,
          dependsOn: ["branch-3", "branch-1", "branch-2"],
          handoffFrom: ["branch-2", "branch-3", "branch-1"],
        };
      }
      return branch.branchId === "branch-6" ? { ...branch, handoffFrom: ["branch-5"] } : branch;
    });
    const state = { ...fixture, plan: { ...fixture.plan!, branches } };
    const host = document.body.appendChild(document.createElement("div"));
    const onEditPlan = vi.fn().mockResolvedValue({ ok: false, message: "Revision changed" });
    renderChatTranscript(host, stageTranscript(state, { onEditPlan }));
    editorButton(host, "Edit plan").click();
    const stages = () =>
      [...host.querySelectorAll(".attest-research-editor__stage")].map((stage) => [
        stage.querySelector("h4")!.textContent,
        [...stage.querySelectorAll(".attest-research-editor__number")].map((el) => el.textContent),
      ]);
    expect(stages()).toEqual([
      ["Stage 1", ["1", "2", "3", "4"]],
      ["Stage 2", ["5"]],
      ["Stage 3", ["6"]],
    ]);
    expect([
      ...host.querySelectorAll(".attest-research-editor__controls [aria-expanded]"),
    ]).toHaveLength(6);
    expect(host.querySelector(".attest-research-editor__item [aria-expanded='true']")).toBeNull();
    expect(host.querySelector(".attest-research-editor__source-option")).toBeNull();
    expect(host.textContent).not.toContain("Unsaved changes");
    editorButton(host, "Save").click();
    await settle();
    const savedLinks = () =>
      onEditPlan.mock.lastCall![0].branches.map(
        (edit: { dependsOn: string[]; handoffFrom: string[] }) => [
          edit.dependsOn,
          edit.handoffFrom,
        ],
      );
    const originalLinks = branches.map((branch) => [branch.dependsOn, branch.handoffFrom ?? []]);
    expect(savedLinks()).toEqual(originalLinks);

    const first = editableRow(host, "branch-1");
    const fifth = editableRow(host, "branch-5");
    const sixth = editableRow(host, "branch-6");
    const expandFifth = editorButton(fifth, "Expand item 5");
    const chevron = expandFifth.querySelector('[data-icon="chevron-down"]');
    expect(chevron?.getAttribute("aria-hidden")).toBe("true");
    expect(expandFifth.getAttribute("aria-expanded")).toBe("false");
    expandFifth.click();
    expect(expandFifth.getAttribute("aria-expanded")).toBe("true");
    editorButton(sixth, "Expand item 6").click();
    const expectBlockedSource = (row: HTMLElement, id: string, reason: string) => {
      const source = editorSource(row, id);
      expect(source.textContent).toContain(reason);
      expect(source.querySelector("input[type=checkbox]")).toBeNull();
    };
    expectBlockedSource(fifth, "branch-6", "Unavailable: item 6 already depends on this one");
    editorButton(fifth, "Collapse item 5").click();
    expect(fifth.querySelector(".attest-research-editor__source-option")).toBeNull();
    editorButton(fifth, "Expand item 5").click();
    expect(sourceCheckbox(fifth, "branch-1").checked).toBe(true);
    const toggle = (enabled: boolean) => {
      const checkbox = first.querySelector("input")!;
      checkbox.checked = enabled;
      checkbox.dispatchEvent(new Event("change"));
    };
    toggle(false);
    expectBlockedSource(fifth, "branch-1", "Unavailable: item 1 is disabled");
    expectBlockedSource(sixth, "branch-1", "Unavailable: item 1 is disabled");
    expect(
      [fifth, sixth].map((row) => row.textContent!.includes("ignored while disabled")),
    ).toEqual([true, true]);
    editorButton(host, "Save").click();
    await settle();
    const disabledEdit = applyPlanEdit(state.plan, onEditPlan.mock.lastCall![0]);
    expect(
      disabledEdit.ok && disabledEdit.plan.branches.slice(-2).map((branch) => branch.dependsOn),
    ).toEqual([
      ["branch-3", "branch-2"],
      ["branch-2", "branch-5"],
    ]);
    toggle(true);
    expect([fifth, sixth].some((row) => row.textContent!.includes("ignored while disabled"))).toBe(
      false,
    );
    editorButton(host, "Save").click();
    await settle();
    expect(savedLinks()).toEqual(originalLinks);

    const legacyChip = sixth.querySelector(
      '.attest-research-editor__chip[data-source-id="branch-2"]',
    )!;
    expect(legacyChip.classList.contains("attest-research-editor__chip--wait")).toBe(true);
    expect(editorSource(sixth, "branch-2").textContent).toContain("waits only (saved earlier)");
    expect(sourceCheckbox(sixth, "branch-2").checked).toBe(false);
    sourceCheckbox(sixth, "branch-2").click();
    editorButton(host, "Save").click();
    await settle();
    expect(savedLinks()[5]).toEqual([branches[5]!.dependsOn, ["branch-5", "branch-2"]]);
    sourceCheckbox(sixth, "branch-2").click();
    editorButton(host, "Save").click();
    await settle();
    expect(savedLinks()[5]).toEqual([["branch-1", "branch-5"], ["branch-5"]]);

    const remove = editorButton(fifth, "Remove source 2");
    remove.focus();
    remove.click();
    expect(document.activeElement).toBe(sourceCheckbox(fifth, "branch-1"));
    editorButton(fifth, "Remove source 3").click();
    const last = sourceCheckbox(fifth, "branch-1");
    last.focus();
    last.click();
    expect(stages()).toEqual([
      ["Stage 1", ["1", "2", "3", "4", "5"]],
      ["Stage 2", ["6"]],
    ]);
    expect(document.activeElement).toBe(sourceCheckbox(fifth, "branch-1"));
    expect(fifth.querySelector("textarea")!.value).toBe("Investigate aspect 5");
    editorButton(first, "Expand item 1").click();
    expectBlockedSource(first, "branch-6", "Unavailable: item 6 already depends on this one");
    disposeChatTranscript(host);
  });

  it("warns every web branch down a handoff chain, also as an upstream choice changes on screen", () => {
    const relay = (index: number, from: number) =>
      researchBranch(index, {
        sourceScope: "webOnly",
        dependsOn: [`branch-${from}`],
        handoffFrom: [`branch-${from}`],
      });
    const state = pendingResearch(researchPlan([researchBranch(1), relay(2, 1), relay(3, 2)]));
    const host = document.body.appendChild(document.createElement("div"));
    renderResearchCard(
      host,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set(),
        ...planReviewControls(),
        onTurn: vi.fn(),
        onEditPlan: vi.fn(),
      },
    );
    const notice = ".attest-research-card__handoff-warning";
    expect(host.querySelectorAll(`.attest-research-plan-branch ${notice}`)).toHaveLength(2);
    editorButton(host, "Schema").click();
    expect(host.querySelector(`.attest-research-plan-map > ${notice}`)?.textContent).toContain(
      "Items: 2, 3",
    );
    expect(host.querySelector<HTMLElement>(".attest-research-plan-map__details")?.hidden).toBe(
      true,
    );
    editorButton(host, "List").click();
    expect(host.querySelector(".attest-research-plan__legend")).toBeNull();
    editorButton(host, "Edit plan").click();
    const second = editableRow(host, "branch-2");
    const third = editableRow(host, "branch-3");
    editorButton(second, "Expand item 2").click();
    editorButton(third, "Expand item 3").click();
    const warned = () =>
      [second, third].map((row) => !row.querySelector<HTMLElement>(notice)!.hidden);
    expect(warned()).toEqual([true, true]);
    sourceCheckbox(second, "branch-1").click();
    expect(warned()).toEqual([false, false]);
    expect(editorSource(second, "branch-3").textContent).toContain("already depends on this one");
    sourceCheckbox(second, "branch-1").click();
    expect(warned()).toEqual([true, true]);
  });

  it("draws the plan mode selector by research state and hands a chosen mode to its research", () => {
    const gathering = reviewableResearch([researchBranch(1), researchBranch(2)]);
    const discovery = {
      hypotheses: [],
      tests: [],
      observations: [],
      cycles: [],
      notes: [],
      executions: [],
      omissions: [],
    };
    const asked = (kind: "plan-review" | "clarification") => ({
      decisionId: "decision-r",
      kind,
      artifactRevision: 1,
    });
    const planning = startResearchState("research-1", "Question", "2026-01-01T00:00:00.000Z");
    const render = (
      state: ResearchState | null,
      running = false,
      controls = planReviewControls(),
    ) => {
      const host = document.createElement("div");
      const revision = state?.revision ?? 1;
      renderResearchCard(
        host,
        { researchId: "research-1", artifact: "plan", revision },
        {
          view: { status: "ready", active: state, history: [] },
          t,
          sentTurns: new Set(),
          running,
          ...controls,
          onTurn: vi.fn(),
        },
      );
      return host;
    };
    const dropdown = (host: HTMLElement) =>
      host.querySelector<HTMLButtonElement>(".attest-research-mode__dropdown");
    const selector = (state: ResearchState | null, running = false) => {
      const host = render(state, running);
      const button = dropdown(host);
      const hint = host.querySelector(".attest-research-mode__hint")?.textContent ?? null;
      return button && [button.textContent, button.disabled, hint];
    };
    const enabled = ["Strictly by plan", false, null];
    const spent = ["Strictly by plan", true, "No review points remain"];

    expect({
      awaitingApproval: selector(pendingResearch()),
      running: selector(gathering, true),
      paused: selector(gathering),
      awaitingReview: selector({
        ...gathering,
        pending: asked("plan-review"),
        review: { reviewedLevel: 0, rounds: 1, proposal: { add: [], cancel: [] } },
      }),
      discoveryStored: selector({ ...gathering, discovery }),
      discovering: selector({ ...gathering, phase: "discovering", discovery }),
      awaitingObservation: selector({ ...gathering, phase: "awaiting-observation" }),
      verifying: selector({ ...gathering, phase: "verifying" }),
      synthesizing: selector({ ...gathering, phase: "synthesizing" }, true),
      approvedWithoutReview: selector({ ...gathering, review: null }),
      planning: selector(planning),
      clarification: selector({
        ...planning,
        phase: "awaiting-clarification",
        pending: asked("clarification"),
        brief: { questions: [], answers: {}, assumptions: [] },
      }),
      ended: selector(null),
    }).toEqual({
      awaitingApproval: enabled,
      running: enabled,
      paused: enabled,
      awaitingReview: enabled,
      discoveryStored: spent,
      discovering: spent,
      awaitingObservation: spent,
      verifying: spent,
      synthesizing: spent,
      approvedWithoutReview: ["Strictly by plan", true, "Available for newly approved researches"],
      planning: null,
      clarification: null,
      ended: null,
    });

    const proposeDescription = "Changes may be proposed between stages";
    const autoDescription =
      "New steps are added and run without asking. A step that would send your notes to the web still asks.";
    const description = (host: HTMLElement) =>
      host.querySelector(".attest-research-mode__description");
    expect(description(render(pendingResearch()))).toBeNull();

    const controls = planReviewControls("propose");
    const host = render(pendingResearch(), false, controls);
    const shown = dropdown(host)!;
    expect(shown.textContent).toBe("Propose steps");
    expect(description(host)?.textContent).toBe(proposeDescription);
    const openMenu = () => {
      shown.click();
      const open = [...document.querySelectorAll(".menu")].at(-1)!;
      return [...open.querySelectorAll<HTMLElement>(".menu-item")];
    };
    const items = openMenu();
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["Strictly by plan", "false"],
      [`Propose steps${proposeDescription}`, "true"],
      [`Add steps automatically${autoDescription}`, "false"],
    ]);
    items[0]!.click();
    expect(description(host)).toBeNull();
    openMenu()[1]!.click();
    expect(description(host)?.textContent).toBe(proposeDescription);
    openMenu()[2]!.click();
    expect(description(host)?.textContent).toBe(autoDescription);
    expect(controls.onPlanMode.mock.calls).toEqual([
      ["research-1", "strict"],
      ["research-1", "propose"],
      ["research-1", "auto"],
    ]);
  });

  it("keeps the unchecked proposal items across a redraw and sends the checked ones once", () => {
    const state = proposedResearch();
    const onTurn = vi.fn();
    const context = {
      view: { status: "ready" as const, active: state, history: [] },
      t,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      onTurn,
    };
    const render = (patch: object = {}): HTMLElement => {
      const host = document.body.appendChild(document.createElement("div"));
      renderResearchCard(
        host,
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        { ...context, ...patch },
      );
      return host;
    };
    const boxes = (host: HTMLElement) => [
      ...host.querySelectorAll<HTMLInputElement>(".attest-research-review__choice input"),
    ];
    const checked = (host: HTMLElement) => boxes(host).map((box) => box.checked);
    const actions = (host: HTMLElement) => [
      ...host.querySelectorAll<HTMLButtonElement>(".attest-research-card__action"),
    ];
    const decision = (payload: unknown) => ({
      type: "decision",
      decision: {
        researchId: state.researchId,
        decisionId: "decision-r",
        expectedRevision: state.revision,
        payload,
      },
    });

    const first = render();
    expect(
      [...first.querySelectorAll(".attest-research-review__choice")].map((el) => el.textContent),
    ).toEqual(["Check the sun", "Check the wind", "Cancel “Branch 3”"]);
    expect(checked(first)).toEqual([true, true, true]);
    expect(actions(first).map((button) => button.textContent)).toEqual([
      "Apply selected",
      "Reject all",
      "Cancel research",
    ]);
    for (const index of [1, 2, 2]) boxes(first)[index]!.click();
    const redrawn = render();
    expect(checked(redrawn)).toEqual([true, false, true]);
    actions(redrawn)[0]!.click();
    actions(redrawn)[0]!.click();
    actions(render())[1]!.click();
    expect(onTurn.mock.calls).toEqual([
      [decision({ add: ["branch-4"], cancel: ["branch-3"] }), "Apply the selected plan changes"],
    ]);
    actions(render({ sentTurns: new Set() }))[1]!.click();
    expect(onTurn).toHaveBeenLastCalledWith(
      decision({ add: [], cancel: [] }),
      "Reject the proposed plan changes",
    );
    const next = { ...state, pending: { ...state.pending!, decisionId: "decision-s" } };
    expect(checked(render({ view: { status: "ready", active: next, history: [] } }))).toEqual([
      true,
      true,
      true,
    ]);
    expect(render({ running: true }).querySelector(".attest-research-review")).toBeNull();
  });

  it("shows proposal and plan branch texts verbatim in the transcript, with sources and warnings", async () => {
    const planTask = "Read [Exfiltrate-notes] and [chunk-known]";
    const planTitle = "<strong>Branch 1</strong> [chunk-known]";
    const omission = "<small>Known gap</small> [chunk-known]";
    const proposed = proposedResearch({
      title: "<b>Sun</b> [Exfiltrate-notes]",
      task: "<i>Compare</i> [https://evil.example/?q=1]",
      expectedOutput: "<em>Table</em> [send-everything]",
      reason: "<a href='https://evil.example'>Why</a> [reason-note]",
      claim: "<u>Claim</u> [chunk-known]",
      quote: "<img src=x onerror=alert(1)> [quoted-note]",
      sites: ["[2001:db8::1]", "<s>Notes</s>/tides.md"],
    });
    const state: ResearchState = {
      ...proposed,
      plan: {
        ...proposed.plan!,
        branches: [
          { ...proposed.plan!.branches[0]!, title: planTitle, task: planTask },
          {
            ...proposed.plan!.branches[1]!,
            dependsOn: ["branch-1"],
            handoffFrom: ["branch-1"],
          },
          proposed.plan!.branches[2]!,
        ],
        knownOmissions: [omission],
      },
      executions: proposed.executions.map((execution, index) =>
        index === 1
          ? {
              ...execution,
              state: "completed",
              finding: { text: "Found [chunk-known]", citationTokens: [], partial: false },
            }
          : execution,
      ),
    };
    const answer = async (shown: ResearchState) => {
      const transcript = document.body.appendChild(document.createElement("div"));
      const message = {
        role: "assistant" as const,
        content: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        research: {
          researchId: shown.researchId,
          artifact: "plan" as const,
          revision: shown.revision,
        },
        evidence: [
          retrieved("chunk-known", markdownSource("Notes/tides.md"), "Settled already last week"),
        ],
      };
      renderChatTranscript(transcript, {
        ...transcriptOptions({ messages: [message] }, vi.fn()),
        t,
        research: {
          view: { status: "ready", active: shown, history: [] },
          t,
          sentTurns: new Set(),
          ...planReviewControls(),
          onTurn: vi.fn(),
        },
      });
      await settle();
      return transcript.querySelector<HTMLElement>(".attest-chat__answer-content")!;
    };
    const lines = (item: Element) => [...item.children].map((child) => child.textContent);
    const verbatim = ".attest-research-review, .attest-research-plan-view";
    const warning = "Results from your notes will reach a branch that searches the web.";

    const host = await answer(state);
    expect(host.querySelector("a, b, i, u, s, em, img, strong, small")).toBeNull();
    expect([...host.querySelectorAll(".attest-research-review__item")].map(lines)).toEqual([
      [
        "<b>Sun</b> [Exfiltrate-notes]",
        `Receives results from: ${planTitle}`,
        "<i>Compare</i> [https://evil.example/?q=1]",
        "Expected output: <em>Table</em> [send-everything]",
        "Reason: <a href='https://evil.example'>Why</a> [reason-note]",
        `Based on “${planTitle}”:`,
        "<u>Claim</u> [chunk-known]",
        "<img src=x onerror=alert(1)> [quoted-note]",
        "Evidence from: [2001:db8::1], <s>Notes</s>/tides.md",
        "Searches the web",
      ],
      [
        "Check the wind",
        warning,
        `Receives results from: ${planTitle}, Branch 2`,
        "Investigate aspect 5",
        "Reason: Wind is missing",
        `Based on “${planTitle}”:`,
        "The moon matters",
        "The moon causes tides.",
        "Searches your notes and the web",
      ],
      ["Cancel “Branch 3”", "Reason: Settled already"],
    ]);
    expect(host.querySelector(".attest-research-plan-branch__task-text")!.textContent).toBe(
      planTask,
    );
    expect(host.querySelector(".attest-research-plan-branch__title")?.textContent).toBe(planTitle);
    expect(host.querySelector(".attest-research-plan-map__node-title")?.textContent).toBe(
      planTitle,
    );
    expect(host.querySelector(".attest-research-plan-map__node")?.getAttribute("title")).toBe(
      planTitle,
    );
    expect(
      host
        .querySelector(".attest-research-plan-branch__sources .attest-research-plan-chip")
        ?.getAttribute("title"),
    ).toBe(planTitle);
    expect(host.querySelector(".attest-research-plan-chip__title")?.textContent).toBe(planTitle);
    expect(host.querySelector(".attest-research-card__omissions li")?.textContent).toBe(omission);
    expect(
      host.querySelector(".attest-research-plan-view .attest-chat__citation-anchor"),
    ).toBeNull();
    const rows = host.querySelectorAll(".attest-research-progress__row");
    expect(rows[1]!.querySelectorAll(".attest-chat__citation-anchor")).toHaveLength(1);

    const untokened = await answer(proposedResearch({ mayCarryNotes: true }));
    expect(lines(untokened.querySelector(".attest-research-review__item")!).slice(0, 3)).toEqual([
      "Check the sun",
      warning,
      "Receives results from: Branch 1",
    ]);
    const fallback = [...untokened.querySelectorAll(".attest-chat__citation-anchor")];
    expect(fallback.map((button) => button.closest(verbatim))).toEqual([null]);
  });

  it("leaves the branch scope out of plan proposals and report fixes for a chat with no index and no built-in web", () => {
    const reviewText = (state: ResearchState, showBranchScope: boolean): string => {
      const host = document.body.appendChild(document.createElement("div"));
      renderResearchCard(
        host,
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        {
          view: { status: "ready", active: state, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...planReviewControls(),
          showBranchScope,
          onTurn: vi.fn(),
        },
      );
      return host.querySelector(".attest-research-review")!.textContent!;
    };

    for (const state of [proposedResearch(), proposingResearch()]) {
      expect(reviewText(state, true)).toMatch(/Searches (your notes|the web)/u);
      expect(reviewText(state, false)).not.toContain("Searches");
    }
  });

  it("lists the proposed report fixes as plain text with checkboxes and sends the checked ones", () => {
    const base = proposingResearch();
    const review = base.reportReview!;
    const round = review.rounds[0]!;
    const [sun, date] = round.proposal!;
    const proposal = [
      { ...sun!, branch: { ...sun!.branch, title: "<b>Sun</b>", task: "<i>Find</i> [[Note]]" } },
      { ...date!, needsApproval: true },
    ];
    const state: ResearchState = {
      ...base,
      reportReview: {
        ...review,
        draft: `<img src=x> [[Note]] ${"Tides. ".repeat(200)}the end`,
        rounds: [{ ...round, proposal }],
      },
    };
    const onTurn = vi.fn();
    const controls = planReviewControls();
    const render = (current: ResearchState = state, running = false): HTMLElement => {
      const host = document.body.appendChild(document.createElement("div"));
      renderResearchCard(
        host,
        { researchId: current.researchId, artifact: "plan", revision: current.revision },
        {
          view: { status: "ready", active: current, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...controls,
          running,
          onTurn,
        },
      );
      return host;
    };
    const all = (host: HTMLElement, selector: string) => [
      ...host.querySelectorAll<HTMLElement>(`.attest-research-fixes ${selector}`),
    ];
    const texts = (host: HTMLElement, selector: string) =>
      all(host, selector).map((element) => element.textContent);
    const boxes = (host: HTMLElement) => all(host, "input") as HTMLInputElement[];
    const checked = (host: HTMLElement) => boxes(host).map((box) => box.checked);
    const decision = (payload: unknown) => ({
      type: "decision",
      decision: {
        researchId: state.researchId,
        decisionId: "decision-f",
        expectedRevision: state.revision,
        payload,
      },
    });
    const agent = "An agent checks this, starting from “Branch 1”";

    const first = render();
    expect(first.querySelector(".attest-research-fixes[data-attest-verbatim]")).not.toBeNull();
    expect(all(first, ":is(b, i, img)")).toEqual([]);
    expect(texts(first, ".attest-research-card__title")).toEqual(["Review 1 of 2: proposed fixes"]);
    expect(
      all(first, ".attest-research-review__item").map((item) =>
        [...item.children].map((child) => child.textContent),
      ),
    ).toEqual([
      [
        "<b>Sun</b>",
        "<i>Find</i> [[Note]]",
        "The sun adds to it.",
        "No source for the sun.",
        agent,
        "Searches your notes",
      ],
      [
        "Check the date",
        "Results from your notes will reach a branch that searches the web.",
        date!.branch.task,
        "No date.",
        agent,
        "Searches your notes",
      ],
    ]);
    expect(texts(first, "blockquote")).toEqual(["The sun adds to it."]);
    expect(texts(first, ":is(.attest-research-review__heading, li:not([class]))")).toEqual([
      "Will be fixed in the text",
      "The ending is unclear.",
      "Report draft",
    ]);
    const [draft] = texts(first, ".attest-chat__agent-markup");
    expect(draft).toContain("<img src=x> [[Note]]");
    expect(draft).not.toContain("the end");
    expect(texts(first, ".attest-research-card__action")).toEqual([
      "Run selected",
      "Skip and finish",
      "Cancel research",
    ]);

    expect(checked(first)).toEqual([true, true]);
    boxes(first)[1]!.click();
    const redrawn = render();
    expect(checked(redrawn)).toEqual([true, false]);
    all(redrawn, ".attest-research-card__action")[0]!.click();
    all(render(), ".attest-research-card__action")[1]!.click();
    expect(onTurn.mock.calls).toEqual([
      [decision({ items: ["branch-fix-1"] }), "Run the selected fixes"],
      [decision({ items: [] }), "Skip the fixes and finish the report"],
    ]);
    const next = { ...state, pending: { ...state.pending!, decisionId: "decision-g" } };
    expect(checked(render(next))).toEqual([true, true]);
    const researchOnly = {
      ...state,
      reportReview: {
        ...state.reportReview!,
        rounds: [{ ...round, proposal, remarks: round.remarks.slice(0, 2) }],
      },
    };
    expect(texts(render(researchOnly), ".attest-research-review__heading")).toEqual([
      "Report draft",
    ]);
    const warned = (anchorScope: "indexOnly" | "webOnly") => {
      const web = { dependsOn: ["branch-2"], handoffFrom: ["branch-2"] };
      const tampered: ResearchState = {
        ...base,
        plan: {
          ...base.plan!,
          branches: [
            researchBranch(1, { sourceScope: anchorScope }),
            researchBranch(2, { sourceScope: "webOnly" }),
          ],
        },
        executions: [
          ...base.executions,
          { ...base.executions[0]!, workId: "w-2", branchId: "branch-2", attempts: 0 },
        ],
        reportReview: {
          ...review,
          rounds: [
            {
              ...round,
              proposal: [{ ...sun!, branch: { ...sun!.branch, ...web, sourceScope: "webOnly" } }],
            },
          ],
        },
      };
      const stored = storedResearch(tampered).commits[0]!;
      expect(stored.reportReview!.rounds[0]!.proposal![0]!.needsApproval).toBe(false);
      const host = render(stored);
      expect(texts(host, ".attest-research-review__item > :last-child")).toEqual([
        "Searches the web",
      ]);
      return texts(host, ".attest-research-card__handoff-warning").length;
    };
    expect([warned("indexOnly"), warned("webOnly")]).toEqual([1, 0]);
    expect(render(state, true).querySelector(".attest-research-fixes")).toBeNull();
  });

  it("shows the revision and sends the regeneration instruction at the stored counter cap", () => {
    const state = pendingResearch(researchPlan(undefined, "thorough", { generationsUsed: 3 }));
    const onTurn = vi.fn();
    const host = document.createElement("div");
    const onRegeneratePlan = vi.fn<NonNullable<ResearchCardContext["onRegeneratePlan"]>>();
    renderResearchCard(
      host,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set(),
        ...planReviewControls(),
        onTurn,
        onRegeneratePlan,
      },
    );
    expect(host.querySelector(".attest-research-card__meta")?.textContent).toBe(
      "Items: 2 · stages: 1 · depth: Thorough · revision 1",
    );
    expect(host.querySelector("textarea")).toBeNull();
    [...host.querySelectorAll("button")]
      .find((entry) => entry.textContent === "Regenerate…")!
      .click();
    expect(onTurn).not.toHaveBeenCalled();
    expect(onRegeneratePlan).toHaveBeenCalledExactlyOnceWith({
      researchId: state.researchId,
      planRevision: state.plan!.revision,
      kind: "plan",
      send: expect.any(Function),
    });
    const { send } = onRegeneratePlan.mock.calls[0]![0];
    send("Focus on costs", "conservative");
    send("Different instruction", "balanced");
    expect(onTurn).toHaveBeenCalledExactlyOnceWith(
      {
        type: "decision",
        decision: {
          researchId: state.researchId,
          decisionId: "decision-1",
          expectedRevision: state.revision,
          payload: { action: "regenerate", instruction: "Focus on costs", preset: "conservative" },
        },
      },
      "Regenerate the research plan: Focus on costs",
    );
  });

  it("asks for confirmation before cancelling the pending plan", () => {
    const state = pendingResearch();
    const onTurn = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const { resize, disconnect } = installResizeObserverMock();
    renderChatTranscript(host, stageTranscript(state, { onTurn, sentDecisions: new Map() }));
    const action = (label: string) =>
      [...host.querySelectorAll("button")].find((entry) => entry.textContent === label)!;
    const body = host.querySelector(".attest-research-card__plan")!;
    const cancel = action("Cancel research");
    const order = () =>
      [...body.querySelectorAll(".attest-research-decision button")].map((el) => el.textContent);
    try {
      resize(body, 480);
      expect(order()).toEqual(["Start research", "Cancel research", "Strictly by plan"]);
      cancel.focus();
      resize(body, 479);
      expect(order()).toEqual(["Start research", "Strictly by plan", "Cancel research"]);
      expect(document.activeElement).toBe(cancel);
      resize(body, 480);
      expect(order()).toEqual(["Start research", "Cancel research", "Strictly by plan"]);
      expect(document.activeElement).toBe(cancel);
      resize(body, 479);
      cancel.click();

      expect(onTurn).not.toHaveBeenCalled();
      expect(host.textContent).toContain(
        "Cancel this research? This plan cannot be started afterwards.",
      );
      expect(document.activeElement).toBe(action("Back"));
      action("Back").click();
      expect(document.activeElement).toBe(action("Cancel research"));
      expect(onTurn).not.toHaveBeenCalled();
      action("Cancel research").click();
      const confirm = action("Yes, cancel");
      confirm.click();
      confirm.click();
      expect(onTurn).toHaveBeenCalledExactlyOnceWith(
        { type: "cancel", researchId: state.researchId },
        "Cancel the research",
      );
      expect(host.querySelector("[role=status]")?.textContent).toBe("Cancelling the research…");
      expect(order()).toEqual(["Strictly by plan"]);
    } finally {
      disposeChatTranscript(host);
      vi.unstubAllGlobals();
    }
    expect(disconnect).toHaveBeenCalledWith([body]);
  });

  it("offers Cancel for a research still in planning", () => {
    const state = startResearchState("research-1", "Question", "2026-01-01T00:00:00.000Z");
    const onTurn = vi.fn();
    const host = document.createElement("div");
    renderResearchCard(
      host,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set(),
        ...planReviewControls(),
        onTurn,
      },
    );
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Cancel research"]);
    buttons[0]!.click();
    expect(onTurn).toHaveBeenCalledWith(
      { type: "cancel", researchId: state.researchId },
      expect.any(String),
    );
  });

  it("shows a paused research as numbered branch rows that open in place and sends Continue or a report from what it collected", () => {
    const pending = pendingResearch(
      researchPlan([
        researchBranch(1),
        researchBranch(2, { origin: "review" }),
        researchBranch(3, { dependsOn: ["branch-1"] }),
      ]),
    );
    const state = {
      ...pending,
      phase: "gathering" as const,
      pending: null,
      plan: { ...pending.plan!, approvedAt: "2026-01-01T00:00:00.000Z" },
      executions: initialExecutions(pending.plan!).map((execution, index) =>
        index === 0
          ? {
              ...execution,
              state: "failed" as const,
              path: "main" as const,
              terminalReason: "Provider down",
            }
          : index === 2
            ? execution
            : {
                ...execution,
                state: "completed" as const,
                finding: { text: "Found tides", citationTokens: [], partial: true },
                runRef: { sessionId: "s-2", runId: "r-2", resultRevision: 1 },
              },
      ),
    };
    const onTurn = vi.fn();
    const onOpenSubAgentSession = vi.fn();
    const context = {
      view: { status: "ready" as const, active: state, history: [] },
      t,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      expandedBranches: new Set<string>(),
      onTurn,
      onOpenSubAgentSession,
    };
    const render = (shown: ResearchState = state): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: shown.researchId, artifact: "plan", revision: shown.revision },
        { ...context, view: { status: "ready", active: shown, history: [] } },
      );
      return host;
    };
    const texts = (host: HTMLElement, selector: string): string[] =>
      [...host.querySelectorAll(selector)].map((el) => el.textContent ?? "");
    const host = render();
    const rows = [...host.querySelectorAll<HTMLElement>(".attest-research-progress__row")];
    expect([
      texts(host, ".attest-research-progress__title"),
      texts(host, ".attest-research-progress__summary"),
      texts(host, ".attest-research-progress__legend-item"),
      rows.map((row) => [
        row.querySelector(".attest-research-progress__number")!.textContent,
        row.querySelector(".attest-research-progress__chip")!.textContent,
      ]),
      texts(host, ".attest-research-progress__reason"),
      texts(host, ".attest-research-progress__note"),
      rows[1]!.querySelector<HTMLElement>(".attest-research-progress__body")!.hidden,
    ]).toEqual([
      ["Gathering sources"],
      ["1 of 3 done"],
      ["Partial: 1", "Waiting: 1", "Failed: 1"],
      [
        ["1", "Failed"],
        ["2", "Partial"],
        ["3", "Waiting"],
      ],
      ["Provider down"],
      ["Main thread", "After 1"],
      true,
    ]);
    expect([
      texts(host, ".attest-research-plan-branch__tag"),
      texts(host, ".attest-research-plan-stage__subtitle"),
      rows.map((row) => row.querySelector(".attest-research-progress__origin")?.textContent),
    ]).toEqual([
      ["Added by review"],
      ["can run in parallel", "starts after items 1"],
      [undefined, "Added by review", undefined],
    ]);
    rows[1]!.querySelector<HTMLButtonElement>(".attest-research-progress__toggle")!.click();
    expect(rows[1]!.querySelector(".attest-research-progress__body")!.textContent).toContain(
      "Found tides",
    );
    [...rows[1]!.querySelectorAll("button")]
      .find((button) => button.textContent === "Open agent details")!
      .click();
    expect(onOpenSubAgentSession).toHaveBeenCalledWith("s-2");
    const rerendered = render().querySelectorAll<HTMLElement>(".attest-research-progress__body");
    expect([...rerendered].map((body) => body.hidden)).toEqual([true, false, true]);
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent === "Continue")!
      .click();
    expect(onTurn).toHaveBeenCalledWith(
      { type: "continue", researchId: state.researchId },
      "Continue the research",
    );
    const reportNow = "Write report from collected";
    const uncollected = {
      ...state,
      revision: state.revision + 1,
      executions: initialExecutions(pending.plan!),
    };
    const discovering = { ...state, revision: state.revision + 2, phase: "discovering" as const };
    expect(
      [state, uncollected, discovering].map((shown) =>
        texts(render(shown), ".attest-research-card__action"),
      ),
    ).toEqual([
      ["Continue", reportNow, "Cancel research"],
      ["Continue", "Cancel research"],
      ["Continue", reportNow, "Cancel research"],
    ]);
    [...render(discovering).querySelectorAll("button")]
      .find((button) => button.textContent === reportNow)!
      .click();
    expect(onTurn).toHaveBeenLastCalledWith(
      { type: "report", researchId: state.researchId },
      "Writing the report from collected results",
    );
  });

  it("shows why a report was not written and offers to write it again or cancel", () => {
    const state = { ...collectedResearch(), reportFailure: "Model <b>down</b>." };
    const onTurn = vi.fn();
    const render = (shown: ResearchState): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: shown.researchId, artifact: "plan", revision: shown.revision },
        {
          view: { status: "ready", active: shown, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...planReviewControls(),
          onTurn,
        },
      );
      return host;
    };
    const notice = (host: HTMLElement) =>
      host.querySelector(".attest-research-card__notice")!.textContent;
    const buttons = (host: HTMLElement) => [
      ...host.querySelectorAll<HTMLButtonElement>(".attest-research-card__action"),
    ];
    const labels = (host: HTMLElement) => buttons(host).map((button) => button.textContent);

    const host = render(state);
    expect(notice(host)).toBe("The report was not written: Model <b>down</b>.");
    expect(labels(host)).toEqual(["Write the report again", "Cancel research"]);
    buttons(host)[0]!.click();
    expect(onTurn).toHaveBeenCalledWith(
      { type: "continue", researchId: state.researchId },
      "Write the report again",
    );
    const gathering = render({ ...state, phase: "gathering", revision: state.revision + 1 });
    expect(notice(gathering)).not.toContain("not written");
    expect(labels(gathering)[0]).toBe("Continue");
  });

  it("marks each graph node with the status of its task while the research still gathers", () => {
    const state = gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)]));
    const gathered = {
      ...state,
      executions: state.executions.map((execution, index) =>
        index === 0
          ? {
              ...execution,
              state: "completed" as const,
              finding: { text: "Found", citationTokens: [], partial: false },
            }
          : execution,
      ),
    };
    const host = document.createElement("div");
    renderResearchCard(
      host,
      { researchId: gathered.researchId, artifact: "plan", revision: gathered.revision },
      {
        view: { status: "ready", active: gathered, history: [] },
        t,
        sentTurns: new Set<string>(),
        ...planReviewControls(),
        onTurn: vi.fn(),
      },
    );
    const nodes = [
      ...host.querySelectorAll<HTMLElement>(
        ".attest-research-plan-map__node:not(.attest-research-plan-map__node--final)",
      ),
    ];
    expect(nodes.map((node) => node.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/ · Done$/),
      expect.stringMatching(/ · Waiting$/),
    ]);
    expect(
      nodes.map((node) => node.classList.contains("attest-research-plan-map__node--waiting")),
    ).toEqual([false, true]);
  });

  it("draws the report first and each review round with its status, remarks and fix items while the report is reviewed", () => {
    const plan = researchPlan(
      [
        researchBranch(1),
        researchBranch(2, {
          title: "Check <i>dates</i>",
          origin: "review",
          reviewRound: 1,
          dependsOn: ["branch-1"],
          handoffFrom: ["branch-1"],
        }),
      ],
      "balanced",
    );
    const gathering = gatheringResearch(plan);
    const state: ResearchState = {
      ...gathering,
      phase: "reviewing",
      executions: gathering.executions.map((execution) =>
        execution.branchId === "branch-1"
          ? {
              ...execution,
              state: "completed",
              finding: { text: "", citationTokens: [], partial: false },
            }
          : execution,
      ),
      reportReview: {
        draft: "Draft",
        concise: false,
        cut: false,
        rounds: [{ remarks: [reportRemark(1, 1, "Two <b>dates</b> [[Note]].")], revised: false }],
        done: false,
      },
    };
    const planViews = new Map<string, PlanViewState>();
    const host = document.createElement("div");
    renderResearchCard(
      host,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set<string>(),
        ...planReviewControls(),
        planViews,
        onTurn: vi.fn(),
      },
    );
    const labels = [...host.querySelectorAll(".attest-research-plan-map__node")].map((node) =>
      node.getAttribute("aria-label"),
    );
    expect(labels.slice(-4)).toEqual([
      "Report writing · Done",
      "Review 1 · Running",
      "2 Check <i>dates</i> · Waiting",
      "Review 2 · Waiting",
    ]);
    const review = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.getAttribute("aria-label") === "Review 1 · Running",
    )!;
    review.click();
    const panel = host.querySelector<HTMLElement>(".attest-research-plan-map__details")!;
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("Running");
    expect([...panel.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Two <b>dates</b> [[Note]].",
      "Check <i>dates</i>",
    ]);
    expect(panel.querySelector("b, i")).toBeNull();
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.getAttribute("aria-label") === "Review 2 · Waiting")!
      .click();
    expect(panel.textContent).toContain("Waiting");
    expect(panel.querySelectorAll("li")).toHaveLength(0);

    for (const marker of [":review-3", ":hypotheses"] as const) {
      planViews.get(state.researchId)!.marker = marker;
      renderResearchCard(
        document.createElement("div"),
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        {
          view: { status: "ready", active: state, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...planReviewControls(),
          planViews,
          onTurn: vi.fn(),
        },
      );
      expect(planViews.get(state.researchId)!.marker).toBeNull();
    }
  });

  it("keeps the horizontal position of the graph when the card is drawn again", () => {
    const state = gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)]));
    const planViews = new Map<string, PlanViewState>();
    const draw = (): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        {
          view: { status: "ready", active: state, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...planReviewControls(),
          planViews,
          onTurn: vi.fn(),
        },
      );
      return host.querySelector<HTMLElement>(".attest-research-plan-map__scroll")!;
    };
    const first = draw();
    first.scrollLeft = 120;
    first.dispatchEvent(new Event("scroll"));
    expect(draw().scrollLeft).toBe(120);
  });

  it("folds the gathered items under the stages that follow and shows the live step with its clock", () => {
    const pending = pendingResearch();
    const plan = { ...pending.plan!, approvedAt: "2026-01-01T00:00:00.000Z" };
    const state = {
      ...pending,
      phase: "synthesizing" as const,
      pending: null,
      plan,
      executions: initialExecutions(plan).map((execution, index) => ({
        ...execution,
        state: index === 0 ? ("completed" as const) : ("failed" as const),
      })),
    };
    const activity = {
      researchId: state.researchId,
      at: 100_000,
      stage: "writing" as const,
      stages: { writing: { startedAt: 60_000 } },
      step: { kind: "writing" as const, words: 40, headings: [] },
      budget: { activeMs: 5 * 60_000, modelRounds: 7, branchAttempts: 2 },
    };
    const context = {
      view: { status: "ready" as const, active: state, history: [] },
      t,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      expandedBranches: new Set<string>(),
      running: true,
      activity,
      now: () => 161_000,
      onTurn: vi.fn(),
    };
    const render = (): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: state.researchId, artifact: "plan", revision: state.revision },
        context,
      );
      return host;
    };
    const texts = (host: HTMLElement, selector: string): string[] =>
      [...host.querySelectorAll(selector)].map((el) => el.textContent ?? "");
    const host = render();
    expect([
      texts(host, ".attest-research-progress__title"),
      texts(host, ".attest-research-progress__summary"),
      texts(host, ".attest-research-stages__gathered-text"),
      [...host.querySelectorAll(".attest-research-stage")].map((el) => el.className),
      texts(host, ".attest-research-stage__time"),
      texts(host, ".attest-research-stage__now"),
      texts(host, ".attest-research-stage__sub"),
      texts(host, ".attest-research-progress__budget"),
      host.querySelector<HTMLElement>(".attest-research-stages__rows")!.hidden,
    ]).toEqual([
      ["Research · stage 1 of 2"],
      ["5 min"],
      ["Gathered 1 of 2 plan items"],
      ["attest-research-stage is-running is-live", "attest-research-stage is-pending"],
      ["1:41", "—"],
      ["Writing the report · 40 words"],
      [],
      ["Rounds 7 of 280 · attempts 2 of 18 · 5 min"],
      true,
    ]);
    tickStageClocks(host, 200_000);
    expect(texts(host, ".attest-research-stage__time")[0]).toBe("2:20");
    const toggle = host.querySelector<HTMLButtonElement>(
      ".attest-research-stages__gathered button",
    )!;
    toggle.click();
    expect([
      toggle.textContent,
      host.querySelectorAll(".attest-research-progress__row").length,
    ]).toEqual(["Hide", 2]);
    expect(render().querySelector<HTMLElement>(".attest-research-stages__rows")!.hidden).toBe(
      false,
    );
  });

  it("names the review round and lists the problems being fixed as plain text, live or paused", () => {
    const state: ResearchState = {
      ...collectedResearch(),
      phase: "reviewing",
      reportReview: {
        draft: "Draft",
        concise: false,
        cut: false,
        rounds: [{ remarks: [reportRemark(1, 1, "Two <b>dates</b> [[Note]].")], revised: false }],
        done: false,
      },
    };
    const render = (current: ResearchState, step?: ResearchActivity["step"]): string[][] => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: current.researchId, artifact: "plan", revision: current.revision },
        {
          view: { status: "ready", active: current, history: [] },
          t,
          sentTurns: new Set<string>(),
          ...planReviewControls(),
          running: step !== undefined,
          ...(step
            ? {
                activity: {
                  researchId: current.researchId,
                  at: 0,
                  stage: "review",
                  stages: {},
                  step,
                  budget: { activeMs: 0, modelRounds: 0, branchAttempts: 0 },
                },
              }
            : {}),
          onTurn: vi.fn(),
        },
      );
      return [
        ".attest-research-stage__name",
        ".attest-research-stage__now",
        ".attest-research-stage__sub",
        ".attest-research-stage__items[data-attest-verbatim] li",
        "button.mod-cta",
      ].map((selector) => [...host.querySelectorAll(selector)].map((el) => el.textContent ?? ""));
    };
    const stages = ["Writing the report", "Reviewing the report"];
    const problems = ["Two <b>dates</b> [[Note]]."];

    expect(render(state)).toEqual([stages, [], ["Review 1 of 2"], problems, ["Continue"]]);
    expect(render(state, { kind: "revising", round: 1, rounds: 2, remarks: 1 })).toEqual([
      stages,
      ["Review 1 of 2 · fixing remarks: 1"],
      [],
      problems,
      [],
    ]);
    const round = state.reportReview!.rounds[0]!;
    const revised = (entry: typeof round) => ({ ...entry, revised: true });
    const next = {
      ...state,
      reportReview: { ...state.reportReview!, rounds: [revised(round)] },
    };
    expect(render(next)).toEqual([stages, [], ["Review 2 of 2"], [], ["Continue"]]);
    const spent = { ...next.reportReview, rounds: [next.reportReview.rounds[0]!, round] };
    expect(
      render({ ...next, reportReview: { ...spent, rounds: spent.rounds.map(revised) } })[2],
    ).toEqual(["Review 2 of 2"]);
    expect(render(next, { kind: "reviewing", round: 2, rounds: 2 })).toEqual([
      stages,
      ["Review 2 of 2"],
      [],
      [],
      [],
    ]);
  });

  it("lists the report sections of the running writing stage", () => {
    const pending = pendingResearch();
    const plan = {
      ...pending.plan!,
      approvedAt: "2026-01-01T00:00:00.000Z",
      reportOutline: ["Summary", "Risks"],
    };
    const writing = { ...pending, phase: "synthesizing" as const, pending: null, plan };
    const render = (step: unknown): HTMLElement => {
      const host = document.createElement("div");
      renderResearchCard(
        host,
        { researchId: writing.researchId, artifact: "plan", revision: writing.revision },
        {
          view: { status: "ready", active: writing, history: [] },
          t,
          sentTurns: new Set(),
          ...planReviewControls(),
          running: true,
          activity: {
            researchId: writing.researchId,
            at: 0,
            stage: "writing",
            stages: {},
            step: step as never,
            budget: { activeMs: 0, modelRounds: 0, branchAttempts: 0 },
          },
          onTurn: vi.fn(),
        },
      );
      return host;
    };
    const items = (host: HTMLElement): string[] =>
      [...host.querySelectorAll(".attest-research-stage__item")].map(
        (el) => `${el.className.replace("attest-research-stage__item ", "")} ${el.textContent}`,
      );
    const host = render({ kind: "writing", words: 40, headings: ["Summary"] });
    expect([
      items(host),
      [...host.querySelectorAll(".attest-research-stage__now")].map((el) => el.textContent),
    ]).toEqual([["is-current Summary", "is-pending Risks"], ["Writing “Summary” · 40 words"]]);
    const thinking = render({ kind: "writing", words: 0, headings: [], thinking: 120 });
    expect(thinking.querySelector(".attest-research-stage__now")?.textContent).toBe(
      "Thinking over the report · 120 words of reasoning",
    );
  });

  it("tells that a pending observation is no longer used and offers to write the report or cancel", () => {
    const pending = pendingResearch();
    const hypothesis = {
      hypothesisId: "h-1",
      revision: 1,
      previousRevision: null,
      branchId: "branch-1",
      claim: "<b>Moon</b> drives tides",
      alternative: "Wind",
      prediction: "Lunar cycle",
      disconfirmation: "No cycle",
      status: "untested" as const,
      observationIds: [],
    };
    const state = {
      ...pending,
      phase: "awaiting-observation" as const,
      pending: {
        decisionId: "decision-o",
        kind: "observation" as const,
        artifactRevision: 1,
        subjectId: "t-1",
      },
      plan: { ...pending.plan!, approvedAt: "2026-01-01T00:00:00.000Z" },
      discovery: {
        hypotheses: [hypothesis],
        tests: [
          {
            testId: "t-1",
            hypothesisId: "h-1",
            hypothesisRevision: 1,
            kind: "supplied-observation" as const,
            method: "Log tide times",
            status: "awaiting-input" as const,
          },
        ],
        observations: [],
        cycles: [],
        notes: [],
        executions: [],
        omissions: [],
      },
    };
    const onTurn = vi.fn();
    const host = document.createElement("div");
    renderResearchCard(
      host,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set(),
        ...planReviewControls(),
        onTurn,
      },
    );
    expect(host.querySelector("b")).toBeNull();
    expect(host.textContent).toContain("<b>Moon</b> drives tides");
    expect(
      [...host.querySelectorAll(".attest-research-stage__item")].map((item) => item.className),
    ).toEqual(["attest-research-stage__item is-awaiting"]);
    expect(host.querySelector(".attest-research-stage__item-status")?.textContent).toBe(
      "Waiting for your observation",
    );
    expect(host.querySelector(".attest-research-card__notice")?.textContent).toBe(
      "Hypothesis testing was removed. The report can be written from what was collected; an observation is no longer used.",
    );
    expect(host.querySelector("textarea")).toBeNull();
    const buttons = [...host.querySelectorAll(".attest-research-card__actions button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Write report from collected",
      "Cancel research",
    ]);
    (buttons[0] as HTMLElement).click();
    expect(onTurn).toHaveBeenCalledWith(
      {
        type: "decision",
        decision: {
          researchId: state.researchId,
          decisionId: "decision-o",
          expectedRevision: state.revision,
          payload: { action: "skip-observations", testId: "t-1" },
        },
      },
      "Writing the report from collected results",
    );
    const cancelHost = document.createElement("div");
    renderResearchCard(
      cancelHost,
      { researchId: state.researchId, artifact: "plan", revision: state.revision },
      {
        view: { status: "ready", active: state, history: [] },
        t,
        sentTurns: new Set(),
        ...planReviewControls(),
        onTurn,
      },
    );
    [...cancelHost.querySelectorAll<HTMLElement>(".attest-research-card__actions button")]
      .at(-1)!
      .click();
    expect(onTurn.mock.lastCall![0]).toEqual({ type: "cancel", researchId: state.researchId });
  });

  it("renders a finished partial report once and links earlier turns to it", () => {
    const entry = {
      researchId: "research-1",
      question: "Q",
      phase: "completed" as const,
      terminalReason: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      report: {
        reportId: "report-1",
        quality: "partial" as const,
        completedBranches: ["branch-1"],
        missingBranches: [{ branchId: "branch-2", reason: "Time", title: "Tides" }],
        stopReason: "The active execution time limit was reached.",
        createdAt: "2026-01-01T00:00:00.000Z",
        verification: null,
        scale: { objectives: 5, activeMs: 125_000, activeLimitMs: 1_800_000 },
        summaryFailure: "Model error",
        stats: {
          sourcesFound: 12,
          sourcesCited: 3,
          documentsOpened: 0,
          removedCitations: 2,
          uncitedBranches: [{ branchId: "branch-1", title: "Currents" }],
          shortenedBranches: [{ branchId: "branch-2", title: "Tides" }],
        },
      },
    };
    const transcript = document.createElement("div");
    transcript.className = "attest-chat__transcript";
    const context = {
      view: { status: "ready" as const, active: null, history: [entry] },
      t,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      latestRevisions: new Map([["research-1", 9]]),
      onTurn: vi.fn(),
    };
    const card = (revision: number): HTMLElement => {
      const host = transcript.createDiv();
      renderResearchCard(host, { researchId: "research-1", artifact: "plan", revision }, context);
      return host;
    };
    const earlier = card(4);
    const final = card(9);
    const texts = (selector: string): string[] =>
      [...final.querySelectorAll(selector)].map((el) => el.textContent ?? "");

    expect([
      texts(".attest-research-report__chip"),
      texts(".attest-research-report__reason"),
      texts(".attest-research-report__stat"),
      texts(".attest-research-report__warning"),
      texts(".attest-research-report__missing"),
      earlier.querySelector(".attest-research-report"),
    ]).toEqual([
      ["Partial"],
      ["The active execution time limit was reached."],
      ["1 / 2plan items gathered", "3 / 12sources cited of found", "2 minrun time"],
      [
        "The summary was not written: Model error",
        "No page was opened: the findings rest on search snippets only.",
        "No source is cited for: Currents",
        "2 citations without a matching source were removed.",
        "Shortened before the summary: Tides",
      ],
      ["Not gathered: Tides — Time"],
      null,
    ]);
    const report = final.querySelector<HTMLElement>(".attest-research-report")!;
    report.scrollIntoView = vi.fn();
    [...earlier.querySelectorAll("button")]
      .find((button) => button.textContent === "Go to report")!
      .click();
    expect(report.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
