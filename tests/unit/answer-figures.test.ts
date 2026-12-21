import {
  ANSWER_FIGURE_FENCE,
  collectFigureRequests,
  extractAnswerBlocks,
  hideBlockFences,
  MAX_ANSWER_FIGURES,
  MAX_REPORT_BLOCK_CHARS,
  readFigureRequest,
  type FigureResolver,
} from "@core/research/deepResearch";
import { ARTIFACT_LIMITS, MIN_CROP_SIDE, type AnswerImage } from "@core/media";
import { describe, expect, it } from "vitest";

const image: AnswerImage = {
  id: "https://example.org/a.png",
  fullUrl: "https://example.org/a.png",
  alt: "A bridge",
  sourceUrl: "https://example.org/page",
  sourceLabel: "Example",
};

const resolve: FigureResolver = (request) =>
  request.imageId === "img_1"
    ? { ...image, ...(request.crop ? { crop: request.crop } : {}) }
    : undefined;

const fence = (body: unknown): string =>
  `\`\`\`${ANSWER_FIGURE_FENCE}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;

const chartFence = `\`\`\`attest-chart\n{"title":"T","chartType":"bar","series":[{"name":"S","points":[{"x":"a","y":1},{"x":"b","y":2},{"x":"c","y":3},{"x":"d","y":4}]}]}\n\`\`\``;

