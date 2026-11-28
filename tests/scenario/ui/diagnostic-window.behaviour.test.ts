// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { renderReport, reportNodes } from "@apps/obsidian/ui/diagnostics/view/render";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { minimalDiagnostics, reportWithEverySection } from "../../support/diagnosticReport";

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
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toEqual(["#dr-input"]);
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
