// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Component, TFile } from "obsidian";

import {
  disposeAnswerArtifacts,
  renderAnswerArtifacts,
} from "@apps/obsidian/ui/chat/artifacts/artifactRenderer";
import { renderAssistantMessageContent } from "@apps/obsidian/ui/chat/assistantMessageRenderer";
import type { ChatTranscriptOptions } from "@apps/obsidian/ui/chat/ChatTranscript";
import type { ChatDisplayMessage } from "@core/conversation";
import type { AnswerArtifact, ChartArtifact } from "@core/media";
import type { DocumentImageResolver } from "@application/ports";
import { createTranslator } from "@adapters/i18n";
import { createContainer, installResizeObserverMock, resetDom } from "../../support/domHarness";

const t = createTranslator("en").t;
import { trackObjectUrls, type ObjectUrlTracker } from "../../support/objectUrls";
import { settle } from "../../support/async";
import { metricsArtifact } from "../../support/factories";
import { takeNotices } from "../../support/obsidian/notice";

const documentImages: DocumentImageResolver = {
  resolve: async () => ({
    data: new Uint8Array([1, 2, 3]),
    format: "png",
    width: 10,
    height: 10,
  }),
};

function vaultApp(files: Record<string, TFile>): App {
  return {
    vault: {
      getAbstractFileByPath: (path: string) => files[path] ?? null,
      getResourcePath: (file: TFile) => `app://vault/${file.path}`,
    },
  } as unknown as App;
}

function gallery(images: unknown[]): AnswerArtifact {
  return { type: "image-gallery", id: "g1", title: "Figures", images } as AnswerArtifact;
}

const embeddedImage = {
  id: "embedded",
  alt: "Diagram",
  sourceUrl: "notes/report.md",
  sourceLabel: "report.md",
  vaultSource: { documentPath: "notes/report.md", locator: "img-1" },
};

let container: HTMLElement;
let tracker: ObjectUrlTracker;

beforeEach(() => {
  container = createContainer();
  tracker = trackObjectUrls();
});

afterEach(() => {
  tracker.restore();
  resetDom();
});

describe("saved answer artifacts with untrusted content", () => {
  it("renders nothing for artifacts that fail validation", () => {
    const rendered = renderAnswerArtifacts(
      container,
      [
        gallery([
          {
            id: "javascript-source",
            alt: "Bad",
            sourceUrl: "javascript:alert(1)",
            sourceLabel: "evil",
            fullUrl: "https://example.org/a.png",
          },
        ]),
      ],
      { app: vaultApp({}), t, locale: "en", markdownContext: new Component() },
    );

    expect(rendered).toBe(false);
    expect(container.querySelector(".attest-gallery")).toBeNull();
  });

  it("rejects a gallery holding a vault path that escapes the vault, keeping valid ones", () => {
    const escaping = {
      ...embeddedImage,
      id: "escaping",
      sourceUrl: "../../etc/passwd",
      vaultSource: { documentPath: "../../etc/passwd", locator: "img-1" },
    };
    const rendered = renderAnswerArtifacts(
      container,
      [
        { ...gallery([escaping]), id: "bad" },
        { ...gallery([embeddedImage]), id: "good", title: "Valid" },
      ],
      { app: vaultApp({}), t, locale: "en", markdownContext: new Component() },
    );

    expect(rendered).toBe(true);
    expect(container.querySelectorAll(".attest-gallery")).toHaveLength(1);
    expect(container.querySelector(".attest-artifact__title")?.textContent).toBe("Valid");
    expect(container.innerHTML).not.toContain("passwd");
  });

  it("draws a block without a renderer of its own as its Markdown", async () => {
    renderAnswerArtifacts(container, [metricsArtifact("metrics_1")], {
      app: vaultApp({}),
      t,
      locale: "en",
      markdownContext: new Component(),
    });
    await settle();

    expect(container.querySelector(".attest-artifact")?.textContent).toBe(
      "**Key rate**\n\n- Now: 16.62",
    );
    expect(container.querySelector(".attest-chart__plot")).toBeNull();
  });

  it("keeps an untrusted alt text as text rather than markup", async () => {
    renderAnswerArtifacts(
      container,
      [
        gallery([
          {
            ...embeddedImage,
            alt: "<img src=x onerror=alert(1)>",
            sourceUrl: "https://example.org/page",
            fullUrl: "https://example.org/ok.png",
            vaultSource: undefined,
          },
        ]),
      ],
      { app: vaultApp({}), t, locale: "en", markdownContext: new Component() },
    );

    await settle();

    expect(container.querySelector(".attest-gallery__alt")?.textContent).toBe(
      "<img src=x onerror=alert(1)>",
    );
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.querySelector("img")?.getAttribute("alt")).toBe(
      "<img src=x onerror=alert(1)>",
    );
    expect(container.querySelector("[onerror]")).toBeNull();
  });

  it("marks an unavailable vault image instead of rendering a broken picture", async () => {
    renderAnswerArtifacts(
      container,
      [
        gallery([
          { ...embeddedImage, vaultSource: { ...embeddedImage.vaultSource, locator: "file" } },
        ]),
      ],
      { app: vaultApp({}), t, locale: "en", markdownContext: new Component() },
    );
    await settle();

    const trigger = container.querySelector<HTMLButtonElement>(".attest-gallery__trigger");
    expect(trigger?.disabled).toBe(true);
    expect(container.querySelector(".attest-artifact__unavailable")).not.toBeNull();
  });

  it("serves a vault file image from its resource path without an object URL", async () => {
    const file = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: "notes/report.md",
      stat: { size: 1, mtime: 2, ctime: 0 },
    });
    renderAnswerArtifacts(
      container,
      [
        gallery([
          { ...embeddedImage, vaultSource: { ...embeddedImage.vaultSource, locator: "file" } },
        ]),
      ],
      {
        app: vaultApp({ "notes/report.md": file }),
        t,
        locale: "en",
        markdownContext: new Component(),
      },
    );
    await settle();

    expect(container.querySelector("img")?.getAttribute("src")).toBe("app://vault/notes/report.md");
    expect(tracker.created).toHaveLength(0);
  });
});

