// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Menu } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { ChatComposerController } from "@apps/obsidian/ui/chat/ChatComposerController";
import type { ChatComposerControllerOptions } from "@apps/obsidian/ui/chat/ChatComposerController";
import type { SavedChatDeepResearch, SavedChatSettings } from "@core/chat/savedChat";
import type { ResearchMode } from "@core/research";
import { nextResearchSection } from "@core/research/deepResearch";
import { pendingResearch, researchPlan } from "../../support/deepResearch";
import { RunStatusController } from "@apps/obsidian/ui/chat/RunStatusController";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import type { ContextWindowUsage } from "@apps/obsidian/ui/chat/contextWindowUsage";
import { createContainer, resetDom } from "../../support/domHarness";
import { App } from "../../support/obsidian";

interface ComposerHarness {
  controller: ChatComposerController;
  redisplay(): void;
  state: {
    running: boolean;
    attachedContextPaths: string[];
    searchUnavailableMessage: string | null;
    contextWindowUsage: ContextWindowUsage | null;
  };
  textarea(): HTMLTextAreaElement;
  submitButton(): HTMLButtonElement;
  modelButton(): HTMLButtonElement;
  attachButton(): HTMLButtonElement;
  contextMetric(): HTMLElement;
}

const t = createTranslator("en").t;

let container: HTMLElement;

function createComposer(overrides: Partial<ChatComposerControllerOptions> = {}): ComposerHarness {
  const state = {
    running: false,
    attachedContextPaths: [] as string[],
    searchUnavailableMessage: null as string | null,
    contextWindowUsage: null as ContextWindowUsage | null,
    draft: "",
  };

  const session = createIdleSessionState("session-1", {
    chatModelProfileId: "model-a",
    searchMode: "indexOnly",
  });
  const status = new RunStatusController({
    session: () => session,
    t,
    locale: () => "en",
    getContextWindowUsage: () => state.contextWindowUsage,
    getLine: () => controller.statusLine,
    registerInterval: (id) => id,
  });
  const controller = new ChatComposerController({
    getSettings: () => ({ chatModelProfileId: "model-a", searchMode: "indexOnly" }),
    getAvailableModels: () => [
      { id: "model-a", name: "Model A", supportsAgentMode: true },
      { id: "model-b", name: "Model B" },
    ],
    getAvailableIndexes: () => [{ id: "index-a", name: "Index A", isIndexed: true }],
    getDraft: () => state.draft,
    onDraftChange: (draft) => {
      state.draft = draft;
    },
    getContextFilePaths: () => ["Notes/One.md"],
    getResearchMode: () => "instant",
    getResearch: () => undefined,
    getAttachedContextPaths: () => state.attachedContextPaths,
    getActiveFilePath: () => undefined,
    shouldIncludeActiveFileContext: () => false,
    isRunning: () => state.running,
    onContextWindowChanged: () => {
      status.refresh();
    },
    getSearchUnavailableMessage: () => state.searchUnavailableMessage,
    t,
    onSubmit: () => {},
    onStop: () => {},
    onOpenContextPicker: () => {},
    onRemoveContextPath: () => {},
    getAttachments: () => [],
    onAddImages: () => {},
    onAddFiles: () => {},
    onRemoveAttachment: () => {},
    supportsImages: () => false,
    getThumbnailOptions: () => ({ app: new App() as never, t }),
    onUpdateModel: () => {},
    onUpdateIndex: () => {},
    onUpdateContextMode: () => {},
    onUpdateSearchMode: () => {},
    onUpdateResearchMode: () => {},
    onUpdateResearchDepth: () => {},
    onUpdateThinkingLevel: () => {},
    getActiveSubAgentCount: () => 0,
    hasSubAgentRuns: () => false,
    onOpenSubAgents: () => {},
    getMcpButtonState: () => null,
    onOpenMcp: () => {},
    ...overrides,
  });

  const redisplay = (): void => {
    container.empty();
    controller.render(container, "session-1");
  };

  const query = <T extends HTMLElement>(selector: string): T => {
    const element = container.querySelector<T>(selector);
    if (!element) throw new Error(`missing element: ${selector}`);
    return element;
  };

  controller.render(container, "session-1");

  return {
    controller,
    redisplay,
    state,
    textarea: () => query<HTMLTextAreaElement>("textarea.attest-chat__input"),
    submitButton: () => query<HTMLButtonElement>("button.attest-chat__submit"),
    modelButton: () => query<HTMLButtonElement>("button.attest-chat__dropdown--model"),
    attachButton: () => query<HTMLButtonElement>("button.attest-chat__icon-button"),
    contextMetric: () => query(".attest-chat__status-context"),
  };
}