describe("answer figure fence", () => {
  it("reads a handle with a valid crop and caption and keeps the whole image for a bad crop", () => {
    const crop = [0.1, 0.2, 0.5, 0.4];
    const cases: [unknown, unknown][] = [
      [
        { imageId: "img_1", crop, caption: "  A  bridge " },
        {
          imageId: "img_1",
          crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
          caption: "A bridge",
        },
      ],
      [
        { imageId: "img_1", crop: [0.5, 0, 0.5, 1] },
        { imageId: "img_1", crop: { x: 0.5, y: 0, width: 0.5, height: 1 } },
      ],
      [{ imageId: "img_1", crop: [0.5, 0, 0.51, 1] }, { imageId: "img_1" }],
      [
        { imageId: "img_1", crop: [0, 0, MIN_CROP_SIDE, MIN_CROP_SIDE] },
        { imageId: "img_1", crop: { x: 0, y: 0, width: MIN_CROP_SIDE, height: MIN_CROP_SIDE } },
      ],
      [{ imageId: "img_1", crop: [0, 0, MIN_CROP_SIDE / 2, 1] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [0, -0.1, 0.5, 0.5] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [-0.1, 0, 0.5, 0.5] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [0, 0, 0.5, MIN_CROP_SIDE / 2] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [0, 0.5, 0.5, 0.51] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [0, 0, 0.5] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: [0, 0, "0.5", 0.5] }, { imageId: "img_1" }],
      [{ imageId: "img_1", crop: { x: 0, y: 0, width: 1, height: 1 } }, { imageId: "img_1" }],
      [
        { imageId: "img_1", caption: "x".repeat(ARTIFACT_LIMITS.captionLength + 50) },
        { imageId: "img_1", caption: `${"x".repeat(ARTIFACT_LIMITS.captionLength - 1)}…` },
      ],
      [{ imageId: "img_1", caption: "   " }, { imageId: "img_1" }],
      [{ imageId: "i".repeat(64) }, { imageId: "i".repeat(64) }],
      [{ imageId: "i".repeat(65) }, undefined],
      [{ imageId: "" }, undefined],
      [{ imageId: 3 }, undefined],
      [{ crop }, undefined],
      [{ imageId: "img_1", caption: 3 }, undefined],
      [{ imageId: "img_1", url: "https://example.org/a.png" }, undefined],
      [["img_1"], undefined],
      ["not json", undefined],
    ];

    for (const [body, expected] of cases) {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      expect(readFigureRequest(text), text).toEqual(expected);
    }
  });

  it("puts a one-image gallery and its marker where the fence stood, after the chart in the shared sequence", () => {
    const written = extractAnswerBlocks(
      `Before.\n\n${chartFence}\n\n${fence({ imageId: "img_1", crop: [0, 0, 0.5, 0.5], caption: "Seen" })}\n\nAfter.`,
      resolve,
    );

    expect(written.markdown).toMatch(
      /^Before\.\s+%%attest-artifact report-chart-1%%\s+%%attest-artifact report-chart-2%%\s+After\.$/u,
    );
    expect(written.markdown).not.toContain(ANSWER_FIGURE_FENCE);
    expect(written.blocks[0]).toMatchObject({ type: "chart", id: "report-chart-1" });
    expect(written.blocks.slice(1)).toEqual([
      {
        type: "image-gallery",
        id: "report-chart-2",
        images: [{ ...image, id: "report-chart-2", crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }],
      },
    ]);
  });

  it("drops a fence with no resolver, an unknown handle an oversized body or past the cap, and leaves charts their own cap", () => {
    const text = (figures: number) =>
      [
        ...Array.from({ length: figures }, () => fence({ imageId: "img_1" })),
        fence({ imageId: "img_2" }),
        chartFence,
      ].join("\n\n");

    const oversized = extractAnswerBlocks(
      fence({ imageId: "img_1", caption: "x".repeat(MAX_REPORT_BLOCK_CHARS) }),
      resolve,
    );
    const without = extractAnswerBlocks(text(1));
    const past = extractAnswerBlocks(text(MAX_ANSWER_FIGURES + 1), resolve);

    expect(oversized.blocks).toEqual([]);
    expect(oversized.markdown).not.toContain(ANSWER_FIGURE_FENCE);
    expect(without.blocks.map(({ type }) => type)).toEqual(["chart"]);
    expect(without.markdown).not.toContain(ANSWER_FIGURE_FENCE);
    expect(past.blocks.map(({ type }) => type)).toEqual([
      ...Array.from({ length: MAX_ANSWER_FIGURES }, () => "image-gallery"),
      "chart",
    ]);
    expect(past.blocks.at(-1)?.id).toBe(`report-chart-${MAX_ANSWER_FIGURES + 1}`);
    expect(past.markdown).not.toContain(ANSWER_FIGURE_FENCE);
  });

  it("lists the requests of the closed figure fences in order, reading what extraction reads and nothing else", () => {
    const crop = [0.1, 0.1, 0.5, 0.5];
    const text = [
      "Intro.",
      fence({ imageId: "img_1", crop, caption: "One" }),
      chartFence,
      fence({ imageId: "img_2", extra: true }),
      fence({ imageId: "img_3", caption: "x".repeat(MAX_REPORT_BLOCK_CHARS) }),
      fence("{not json"),
      "- item\n\n  " + fence({ imageId: "img_4" }).replaceAll("\n", "\n  "),
      `\`\`\`${ANSWER_FIGURE_FENCE}\n{"imageId": "img_5"}`,
    ].join("\n\n");

    expect(collectFigureRequests(text)).toEqual([
      { imageId: "img_1", crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, caption: "One" },
      { imageId: "img_4" },
    ]);
    expect(collectFigureRequests("No fences here.")).toEqual([]);
    expect(
      collectFigureRequests(
        Array.from({ length: 150 }, () => fence({ imageId: "img_1" })).join("\n\n"),
      ),
    ).toHaveLength(100);
  });

  it("hides a figure fence while it is streaming, closed or not", () => {
    expect(hideBlockFences(`Before.\n\n${fence({ imageId: "img_1" })}\n\nAfter.`)).not.toContain(
      "img_1",
    );
    expect(hideBlockFences(`Before.\n\n\`\`\`${ANSWER_FIGURE_FENCE}\n{"imageId": "im`).trim()).toBe(
      "Before.",
    );
  });
});
