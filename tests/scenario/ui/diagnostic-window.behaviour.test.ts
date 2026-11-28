// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { renderReport, reportNodes } from "@apps/obsidian/ui/diagnostics/view/render";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import {
  minimalDiagnostics,
  reportWithEverySection,
  twoBranchReport,
} from "../../support/diagnosticReport";

const HOSTILE = '<script>alert("x")</script>';

function section(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[id="${id}"]`);
}

describe("diagnostic report window", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("shows hostile question, finding and tool argument text as plain text", () => {
    const container = createContainer();

    renderReport(container, reportWithEverySection(HOSTILE));

    expect(container.shadowRoot).toBeNull();
    expect(container.querySelector(".dr-root")).not.toBeNull();
    expect(container.querySelector(".dr-root.dr-auto")).toBeNull();
    expect(container.querySelector("script, style")).toBeNull();
    expect(container.querySelector(".dr-question")?.textContent).toBe(HOSTILE);
    expect(section(container, "dr-attention")?.textContent).toContain(HOSTILE);
    expect(section(container, "dr-run-trace")?.textContent).toContain(
      JSON.stringify({ query: HOSTILE }),
    );
  });

  it("draws no attention card and no deep research for a report that lacks them", () => {
    const container = createContainer();

    renderReport(
      container,
      buildDiagnosticReportV3(minimalDiagnostics({ question: "Q", executionStrategy: "instant" })),
    );

    expect(section(container, "dr-attention")).toBeNull();
    expect(section(container, "dr-deep-research")).toBeNull();
    for (const id of ["dr-timeline", "dr-branches", "dr-stages"]) {
      expect(section(container, id), id).toBeNull();
    }
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toEqual(["#dr-input"]);
  });

  it("draws the timeline, the branch table and the stage table open ahead of a plan card that no longer repeats them", () => {
    const container = createContainer();

    renderReport(container, twoBranchReport(true));

    const ids = Array.from(container.querySelectorAll("[id^='dr-']")).map((element) => element.id);
    const research = ["dr-timeline", "dr-branches", "dr-stages", "dr-deep-research"];
    expect(ids.filter((id) => research.includes(id))).toEqual(research);
    for (const id of research.slice(0, 3)) {
      expect(section(container, id)?.hasAttribute("open"), id).toBe(true);
    }
    expect(section(container, "dr-deep-research")?.hasAttribute("open")).toBe(false);
    const plan = section(container, "dr-deep-research")?.textContent ?? "";
    expect(plan).toContain("Plan revision 1");
    expect(plan).not.toContain("Works");
    expect(plan).not.toContain("Tokens by stage");
    const timeline = section(container, "dr-timeline") as HTMLElement;
    expect(timeline.querySelectorAll("td[colspan]").length).toBeGreaterThan(5);
    expect(container.querySelector("[style]")).toBeNull();
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toEqual([
      "#dr-attention",
      "#dr-timeline",
      "#dr-branches",
      "#dr-stages",
      "#dr-deep-research",
      "#dr-input",
    ]);
    expect(container.querySelector('.dr-attention-link[href="#dr-branches"]')).not.toBeNull();
  });

  it("names the missing groups of a report saved before times were recorded instead of drawing empty rows", () => {
    const container = createContainer();

    renderReport(container, twoBranchReport(false));

    expect(section(container, "dr-timeline")?.textContent).toBe(
      "TimelineNot recorded in this version: timeline",
    );
    expect(section(container, "dr-branches")?.textContent).toContain("branch times");
    expect(section(container, "dr-stages")?.textContent).toContain("stage times");
    for (const id of ["dr-branches", "dr-stages"]) {
      const headers = Array.from(section(container, id)?.querySelectorAll("th") ?? []);
      expect(
        headers.map((header) => header.textContent),
        id,
      ).not.toContain("Duration");
    }
    expect(section(container, "dr-stages")?.textContent).not.toContain("—");
  });

  it("keeps the header and the run trace open and the reference cards closed", () => {
    const container = createContainer();

    renderReport(container, reportWithEverySection("text"));

    const header = section(container, "dr-header");
    expect(header?.closest("details:not([open])")).toBeNull();
    expect(header?.textContent).toContain("text");
    for (const id of ["dr-attention", "dr-run-trace"]) {
      expect(section(container, id)?.hasAttribute("open"), id).toBe(true);
    }
    for (const id of ["dr-deep-research", "dr-input", "dr-internals"]) {
      expect(section(container, id)?.hasAttribute("open"), id).toBe(false);
    }
  });

  it("shows the same text as the downloaded document body", () => {
    const report = reportWithEverySection(HOSTILE);
    const container = createContainer();
    const reference = createContainer();

    renderReport(container, report);
    reference.innerHTML = emitHtml(reportNodes(report));

    expect(container.textContent).toBe(reference.textContent);
  });

  it("scrolls to the clicked section inside the report and leaves the page hash alone", () => {
    const container = createContainer();
    renderReport(container, reportWithEverySection("text"));
    const target = section(container, "dr-input") as HTMLElement;
    target.scrollIntoView = vi.fn();
    const link = container.querySelector('a[href="#dr-input"]') as HTMLElement;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });

    link.dispatchEvent(click);

    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(click.defaultPrevented).toBe(true);
    expect(window.location.hash).toBe("");
  });
});
