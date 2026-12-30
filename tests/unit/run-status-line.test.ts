// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";

import type { RunState } from "@core/chat/runStatus";
import {
  createRunStatusLine,
  type RunStatusLine,
  type RunStatusView,
} from "@apps/obsidian/ui/chat/RunStatusLine";
import { createContainer, resetDom } from "../support/domHarness";

function view(kind: RunState["kind"], label: string, detail = ""): RunStatusView {
  return { state: { kind, label: null, detail: null }, texts: { label, detail }, context: null };
}

function mountLine(): { line: RunStatusLine; state: HTMLElement } {
  const line = createRunStatusLine(createContainer());
  return { line, state: line.el.querySelector<HTMLElement>(".attest-chat__status-state")! };
}

afterEach(resetDom);

describe("run status line", () => {
  it("keeps the icon for an unchanged state and keeps a notice across a same-state update", () => {
    const { line, state } = mountLine();
    line.update(view("running", "Searching the web", "2 queries"));
    const icon = state.querySelector("svg");
    line.update(view("running", "Searching the web", "2 queries"));
    expect(state.querySelector("svg")).toBe(icon);

    const label = state.querySelector(".attest-chat__status-label")!;
    const labelText = label.querySelector("span")!.firstChild;
    const detail = state.querySelector(".attest-chat__status-detail")!;
    const detailText = detail.firstChild;
    expect(detail.getAttribute("aria-hidden")).toBe("true");

    line.update(view("running", "Searching the web", "3 queries"));
    expect(state.querySelector(".attest-chat__status-label")).toBe(label);
    expect(label.querySelector("span")!.firstChild).toBe(labelText);
    expect(state.querySelector("svg")).toBe(icon);
    expect(state.querySelector(".attest-chat__status-detail")).toBe(detail);
    expect(detail.firstChild).toBe(detailText);
    expect(detail.textContent).toBe("3 queries");

    line.update(view("running", "Searching the web"));
    expect(state.querySelector(".attest-chat__status-detail")).toBeNull();
    expect(state.querySelector("svg")).toBe(icon);
    line.update(view("running", "Searching the web", "1 query"));
    expect(state.querySelector(".attest-chat__status-detail")?.textContent).toBe("1 query");
    expect(state.querySelector("svg")).toBe(icon);

    line.update(view("idle", ""));
    line.setNotice("Nothing to compact");
    line.update(view("idle", ""));
    expect(state.querySelector(".attest-chat__status-notice")?.textContent).toBe(
      "Nothing to compact",
    );
    line.setNotice(null);
    expect(state.textContent).toBe("");

    line.update(view("running", "Thinking"));
    expect(state.querySelector(".attest-chat__wave")).not.toBeNull();
    line.el.lang = "ar";
    line.update(view("running", "Thinking"));
    expect(state.querySelector(".attest-chat__wave")).toBeNull();
    expect(state.querySelector(".attest-chat__status-label")?.textContent).toBe("Thinking");
  });

  it("shows a notice only while no run is active", () => {
    const { line, state } = mountLine();
    for (const kind of ["running", "waiting", "toolFailed"] as const) {
      line.update(view(kind, "Busy"));
      line.setNotice("Hidden");
      expect(state.querySelector(".attest-chat__status-notice")).toBeNull();
    }
    for (const kind of ["idle", "done"] as const) {
      line.update(view(kind, kind === "done" ? "Done" : ""));
      line.setNotice("Shown");
      expect(state.querySelector(".attest-chat__status-notice")?.textContent).toBe("Shown");
    }

    line.update(view("done", "Done", "4 s"));
    line.setNotice("Shown");
    line.update(view("done", "Done", "5 s"));
    expect(state.querySelector(".attest-chat__status-notice")).toBeNull();
    expect(state.querySelector(".attest-chat__status-detail")?.textContent).toBe("5 s");
  });
});