beforeEach(() => {
  container = createContainer();
});

afterEach(() => {
  resetDom();
});

describe("chat composer redisplay", () => {
  it("restores the draft question into the freshly rendered textarea", () => {
    const harness = createComposer();
    harness.controller.setQuestionInput("half written question");

    harness.redisplay();

    expect(harness.textarea().value).toBe("half written question");
    expect(harness.controller.getQuestionInput()).toBe("half written question");
  });

  it("re-disables the form when a run is still active", () => {
    const harness = createComposer({ getResearchMode: () => "thinking" });
    harness.state.running = true;
    harness.controller.setFormRunning(true);

    harness.redisplay();

    expect(harness.textarea().disabled).toBe(true);
    expect(harness.modelButton().disabled).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>(".attest-chat__dropdown--thinking-level")
        ?.disabled,
    ).toBe(true);
    expect(harness.attachButton().disabled).toBe(true);
    expect(harness.submitButton().dataset.mode).toBe("stop");
    expect(harness.submitButton().getAttribute("data-icon")).toBe("square");
    expect(harness.submitButton().disabled).toBe(false);
  });

  it("renders an idle, enabled form when no run is active", () => {
    const harness = createComposer();

    harness.redisplay();

    expect(harness.textarea().disabled).toBe(false);
    expect(harness.modelButton().disabled).toBe(false);
    expect(harness.submitButton().dataset.mode).toBe("ask");
    expect(harness.submitButton().getAttribute("data-icon")).toBe("arrow-up");
  });

  it("keeps the attached context chips after redisplay", () => {
    const harness = createComposer();
    harness.state.attachedContextPaths = ["Notes/One.md", "Folder/"];

    harness.redisplay();

    const names = Array.from(
      container.querySelectorAll(".attest-chat__attachment-name"),
      (element) => element.textContent,
    );
    expect(names).toEqual(["One.md", "Folder"]);
  });

  it("shows the included active file as a non-removable attachment", () => {
    createComposer({
      getActiveFilePath: () => "Notes/Active.md",
      shouldIncludeActiveFileContext: () => true,
    });

    const chip = container.querySelector<HTMLElement>(".attest-chat__attachment");
    expect(chip?.classList.contains("attest-chat__attachment--active-file")).toBe(true);
    expect(chip?.getAttribute("title")).toBe(
      "Active file (included automatically): Notes/Active.md",
    );
    expect(
      Array.from(
        container.querySelectorAll(".attest-chat__attachment-name"),
        (element) => element.textContent,
      ),
    ).toEqual(["Active.md"]);
    expect(container.querySelectorAll(".attest-chat__attachment button")).toHaveLength(0);
    expect(
      container
        .querySelector(".attest-chat__dropdown--context-mode")
        ?.parentElement?.classList.contains("is-hidden"),
    ).toBe(false);
  });

  it("keeps a manually attached active file removable", () => {
    const onRemoveContextPath = vi.fn();
    createComposer({
      getAttachedContextPaths: () => ["Notes/Active.md"],
      getActiveFilePath: () => "Notes/Active.md",
      shouldIncludeActiveFileContext: () => true,
      onRemoveContextPath,
    });

    const removeButton = container.querySelector<HTMLButtonElement>(
      ".attest-chat__attachment button",
    );
    const chip = container.querySelector<HTMLElement>(".attest-chat__attachment");
    expect(chip?.classList.contains("attest-chat__attachment--active-file")).toBe(false);
    expect(chip?.getAttribute("title")).toBe("Notes/Active.md");
    expect(removeButton).not.toBeNull();
    removeButton?.click();

    expect(onRemoveContextPath).toHaveBeenCalledWith("Notes/Active.md");
  });

  it("does not show an unsupported active file as an attachment", () => {
    createComposer({
      getActiveFilePath: () => "Images/Active.png",
      shouldIncludeActiveFileContext: () => true,
    });

    expect(container.querySelectorAll(".attest-chat__attachment-name")).toHaveLength(0);
    expect(
      container
        .querySelector(".attest-chat__dropdown--context-mode")
        ?.parentElement?.classList.contains("is-hidden"),
    ).toBe(true);
  });
});