describe("answer artifact disposal", () => {
  it("revokes every object URL of a gallery and stops watching a chart's width", async () => {
    const observer = installResizeObserverMock();
    const chart: ChartArtifact = {
      type: "chart",
      id: "c1",
      title: "Rates",
      chartType: "bar",
      series: [{ name: "Rate", points: [{ x: "A", y: 1 }] }],
    };
    renderAnswerArtifacts(
      container,
      [gallery([embeddedImage, { ...embeddedImage, id: "second" }]), chart],
      { app: vaultApp({}), t, locale: "en", markdownContext: new Component(), documentImages },
    );
    await settle();

    expect(tracker.created).toHaveLength(2);
    expect(tracker.live()).toHaveLength(2);

    disposeAnswerArtifacts(container);

    expect(tracker.live()).toHaveLength(0);
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("revokes an object URL resolved after the gallery was detached", async () => {
    renderAnswerArtifacts(container, [gallery([embeddedImage])], {
      app: vaultApp({}),
      t,
      locale: "en",
      markdownContext: new Component(),
      documentImages,
    });
    container.innerHTML = "";
    await settle();

    expect(tracker.live()).toHaveLength(0);
  });
});

describe("copying a chart", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("copies a PNG, or the data table when the clipboard refuses the picture, and says which", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    const write = vi.fn(async (_items: Array<{ data: Record<string, unknown> }>) => {});
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, unknown>) {}
      },
    );
    vi.stubGlobal("navigator", { clipboard: { write, writeText } });
    const chart: ChartArtifact = {
      type: "chart",
      id: "c1",
      title: "Rates",
      chartType: "bar",
      series: [{ name: "Rate", points: [{ x: "![x](https://e.org/p)", y: 1 }] }],
    };
    renderAnswerArtifacts(container, [chart], {
      app: vaultApp({}),
      t,
      locale: "en",
      markdownContext: new Component(),
    });
    takeNotices();

    container.querySelector<HTMLButtonElement>(".attest-chart__copy")!.click();
    await settle();

    expect(Object.keys(write.mock.calls[0]![0][0]!.data)).toEqual(["image/png"]);
    expect(writeText).not.toHaveBeenCalled();
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      t("chat.artifact.chart.copied"),
    ]);

    write.mockRejectedValue(new Error("denied"));
    container.querySelector<HTMLButtonElement>(".attest-chart__copy")!.click();
    await settle();

    expect(writeText.mock.calls[0]?.[0]).toContain("| Category | Rate |");
    expect(writeText.mock.calls[0]?.[0]).not.toContain("![x](");
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      t("chat.artifact.chart.copiedTable"),
    ]);

    writeText.mockRejectedValueOnce(new Error("denied"));
    container.querySelector<HTMLButtonElement>(".attest-chart__copy")!.click();
    await settle();

    expect(takeNotices().map((notice) => notice.message)).toEqual([
      t("chat.artifact.chart.copyFailed"),
    ]);
  });
});

