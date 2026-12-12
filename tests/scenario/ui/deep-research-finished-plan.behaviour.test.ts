// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { ChatResearchState } from "@application/use-cases/chat/ChatResearchState";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { renderResearchCard } from "@apps/obsidian/ui/chat/deep-research/researchPlanCard";
import type { PlanViewState } from "@apps/obsidian/ui/chat/deep-research/researchPlanViewState";
import { parseSavedChatDeepResearch, researchSectionView } from "@core/chat/savedChat";
import {
  endResearch,
  initialExecutions,
  nextResearchSection,
  type ResearchSectionView,
  type ResearchState,
} from "@core/research/deepResearch";
import {
  finishedReport,
  pendingResearch,
  researchBranch,
  researchPlan,
} from "../../support/deepResearch";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { planReviewControls } from "../../support/researchCards";

const t = createTranslator("en").t;

beforeEach(() => installObsidianDomHelpers());
afterEach(() => resetDom());

function activeResearch(plan = researchPlan()): ResearchState {
  const pending = pendingResearch(plan);
  return {
    ...pending,
    phase: "gathering",
    pending: null,
    plan: { ...plan, approvedAt: pending.updatedAt },
    executions: initialExecutions(plan),
  };
}

async function commitAndReload(active: ResearchState, terminal: ResearchState) {
  const session = createIdleSessionState("session-1", {
    chatModelProfileId: "profile",
    searchMode: "indexOnly",
  });
  session.deepResearch = { status: "ready", section: nextResearchSection(null, active) };
  let saved = "";
  const research = new ChatResearchState({
    state: session,
    async persist() {
      const current = session.deepResearch;
      if (current?.status === "ready") saved = JSON.stringify(current.section);
    },
    persistLater: vi.fn(),
  });
  await research.commit(terminal, active.revision);
  return researchSectionView(parseSavedChatDeepResearch(JSON.parse(saved)));
}

function card(
  state: ResearchState,
  view: ResearchSectionView,
  planViews = new Map<string, PlanViewState>(),
  revision = state.revision,
) {
  const host = document.body.createDiv();
  const onTurn = vi.fn();
  renderResearchCard(
    host,
    { researchId: state.researchId, artifact: "plan", revision },
    {
      view,
      t,
      ...planReviewControls(),
      sentTurns: new Set(),
      planViews,
      latestRevisions: new Map([[state.researchId, state.revision]]),
      onTurn,
    },
  );
  return { host, onTurn };
}

function button(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll("button")].find(
    (item) => item.textContent?.includes(label) || item.getAttribute("aria-label")?.includes(label),
  );
}

const listPanel = (host: ParentNode) =>
  host.querySelector<HTMLElement>('[role="tabpanel"][aria-labelledby$="-list"]')!;
const schemaPanel = (host: ParentNode) =>
  host.querySelector<HTMLElement>('[role="tabpanel"][aria-labelledby$="-schema"]')!;