describe("chat composer run state", () => {
  it("switches the submit button between ask and stop", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const harness = createComposer({ onSubmit, onStop });

    harness.submitButton().click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();

    harness.state.running = true;
    harness.controller.setFormRunning(true);
    harness.submitButton().click();

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("re-enables the textarea and controls when the run finishes", () => {
    const harness = createComposer();
    harness.state.running = true;
    harness.controller.setFormRunning(true);

    harness.state.running = false;
    harness.controller.setFormRunning(false);

    expect(harness.textarea().disabled).toBe(false);
    expect(harness.modelButton().disabled).toBe(false);
    expect(harness.submitButton().dataset.mode).toBe("ask");
    expect(harness.submitButton().getAttribute("aria-label")).toBe("Ask");
    expect(harness.submitButton().getAttribute("title")).toBeNull();
    expect(harness.submitButton().parentElement?.getAttribute("title")).toBeNull();
  });

  it("shows a single tooltip source when submitting is unavailable", () => {
    const harness = createComposer();
    harness.state.searchUnavailableMessage = "Enable web search";
    harness.controller.updateSubmitAvailability();

    const submitButton = harness.submitButton();
    expect(submitButton.disabled).toBe(true);
    expect(submitButton.getAttribute("title")).toBeNull();
    expect(submitButton.parentElement?.getAttribute("title")).toBeNull();
    expect(submitButton.getAttribute("aria-label")).toBe("Enable web search");
  });

  it("locks the submit button while the stop request is pending", () => {
    const harness = createComposer();
    harness.state.running = true;
    harness.controller.setFormRunning(true);

    harness.controller.setStopping();

    expect(harness.submitButton().disabled).toBe(true);
    expect(harness.submitButton().getAttribute("data-icon")).toBe("loader");
  });

  it("blocks submitting while search is unavailable and explains why", () => {
    const harness = createComposer();
    harness.state.searchUnavailableMessage = "No index is ready";

    harness.controller.updateSubmitAvailability();

    expect(harness.submitButton().disabled).toBe(true);
    expect(harness.submitButton().getAttribute("aria-label")).toBe("No index is ready");

    harness.state.searchUnavailableMessage = null;
    harness.controller.updateSubmitAvailability();

    expect(harness.submitButton().disabled).toBe(false);
    expect(harness.submitButton().getAttribute("aria-label")).toBe("Ask");
  });

  it("shows the context fill in the status line", () => {
    const harness = createComposer();
    harness.state.contextWindowUsage = { estimatedTokens: 950, limitTokens: 1000 };
    harness.controller.updateSubmitAvailability();

    const metric = harness.contextMetric();
    expect(metric.textContent).toBe("95%");
    expect(metric.classList.contains("is-crit")).toBe(true);
    expect(metric.getAttribute("aria-label")).toContain("95% used");

    harness.state.contextWindowUsage = { estimatedTokens: 850, limitTokens: 1000 };
    harness.controller.updateSubmitAvailability();

    expect(metric.textContent).toBe("85%");
    expect(metric.classList.contains("is-warn")).toBe(true);
    expect(metric.classList.contains("is-crit")).toBe(false);

    harness.state.contextWindowUsage = null;
    harness.controller.updateSubmitAvailability();
    expect(metric.hidden).toBe(true);
  });

  it("shows a composer notice only while no run is active", () => {
    const harness = createComposer();
    const notice = () => container.querySelector(".attest-chat__status-notice");
    const line = harness.controller.statusLine!;
    harness.controller.setProgressStatus("Nothing to compact");
    expect(notice()?.textContent).toBe("Nothing to compact");

    line.update({
      state: { kind: "running", label: "thinking", detail: null },
      texts: { label: "Thinking", detail: "" },
      context: null,
    });
    harness.controller.setProgressStatus("Ignored during a run");
    expect(notice()).toBeNull();

    line.update({
      state: { kind: "idle", label: null, detail: null },
      texts: { label: "", detail: "" },
      context: null,
    });
    expect(notice()).toBeNull();
    harness.controller.setProgressStatus("Another notice");
    harness.controller.setProgressStatus(null);
    expect(notice()).toBeNull();
  });
});

describe("chat composer input events", () => {
  it("refreshes submit availability when the question changes", () => {
    const harness = createComposer();
    harness.state.searchUnavailableMessage = "No index is ready";

    harness.textarea().value = "typed";
    harness.textarea().dispatchEvent(new Event("input"));

    expect(harness.submitButton().disabled).toBe(true);
  });

  it("submits on Enter and leaves Shift+Enter to the textarea", () => {
    const onSubmit = vi.fn();
    const harness = createComposer({ onSubmit });

    const enterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    harness.textarea().dispatchEvent(enterEvent);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(enterEvent.defaultPrevented).toBe(true);

    const shiftEnterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    harness.textarea().dispatchEvent(shiftEnterEvent);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(shiftEnterEvent.defaultPrevented).toBe(false);
  });

  it("ignores Enter while an IME composition is active", () => {
    const onSubmit = vi.fn();
    const harness = createComposer({ onSubmit });

    const composingEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEvent, "isComposing", { value: true });
    harness.textarea().dispatchEvent(composingEvent);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(composingEvent.defaultPrevented).toBe(false);
  });

  it("styles a dropdown menu before it is positioned", () => {
    const harness = createComposer();
    const classesWhenPlaced: string[] = [];
    const show = Menu.prototype.showAtPosition;
    vi.spyOn(Menu.prototype, "showAtPosition").mockImplementation(function (
      this: Menu,
      position: { x: number; y: number },
    ) {
      classesWhenPlaced.push((this as unknown as { dom: HTMLElement }).dom.className);
      return show.call(this, position);
    });

    harness.modelButton().click();
    container
      .querySelector<HTMLButtonElement>("button.attest-chat__dropdown--research-mode")
      ?.click();

    expect(classesWhenPlaced).toHaveLength(2);
    expect(classesWhenPlaced[0]).toContain("attest-chat__menu");
    expect(classesWhenPlaced[1]).toContain("attest-chat__research-menu");
  });
});

