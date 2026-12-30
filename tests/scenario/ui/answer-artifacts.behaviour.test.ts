// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Component, TFile } from "obsidian";

import {
  disposeAnswerArtifacts,
  renderAnswerArtifacts,
  type ArtifactRenderOptions,
} from "@apps/obsidian/ui/chat/artifacts/artifactRenderer";
import { renderAssistantMessageContent } from "@apps/obsidian/ui/chat/assistantMessageRenderer";
import { resolveAnswerImageSource } from "@apps/obsidian/ui/chat/artifacts/imageSourceResolver";
import type { ChatTranscriptOptions } from "@apps/obsidian/ui/chat/ChatTranscript";
import type { ChatDisplayMessage } from "@core/conversation";
import type { AnswerArtifact, ChartArtifact } from "@core/media";
import type { DocumentImageResolver } from "@application/ports";
import { createTranslator } from "@adapters/i18n";
import {
  advanceTime,
  createContainer,
  installResizeObserverMock,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { WorkflowUiStore } from "@apps/obsidian/ui/chat/workflow/index";

const t = createTranslator("en").t;
import { trackObjectUrls, type ObjectUrlTracker } from "../../support/objectUrls";
import { settle } from "../../support/async";
import { metricsArtifact, retrieved, webSource } from "../../support/factories";
import { transcriptOptions } from "../../support/transcriptOptions";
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

function renderOptions(extra: Partial<ArtifactRenderOptions> = {}): ArtifactRenderOptions {
  return {
    app: vaultApp({}),
    t,
    locale: "en",
    answerDate: "2026-01-01T12:00:00.000Z",
    citation: () => undefined,
    openCitation: () => {},
    ...extra,
  };
}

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
      renderOptions(),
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
      renderOptions(),
    );

    expect(rendered).toBe(true);
    expect(container.querySelectorAll(".attest-gallery")).toHaveLength(1);
    expect(container.querySelector(".attest-artifact__title")?.textContent).toBe("Valid");
    expect(container.innerHTML).not.toContain("passwd");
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
      renderOptions(),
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
      renderOptions(),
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
      renderOptions({ app: vaultApp({ "notes/report.md": file }) }),
    );
    await settle();

    expect(container.querySelector("img")?.getAttribute("src")).toBe("app://vault/notes/report.md");
    expect(tracker.created).toHaveLength(0);
  });
});