describe("finished research plan in the report card", () => {
  it("reloads a committed report with its six finished items, literal details and actual result links", async () => {
    const active = activeResearch(
      researchPlan(
        [
          researchBranch(1, {
            title: "<em>Tides</em>",
            task: "<b>Compare observations</b>",
            expectedOutput: "<i>Series</i>",
          }),
          researchBranch(2, {
            priority: "optional",
            dependsOn: ["branch-3"],
            handoffFrom: ["branch-3"],
          }),
          researchBranch(3),
          researchBranch(4, { dependsOn: ["branch-2"], origin: "review" }),
          researchBranch(5, {
            dependsOn: ["branch-1", "branch-3"],
            handoffFrom: ["branch-1", "branch-3"],
          }),
          researchBranch(6, {
            dependsOn: ["branch-1", "branch-2"],
            handoffFrom: ["branch-1", "branch-2"],
            origin: "review",
            reviewRound: 1,
          }),
        ],
        "balanced",
        { reportOutline: ["<u>Results</u>"] },
      ),
    );
    const reason = "<strong>Search returned no sources</strong>";
    const ended: ResearchState = {
      ...active,
      revision: active.revision + 1,
      phase: "completed",
      executions: active.executions.map((execution) =>
        execution.branchId === "branch-2"
          ? {
              ...execution,
              state: "skipped",
              attempts: active.plan!.limits.attemptsPerBranch,
              terminalReason: reason,
            }
          : {
              ...execution,
              state: "completed",
              finding: {
                text: "Finding",
                citationTokens: ["source-1:revision-1", "source-1:revision-2"],
                partial: execution.branchId === "branch-1",
              },
            },
      ),
      reportReview: {
        draft: "Draft",
        concise: false,
        cut: false,
        rounds: [
          { remarks: [], revised: true },
          { remarks: [], revised: true },
        ],
        done: true,
      },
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
            status: "supported",
            observationIds: [],
          },
        ],
        tests: [],
        observations: [],
        cycles: [1, 2].map((ordinal) => ({ ordinal, workIds: [], decision: "finish", reason: "" })),
        notes: [],
        executions: [],
        omissions: [],
      },
      report: {
        ...finishedReport("Report"),
        missingBranches: [{ branchId: "branch-2", title: "Branch 2", reason }],
        stats: {
          sourcesFound: 3,
          sourcesCited: 2,
          documentsOpened: 3,
          removedCitations: 0,
          uncitedBranches: [],
        },
      },
    };
    const view = await commitAndReload(active, ended);
    const { host, onTurn } = card(ended, view);
    const disclosure = button(host, "Research plan")!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(disclosure.textContent).toContain("6 items");
    expect(disclosure.textContent).toContain("depth: Balanced");
    expect(disclosure.textContent).toContain("2 added by review");
    disclosure.click();
    expect(host.textContent).toContain("view only");
    const list = listPanel(host);
    expect(list.hidden).toBe(false);
    expect(list.textContent).toContain("sources: 1 · result passed to 5, 6");
    expect(list.textContent).toContain("received results of items 1, 3");
    expect(button(list, "Branch 3")?.textContent).toContain("result passed to 2, 5");
    expect(button(list, "Branch 6")?.textContent).toContain("Added by review");
    expect(button(list, "Branch 6")?.textContent).toContain("added by review 1 · received");
    expect(button(list, "Branch 4")?.textContent).not.toContain("added by review");
    expect(list.textContent).toContain("Review 1fixes added: 1");
    expect(list.textContent).toContain("Review 2no fixes added");
    expect(
      [...list.querySelectorAll(".attest-research-plan__final-icon + span")].map(
        (row) => row.firstElementChild?.textContent,
      ),
    ).toEqual(["Hypothesis check", "Report writing", "Review 1", "Review 2"]);
    expect(list.textContent).toContain("Item tasks are kept shortened.");
    expect(list.textContent).toContain("done partially");
    const failed = button(list, "Branch 2")!;
    expect(failed.textContent).toContain("Optional");
    expect(failed.textContent).toContain(reason);
    expect(failed.textContent).toContain("not completed");
    expect(failed.textContent).not.toContain("sources:");

    const first = button(list, "<em>Tides</em>")!;
    first.click();
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(first.closest("li")?.textContent).toContain("<b>Compare observations</b>");
    expect(first.closest("li")?.textContent).toContain("Gives: <i>Series</i>");
    expect(list.textContent).toContain("Hypothesis check");
    expect(list.textContent).toContain("cycles: 1 · hypotheses: 1, supported: 1");
    expect(list.textContent).toContain("sections: 1 · sources cited: 2");
    button(list, "Report writing")!.click();
    expect(list.textContent).toContain("<u>Results</u>");
    expect(list.querySelector("em, b, i, u, strong > strong")).toBeNull();

    button(host, "Schema")!.click();
    const schema = schemaPanel(host);
    expect(schema.hidden).toBe(false);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--handoff")).toHaveLength(3);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--wait")).toHaveLength(1);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--report")).toHaveLength(4);
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--final")).toHaveLength(4);
    const nodes = [...schema.querySelectorAll(".attest-research-plan-map__node")];
    expect(nodes.slice(-5).map((node) => node.getAttribute("aria-label"))).toEqual([
      "Hypothesis check · done",
      "Report writing · done",
      "Review 1 · done",
      "6 Branch 6 · done",
      "Review 2 · done",
    ]);
    expect(schema.querySelector(".attest-research-plan-map__checkpoint")).toBeNull();
    button(schema, "Review 1")!.click();
    const reviewDetails = schema.querySelector('[role="region"]')!;
    expect(reviewDetails.textContent).toContain("Review 1");
    expect(reviewDetails.textContent).toContain("fixes added: 1");
    expect([...reviewDetails.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Branch 6",
    ]);
    const failedNode = button(schema, "2 Branch 2 · not completed")!;
    expect(failedNode.classList.contains("attest-research-plan-map__node--incomplete")).toBe(true);
    failedNode.click();
    const detail = schema.querySelector('[role="region"]')!;
    expect(detail.textContent).toContain(reason);
    expect(detail.querySelector("strong")).toBeNull();
    button(detail, "Open task in list")!.click();
    expect(list.hidden).toBe(false);
    expect(failed.getAttribute("aria-expanded")).toBe("true");
    expect(onTurn).not.toHaveBeenCalled();

    const earlier = card(ended, view, undefined, active.revision).host;
    expect(button(earlier, "Research plan")).toBeUndefined();
    expect(earlier.querySelector(".attest-research-report__earlier button")).not.toBeNull();
  });

  it("keeps the active Schema tab on cancellation and restores its disclosure and final selection on redraw", async () => {
    const active = activeResearch(
      researchPlan([
        researchBranch(1),
        researchBranch(2, { dependsOn: ["branch-1"], handoffFrom: ["branch-1"] }),
        researchBranch(3),
        researchBranch(4, { enabled: false, priority: "optional" }),
        researchBranch(5, { origin: "review", reviewRound: 1 }),
      ]),
    );
    active.executions = active.executions.map((execution, index) =>
      index === 0
        ? {
            ...execution,
            state: "completed",
            finding: { text: "", citationTokens: [], partial: false },
          }
        : index === 1
          ? { ...execution, state: "failed", terminalReason: "No attempts remain for this branch." }
          : index === 3
            ? { ...execution, state: "failed", terminalReason: null }
            : { ...execution, state: "running" },
    );
    const preferences = new Map<string, PlanViewState>();
    const running = card(active, { status: "ready", active, history: [] }, preferences).host;
    button(running, "Schema")!.click();
    const stored = preferences.get(active.researchId)!;
    stored.marker = ":review-2";
    const cancelled = endResearch(active, "cancelled", "Stopped", active.updatedAt);
    const view = await commitAndReload(active, cancelled);
    const host = card(cancelled, view, preferences).host;
    button(host, "Research plan")!.click();
    expect(stored.marker).toBeNull();
    stored.marker = ":hypotheses";
    card(cancelled, view, preferences);
    expect(stored.marker).toBeNull();
    const schema = schemaPanel(host);
    expect(schema.hidden).toBe(false);
    expect(button(schema, "1 Branch 1 · done")).toBeDefined();
    expect(button(schema, "2 Branch 2 · not completed")).toBeDefined();
    expect(button(schema, "3 Branch 3 · not run")).toBeDefined();
    expect(button(schema, "4 Branch 4 · Disabled")).toBeDefined();
    expect(schema.querySelectorAll(".attest-research-plan-map__edge--report")).toHaveLength(1);

    button(schema, "Report writing · not run")!.click();
    const redrawn = card(cancelled, view, preferences).host;
    expect(button(redrawn, "Research plan")!.getAttribute("aria-expanded")).toBe("true");
    const panel = schemaPanel(redrawn);
    expect(panel.hidden).toBe(false);
    const details = panel.querySelector<HTMLElement>('[role="region"]')!;
    expect(details.hidden).toBe(false);
    expect(details.textContent).toContain("Report writing");
    expect(details.textContent).toContain("sections: 1");
    expect(details.textContent).toContain("Summary");
    expect(details.textContent).toContain("not run");
    expect(details.textContent).not.toContain("sources cited");
    button(details, "Close")!.click();
    expect(details.hidden).toBe(true);
    expect(panel.querySelectorAll("input,select,textarea")).toHaveLength(0);
    button(redrawn, "List")!.click();
    const list = listPanel(redrawn);
    expect(button(list, "Branch 1")?.textContent).not.toContain("result passed to 2");
    expect(button(list, "Branch 2")?.textContent).toContain("No attempts remain for this branch.");
    expect(
      button(list, "Branch 5")?.querySelector(".attest-research-finished__summary")?.textContent,
    ).toBe("added by review 1");
    expect(list.textContent).not.toContain("Review 1");
    expect(button(schema, "Review 1")).toBeUndefined();
  });

  it("keeps the report or cancellation card readable without a valid stored plan", async () => {
    const pending = pendingResearch();
    const cancelled = endResearch(pending, "cancelled", "Before approval", pending.updatedAt);
    const view = await commitAndReload(pending, cancelled);
    const cancelledCard = card(cancelled, view).host;
    expect(cancelledCard.textContent).toContain("Before approval");
    expect(button(cancelledCard, "Research plan")).toBeUndefined();

    const old = {
      ...cancelled,
      phase: "completed" as const,
      report: finishedReport("An old report"),
    };
    const section = nextResearchSection(null, old);
    for (const value of [section, { ...section, history: [{ ...section.history[0], plan: {} }] }]) {
      const loaded = researchSectionView(parseSavedChatDeepResearch(value));
      const report = card(old, loaded).host;
      expect(report.querySelector(".attest-research-report__stats")).not.toBeNull();
      expect(button(report, "Research plan")).toBeUndefined();
    }
  });
});