describe("research depth in the composer", () => {
  const depth = () =>
    container.querySelector<HTMLButtonElement>(".attest-chat__dropdown--research-depth");
  const mode = () =>
    container.querySelector<HTMLButtonElement>(".attest-chat__dropdown--research-mode")!;
  const menuItem = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".menu-item")].find((item) =>
      item.textContent?.startsWith(name),
    )!;

  it("shows depth only in Deep Research and restores a chosen depth after redisplay", () => {
    let researchMode: ResearchMode = "instant";
    let settings: SavedChatSettings = { chatModelProfileId: "model-a", searchMode: "indexOnly" };
    const composer = createComposer({
      getSettings: () => settings,
      getResearchMode: () => researchMode,
      onUpdateResearchMode: (value) => {
        researchMode = value;
      },
      onUpdateResearchDepth: (_sessionId, value) => {
        settings = { ...settings, researchDepth: value };
      },
    });
    expect(depth()).toBeNull();
    mode().click();
    menuItem("Thinking").click();
    expect(depth()).toBeNull();
    mode().click();
    menuItem("Deep Research").click();
    expect(depth()?.getAttribute("aria-label")).toBe("Depth: Balanced");
    expect(depth()?.querySelector(".attest-chat__dropdown-value")?.textContent).toBe("Balanced");
    depth()?.click();
    expect(menuItem("Balanced").getAttribute("aria-checked")).toBe("true");
    expect(menuItem("Economy").textContent).toContain("no hypothesis check");
    expect(menuItem("Thorough").textContent).toContain("report reviews: 4");
    menuItem("Thorough").click();
    composer.redisplay();
    expect(depth()?.getAttribute("aria-label")).toBe("Depth: Thorough");
  });

  it("shows the Thinking work level only in Thinking and restores a chosen level after redisplay", () => {
    const level = () =>
      container.querySelector<HTMLButtonElement>(".attest-chat__dropdown--thinking-level");
    let researchMode: ResearchMode = "instant";
    let settings: SavedChatSettings = { chatModelProfileId: "model-a", searchMode: "indexOnly" };
    const composer = createComposer({
      getSettings: () => settings,
      getResearchMode: () => researchMode,
      onUpdateResearchMode: (value) => {
        researchMode = value;
      },
      onUpdateThinkingLevel: (_sessionId, value) => {
        settings = { ...settings, thinkingLevel: value };
      },
    });
    expect(level()).toBeNull();
    mode().click();
    menuItem("Thinking").click();
    expect([level()?.getAttribute("aria-label"), depth()]).toEqual(["Work: Balanced", null]);
    expect(level()?.querySelector(".attest-chat__dropdown-value")?.textContent).toBe("Balanced");
    level()?.click();
    expect(menuItem("Thorough").textContent).toContain(
      "Up to 50 rounds of tool work · 60 for sub-agents",
    );
    expect(menuItem("Thorough").textContent).not.toContain("no external sources index");
    expect(menuItem("Economy").textContent).toContain("· no external sources index");
    menuItem("Economy").click();
    mode().click();
    menuItem("Deep Research").click();
    expect([level(), depth()?.getAttribute("aria-label")]).toEqual([null, "Depth: Balanced"]);
    researchMode = "thinking";
    composer.redisplay();
    expect(level()?.getAttribute("aria-label")).toBe("Work: Economy");
    expect(settings.researchDepth).toBeUndefined();
  });

  it("locks to the research binding before planning and the plan depth after planning", () => {
    const pending = pendingResearch(researchPlan(undefined, "thorough"));
    let research: SavedChatDeepResearch | undefined = {
      status: "ready",
      section: nextResearchSection(null, {
        ...pending,
        phase: "planning",
        pending: null,
        plan: null,
      }),
    };
    const composer = createComposer({
      getResearchMode: () => "deep-research",
      getSettings: () => ({
        chatModelProfileId: "model-a",
        searchMode: "indexOnly",
        researchDepth: "balanced",
        researchDepthBinding: { researchId: pending.researchId, preset: "conservative" },
      }),
      getResearch: () => research,
    });
    expect(depth()?.disabled).toBe(true);
    expect(depth()?.getAttribute("aria-label")).toBe("Depth: Economy");
    expect(depth()?.title).toBe("This research keeps its depth. Change it with Regenerate.");
    research = { status: "ready", section: nextResearchSection(null, pending) };
    composer.controller.syncResearchDepth();
    expect(depth()?.getAttribute("aria-label")).toBe("Depth: Thorough");
    expect(depth()?.disabled).toBe(true);
    research = undefined;
    composer.controller.setFormRunning(true);
    expect(depth()?.disabled).toBe(true);
    composer.controller.setFormRunning(false);
    expect(depth()?.getAttribute("aria-label")).toBe("Depth: Balanced");
    expect(depth()?.disabled).toBe(false);
  });
});
