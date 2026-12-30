// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Component } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import {
  renderWorkflowTimeline,
  WorkflowTimelineHandle,
  WorkflowUiStore,
} from "@apps/obsidian/ui/chat/workflow";
import type { ChainItem } from "@core/conversation";
import { createContainer, installObsidianDomHelpers, resetDom } from "../support/domHarness";

const t = createTranslator("en").t;
const handles: WorkflowTimelineHandle[] = [];

function renderTool(
  list: HTMLElement,
  item: ChainItem,
  onOpenToolOutput: (item: ChainItem) => void,
  isDebugMode = true,
): void {
  const handle = renderWorkflowTimeline(
    list,
    {
      scopeId: "message-1",
      items: [item],
      phase: "complete",
      reasoningSegments: [],
      checkpoints: [],
    },
    { t, isDebugMode, onOpenToolOutput, app: new App(), markdownContext: new Component() },
  );
  handles.push(handle);
}

describe("tool workflow node renderer", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(() => {
    handles.splice(0).forEach((handle) => handle.dispose());
    resetDom();
  });

  it("renders pending fetch cards, phase, badge, debug payloads, and nested calls", () => {
    const list = createContainer();
    const onOpenToolOutput = vi.fn();
    renderTool(
      list,
      {
        kind: "tool-call",
        id: "fetch",
        name: "fetch_web_page",
        label: "Fetching pages",
        status: "pending",
        phase: "downloading",
        args: { resultIds: ["a"] },
        fetchTargets: ["docs.example.com"],
        children: [
          {
            kind: "tool-call",
            id: "child",
            name: "search_index",
            label: "Search",
            status: "complete",
            resultJson: JSON.stringify({ diagnostics: { usedKeywordFallback: true } }),
          },
        ],
      },
      onOpenToolOutput,
    );

    expect(
      list.querySelector(
        ".attest-chat__tool-head + .attest-chat__tool-cards + .attest-chat__tool-cell",
      ),
    ).not.toBeNull();
    expect(list.querySelector(".attest-chat__tool-card--loading")?.textContent).toBe(
      "docs.example.com",
    );
    expect(list.textContent).toContain("downloading");
    expect(list.querySelectorAll(".attest-chat__tool-cell")).toHaveLength(2);
    expect(list.querySelector(".attest-chat__workflow--nested")).not.toBeNull();
    expect(list.querySelector(".attest-chat__tool-badge")?.textContent).toBe("keyword-only");
    list.querySelector<HTMLElement>(".attest-chat__tool-cell")!.click();
    expect(onOpenToolOutput).toHaveBeenCalledWith(expect.objectContaining({ id: "fetch" }));
  });

  it("names the hosts a pending load asks for when the event brought none", () => {
    const list = createContainer();
    renderTool(
      list,
      {
        kind: "tool-call",
        id: "load",
        name: "load_web_pages",
        label: "Loading page",
        status: "pending",
        args: { urls: ["https://docs.example.com/a"] },
      },
      vi.fn(),
    );

    expect(list.querySelector(".attest-chat__tool-card--loading")?.textContent).toBe(
      "docs.example.com",
    );
  });

  it("renders loading cards from either partial result shape when no targets were provided", () => {
    const partial = {
      pages: [
        { ok: true, url: "https://docs.example.com/page" },
        { ok: false, url: "https://failed.example.com/page" },
      ],
    };
    for (const result of [partial, { value: partial }]) {
      const list = createContainer();
      renderTool(
        list,
        {
          kind: "tool-call",
          id: "partial",
          name: "fetch_web_page",
          label: "Fetching pages",
          status: "pending",
          resultJson: JSON.stringify(result),
        },
        vi.fn(),
      );
      expect(list.querySelector(".attest-chat__tool-card--loading")?.textContent).toBe(
        "docs.example.com",
      );
    }
  });

  it("renders a note-edit diff and opens its full output with the keyboard", () => {
    const list = createContainer();
    const onOpenToolOutput = vi.fn();
    renderTool(
      list,
      {
        kind: "tool-call",
        id: "update",
        name: "update_note",
        label: "Update note",
        status: "complete",
        resultJson: JSON.stringify({ before: "Old line", after: "New line" }),
      },
      onOpenToolOutput,
    );

    expect(list.querySelector(".attest-chat__diff-line--remove")?.textContent).toContain(
      "Old line",
    );
    expect(list.querySelector(".attest-chat__diff-line--add")?.textContent).toContain("New line");
    const cell = list.querySelector<HTMLElement>(".attest-chat__tool-cell")!;
    cell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(onOpenToolOutput).toHaveBeenCalledWith(expect.objectContaining({ id: "update" }));
  });

  it("hides the in and out cells of every tool outside debug mode and shows a calculation's in debug mode", () => {
    const base = { kind: "tool-call", label: "Tool", status: "complete" } as const;
    const calculation: ChainItem = {
      ...base,
      id: "calc",
      name: "run_js",
      args: { code: "1 + 1" },
      resultJson: JSON.stringify({ ok: true, computationId: "calc_1", result: 2, logs: [] }),
    };
    const others: ChainItem[] = [
      { ...base, id: "search", name: "search_index", args: { query: "q" }, resultJson: "{}" },
      { ...base, id: "failed", name: "search_index", status: "failed", args: { query: "q" } },
      { ...base, id: "create", name: "create_note", args: { content: "Body" } },
      {
        ...base,
        id: "update",
        name: "update_note",
        resultJson: JSON.stringify({ before: "Old line", after: "New line" }),
      },
      { ...calculation, id: "calc-failed", status: "failed" },
    ];
    const hidden = createContainer();
    for (const item of [calculation, ...others]) renderTool(hidden, item, vi.fn(), false);
    expect(hidden.querySelector(".attest-chat__tool-cell")).toBeNull();

    const shown = createContainer();
    renderTool(shown, calculation, vi.fn(), true);
    expect(
      [...shown.querySelectorAll(".attest-chat__tool-cell-code")].map((cell) => cell.textContent),
    ).toEqual(["1 + 1", "2"]);
  });

  it("lets a tool step that appears during a live run enter with its description letters, and resumes it after a rebuild", () => {
    const store = new WorkflowUiStore();
    const clock = vi.spyOn(performance, "now").mockReturnValue(5000);
    const tool = (id: string): ChainItem => ({
      kind: "tool-call",
      id,
      name: "search_index",
      label: "Searching notes",
      status: "pending",
      args: { query: "m4" },
    });
    const render = (items: ChainItem[], phase: "streaming" | "complete" = "streaming") => {
      const list = createContainer();
      handles.push(
        renderWorkflowTimeline(
          list,
          { scopeId: "live", items, phase, reasoningSegments: [], checkpoints: [] },
          {
            t,
            isDebugMode: false,
            onOpenToolOutput: vi.fn(),
            app: new App(),
            markdownContext: new Component(),
            uiStore: store,
          },
        ),
      );
      return [...list.querySelectorAll<HTMLElement>("[data-tool-id]")];
    };

    expect(render([tool("a")])[0]!.classList.contains("attest-chat__workflow-node--enter")).toBe(
      false,
    );
    clock.mockReturnValue(5200);
    const [first, second] = render([tool("a"), tool("b")]);
    expect(first!.classList.contains("attest-chat__workflow-node--enter")).toBe(false);
    expect(second!.classList.contains("attest-chat__workflow-node--enter")).toBe(true);
    expect(second!.style.getPropertyValue("--attest-enter-elapsed")).toBe("0ms");
    const letters = second!.querySelectorAll<HTMLElement>(".attest-chat__wave--enter > span");
    expect(letters[0]!.style.animationDelay).toMatch(/^100ms, -?\d+ms$/);
    expect(parseInt(letters[letters.length - 1]!.style.animationDelay, 10)).toBeLessThanOrEqual(
      400,
    );

    clock.mockReturnValue(5500);
    const rebuilt = render([tool("a"), tool("b")])[1]!;
    expect(rebuilt.style.getPropertyValue("--attest-enter-elapsed")).toBe("300ms");
    expect(
      rebuilt.querySelector<HTMLElement>(".attest-chat__wave--enter > span")!.style.animationDelay,
    ).toMatch(/^-200ms, /);
  });
});