describe("pictures a chat stored", () => {
  const stored = {
    id: "report-chart-1",
    alt: "Page 2 of Report",
    sourceUrl: "https://docs.example.com/report.pdf",
    sourceLabel: "Report",
    chatImage: "page_1",
    crop: { x: 0.25, y: 0.5, width: 0.5, height: 0.4 },
  };

  it("reads the picture from the store, crops it and frees its object URL, and marks one the store lacks as unavailable", async () => {
    const read = vi.fn(async (id: string) =>
      id === "page_1"
        ? { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" as const }
        : undefined,
    );
    renderAnswerArtifacts(container, [gallery([stored])], renderOptions({ chatImages: { read } }));
    await settle();

    expect(read).toHaveBeenCalledExactlyOnceWith("page_1");
    expect(tracker.created).toHaveLength(1);
    const crop = container.querySelector<HTMLElement>(".attest-gallery__crop")!;
    expect(crop.style.getPropertyValue("--attest-crop-w")).toBe("0.5");
    expect(crop.querySelector("img")?.getAttribute("src")).toBe(tracker.created[0]);
    disposeAnswerArtifacts(container);
    expect(tracker.live()).toHaveLength(0);

    const absent = createContainer();
    renderAnswerArtifacts(
      absent,
      [gallery([{ ...stored, chatImage: "gone" }])],
      renderOptions({ chatImages: { read } }),
    );
    const lacking = createContainer();
    renderAnswerArtifacts(lacking, [gallery([stored])], renderOptions());
    await settle();

    for (const host of [absent, lacking]) {
      expect(host.querySelector<HTMLButtonElement>(".attest-gallery__trigger")?.disabled).toBe(
        true,
      );
      expect(host.querySelector(".attest-artifact__unavailable")).not.toBeNull();
    }
  });

  it("asks the store for no picture whose id could name another file, even when the image skipped validation", async () => {
    const read = vi.fn();

    const source = await resolveAnswerImageSource(
      { ...stored, chatImage: "../chat-2/page_1" },
      { app: vaultApp({}), chatImages: { read } },
      true,
    );

    expect(source).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it("renders nothing for a stored picture whose id could name another file", async () => {
    const read = vi.fn();
    renderAnswerArtifacts(
      container,
      [gallery([{ ...stored, chatImage: "../chat-2/page_1" }])],
      renderOptions({ chatImages: { read } }),
    );
    await settle();

    expect(read).not.toHaveBeenCalled();
    expect(container.querySelector("img")).toBeNull();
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
      renderOptions({ documentImages }),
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
    renderAnswerArtifacts(container, [gallery([embeddedImage])], renderOptions({ documentImages }));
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
    renderAnswerArtifacts(container, [chart], renderOptions());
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

describe("blocks of an answer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens the popover of a chip's source and dates the timeline from the answer", async () => {
    const id = "source-1:revision-1";
    const source = webSource("https://example.org/rates");
    const message: ChatDisplayMessage = {
      role: "assistant",
      content: "Rates.",
      createdAt: "2026-01-01T12:00:00.000Z",
      evidence: [retrieved(id, source, "Rates rose.")],
      answer: {
        question: "Rates?",
        answer: "Rates.",
        citations: [{ id, label: "Rates", source }],
        followUpQuestions: [],
        createdAt: "2020-05-16T12:00:00.000Z",
        artifacts: [
          {
            type: "timeline",
            id: "timeline_1",
            title: "Decisions",
            citationIds: [id, "web:unknown"],
            items: [
              { at: "2020-02", title: "Cut" },
              { at: "2020-07", title: "Meeting" },
            ],
          },
        ],
      },
    };
    const options: ChatTranscriptOptions = {
      ...transcriptOptions({ messages: [message] }, () => {}),
      app: new App(),
      t,
      onOpenRegistryRevision: vi.fn(),
    };

    renderAssistantMessageContent(container, message, options);
    await settle();

    const chips = container.querySelectorAll<HTMLButtonElement>(".attest-block__chip");
    expect(Array.from(chips, (chip) => chip.textContent)).toEqual(["[1]"]);
    const chip = chips[0]!;
    const ref = expect.objectContaining({ number: 1, chunkIds: new Set([id]) });
    chip.dispatchEvent(new Event("focus"));
    chip.dispatchEvent(new Event("mouseenter"));
    expect(vi.mocked(options.onOpenCitationPopover).mock.calls).toEqual([
      [chip, ref],
      [chip, ref],
    ]);
    chip.dispatchEvent(new Event("blur"));
    chip.dispatchEvent(new Event("mouseleave"));
    expect(options.onScheduleCitationPopoverClose).toHaveBeenCalledTimes(2);
    chip.click();
    expect(options.onOpenRegistryRevision).toHaveBeenCalledWith(id);
    expect(container.querySelector(".is-next .attest-block__event-title")?.textContent).toBe(
      "Meeting next",
    );
  });

  it("copies a block as its Markdown and says when the clipboard refuses", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const table: AnswerArtifact = {
      type: "table",
      id: "table_1",
      title: "Rates by bank",
      columns: [{ label: "Bank" }, { label: "Rate", numeric: true }],
      rows: [["A", 16]],
    };
    renderAnswerArtifacts(container, [metricsArtifact("metrics_1"), table], renderOptions());
    takeNotices();
    expect(container.querySelectorAll(".attest-block__table td")).toHaveLength(2);
    const copy = container.querySelector<HTMLButtonElement>(".attest-block__copy")!;

    copy.click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("**Key rate**\n\n- Now: 16.62");
    expect(takeNotices().map((notice) => notice.message)).toEqual([t("common.copiedToClipboard")]);

    writeText.mockRejectedValueOnce(new Error("denied"));
    copy.click();
    await settle();

    expect(takeNotices().map((notice) => notice.message)).toEqual([
      t("chat.artifact.block.copyFailed"),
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
      "%%attest-artifact report-chart-3%%",
      "End.",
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
          {
            type: "image-gallery",
            id: "report-chart-3",
            images: [
              {
                ...embeddedImage,
                id: "report-chart-3",
                alt: "Cropped bridge",
                sourceUrl: "https://example.org/page",
                fullUrl: "https://example.org/bridge.png",
                vaultSource: undefined,
                crop: { x: 0.25, y: 0.5, width: 0.5, height: 0.4 },
              },
            ],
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
        ? `chart: ${child.querySelector(".attest-artifact__title")?.textContent ?? child.querySelector("img")?.alt}`
        : child.matches(".attest-artifacts")
          ? Array.from(child.children, (artifact) => artifact.className).join(" + ")
          : `text: ${child.textContent}`,
    );
    expect(layout).toEqual([
      "text: First [1].\n\n",
      "chart: Second chart",
      "text: \nSecond.\nThird.\nFourth.\n",
      "chart: Rate [web-source-1]",
      "text: %%attest-artifact chart_1%%\nLast.\n",
      "chart: Cropped bridge",
      "text: End.",
      "attest-artifact attest-chart + attest-artifact attest-gallery",
    ]);
    const crop = answerEl.querySelector<HTMLElement>(".attest-gallery__crop")!;
    expect(
      ["x", "y", "w", "h"].map((side) => crop.style.getPropertyValue(`--attest-crop-${side}`)),
    ).toEqual(["0.25", "0.5", "0.5", "0.4"]);
    expect(crop.querySelector("img")?.className).toBe("");
    expect(answerEl.querySelectorAll(".attest-gallery__crop")).toHaveLength(1);

    const img = crop.querySelector("img")!;
    const natural = (width: number, height: number) => {
      Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
      Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
    };
    natural(0, 0);
    img.dispatchEvent(new Event("load"));
    expect(crop.style.getPropertyValue("--attest-crop-ratio")).toBe("");
    natural(200, 100);
    img.dispatchEvent(new Event("load"));
    expect(crop.style.getPropertyValue("--attest-crop-ratio")).toBe("2.5");
    img.dispatchEvent(new Event("error"));
    expect(answerEl.querySelector(".attest-gallery__crop")).toBeNull();
    expect(
      answerEl.querySelector<HTMLButtonElement>(".attest-gallery__trigger:disabled"),
    ).not.toBeNull();
    expect(answerEl.querySelectorAll(".attest-chat__citation-anchor")).toHaveLength(1);
    expect(answerEl.querySelector(".attest-chart__value")?.textContent).toBe("1,5");
  });
});

describe("entrance of answer artifacts", () => {
  beforeEach(useDomFakeTimers);
  afterEach(restoreDomTimers);

  const metrics: AnswerArtifact = {
    type: "metrics",
    id: "m1",
    title: "Scores",
    items: [
      { label: "Single", value: 3899 },
      { label: "Multi", value: 22639 },
    ],
  };
  const bars: AnswerArtifact = {
    type: "chart",
    id: "c1",
    title: "Gain",
    chartType: "bar",
    series: [
      {
        name: "Gain",
        points: [
          { x: "A", y: 1.5 },
          { x: "B", y: 2 },
        ],
      },
    ],
  };

  it("marks each block as entering in order, indexes its parts, counts figures up and drops the mark when the window ends", async () => {
    const elapsed = new Map([
      ["m1", 0],
      ["c1", 400],
    ]);
    renderAnswerArtifacts(
      container,
      [metrics, bars],
      renderOptions({ entrance: (id) => ({ elapsedMs: elapsed.get(id)! }) }),
    );
    const [first, second] = Array.from(container.querySelectorAll<HTMLElement>(".attest-artifact"));

    expect(first!.classList.contains("attest-artifact--enter")).toBe(true);
    expect(
      [first!, second!].map((figure) => figure.style.getPropertyValue("--attest-art-i")),
    ).toEqual(["0", "1"]);
    expect(second!.style.getPropertyValue("--attest-enter-elapsed")).toBe("400ms");
    const values = Array.from(
      first!.querySelectorAll(".attest-block__value"),
      (el) => el.textContent,
    );
    expect(values).toEqual(["0", "0"]);
    expect(
      Array.from(first!.querySelectorAll<HTMLElement>(".attest-block__card"), (card) =>
        card.style.getPropertyValue("--attest-i"),
      ),
    ).toEqual(["0", "1"]);
    expect(
      second!
        .querySelector<HTMLElement>(".attest-chart__bar")!
        .style.getPropertyValue("--attest-i"),
    ).toBe("0");

    await advanceTime(2000);
    expect(
      Array.from(first!.querySelectorAll(".attest-block__value"), (el) => el.textContent),
    ).toEqual(["3,899", "22,639"]);

    const done = Object.assign(new Event("animationend"), { animationName: "attest-art-window" });
    first!.dispatchEvent(done);
    expect(first!.classList.contains("attest-artifact--enter")).toBe(false);
    expect(second!.classList.contains("attest-artifact--enter")).toBe(true);
  });

  it("animates a finished answer's blocks only for a run that was watched live", () => {
    const message: ChatDisplayMessage = {
      role: "assistant",
      content: "Scores.\n\n%%attest-artifact m1%%",
      createdAt: "2026-01-01T00:00:00.000Z",
      answer: {
        question: "Scores?",
        answer: "Scores.",
        citations: [],
        followUpQuestions: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        artifacts: [metrics],
      },
    };
    const store = new WorkflowUiStore();
    const draw = async () => {
      const host = createContainer();
      renderAssistantMessageContent(host, message, {
        app: new App(),
        t,
        locale: "en",
        markdownContext: new Component(),
        isDebugMode: false,
        workflowUiStore: store,
        onOpenToolOutput: () => {},
        onOpenCitationPopover: () => {},
        onScheduleCitationPopoverClose: () => {},
        onScrollCitationBlockIntoView: () => {},
      } as unknown as ChatTranscriptOptions);
      await settle();
      return host.querySelector(".attest-artifact");
    };

    return draw().then(async (history) => {
      expect(history!.classList.contains("attest-artifact--enter")).toBe(false);
      store.openEntranceLog("message:2026-01-01T00:00:00.000Z");
      expect((await draw())!.classList.contains("attest-artifact--enter")).toBe(true);
    });
  });
});