describe("answer artifact placement", () => {
  function chart(id: string, title: string): ChartArtifact {
    return {
      type: "chart",
      id,
      title,
      chartType: "bar",
      series: [
        {
          name: "Rate",
          points: [
            { x: "A", y: 1.5 },
            { x: "B", y: 2 },
          ],
        },
      ],
    };
  }

  it("draws each marked report chart in place and keeps other artifacts after the text", async () => {
    const source = {
      id: "web-source-1",
      kind: "web" as const,
      title: "Rates",
      url: "https://example.org/rates",
      snippet: "",
      retrievedAt: "2026-01-01T00:00:00.000Z",
      wasContentFetched: true,
    };
    const content = [
      "First [web-source-1].",
      "",
      "%%attest-artifact report-chart-2%%",
      "",
      "Second.",
      "%%attest-artifact report-chart-9%%",
      "Third.",
      "%%attest-artifact report-chart-2%%",
      "Fourth.",
      "%%attest-artifact report-chart-1%%",
      "%%attest-artifact chart_1%%",
      "Last.",
    ].join("\n");
    const message: ChatDisplayMessage = {
      role: "assistant",
      content,
      createdAt: "2026-01-01T00:00:00.000Z",
      evidence: [{ id: "web-source-1", text: "Rates rose.", score: 1, contentHash: "h", source }],
      answer: {
        question: "Rates?",
        answer: content,
        citations: [{ id: "web-source-1", label: "Rates", source }],
        followUpQuestions: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        artifacts: [
          chart("report-chart-1", "Rate [web-source-1]"),
          chart("report-chart-2", "Second chart"),
          chart("chart_1", "Thinking chart"),
          {
            ...gallery([
              {
                ...embeddedImage,
                sourceUrl: "https://example.org/page",
                fullUrl: "https://example.org/figure.png",
                vaultSource: undefined,
              },
            ]),
            id: "report-gallery-1",
          },
        ],
      },
    };
    const options = {
      app: new App(),
      t,
      locale: "de",
      markdownContext: new Component(),
      isDebugMode: false,
      onOpenToolOutput: () => {},
      onOpenCitationPopover: () => {},
      onScheduleCitationPopoverClose: () => {},
      onScrollCitationBlockIntoView: () => {},
    } as unknown as ChatTranscriptOptions;

    renderAssistantMessageContent(container, message, options);
    await settle();

    const answerEl = container.querySelector(".attest-chat__answer-content")!;
    const layout = Array.from(answerEl.children, (child) =>
      child.matches(".attest-chat__answer-artifact-slot")
        ? `chart: ${child.querySelector(".attest-artifact__title")?.textContent}`
        : child.matches(".attest-artifacts")
          ? Array.from(child.children, (artifact) => artifact.className).join(" + ")
          : `text: ${child.textContent}`,
    );
    expect(layout).toEqual([
      "text: First [1].\n\n",
      "chart: Second chart",
      "text: \nSecond.\nThird.\nFourth.\n",
      "chart: Rate [web-source-1]",
      "text: %%attest-artifact chart_1%%\nLast.",
      "attest-artifact attest-chart + attest-artifact attest-gallery",
    ]);
    expect(answerEl.querySelectorAll(".attest-chat__citation-anchor")).toHaveLength(1);
    expect(answerEl.querySelector(".attest-chart__value")?.textContent).toBe("1,5");
  });
});
