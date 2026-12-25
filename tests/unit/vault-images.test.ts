import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { noteChunkImages } from "@adapters/research-tools/note/noteImages";
import {
  listedImages,
  vaultFragmentImages,
  vaultSpanOf,
} from "@adapters/research-tools/index/vaultImages";
import type { ImageCandidate, ImageMention } from "@core/media";
import type { ExtractedChunk, SourceReference } from "@core/model";
import { documentSource, markdownSource, pdfSource } from "../support/factories";

const figure = (index: number): ImageCandidate => ({
  id: `f${index}`,
  origin: "document",
  vaultSource: { documentPath: "N.md", locator: `link:${index}.png` },
  alt: `f${index}`,
  sourceUrl: "N.md",
  sourceLabel: "N.md",
  description: `Picture ${index}`,
  descriptionSource: "alt",
  position: { kind: "offset", at: index },
});

const markdown = (startOffset?: number, endOffset?: number): SourceReference => ({
  ...(markdownSource("N.md") as Extract<SourceReference, { kind: "markdown" }>),
  ...(startOffset !== undefined ? { startOffset } : {}),
  ...(endOffset !== undefined ? { endOffset } : {}),
});

describe("vault image listing", () => {
  it("builds a span only for a Markdown or book range that holds characters", () => {
    expect(vaultSpanOf(markdown(5, 50))).toEqual({ path: "N.md", start: 5, end: 50 });
    expect(vaultSpanOf(markdown(5, 50), 10)).toEqual({ path: "N.md", start: 5, end: 15 });
    expect(vaultSpanOf(markdown(5, 8), 10)).toEqual({ path: "N.md", start: 5, end: 8 });
    expect(vaultSpanOf(markdown(5, 5))).toBeUndefined();
    expect(vaultSpanOf(markdown(5))).toBeUndefined();
    const document = (format: "docx" | "txt"): SourceReference => ({
      ...(documentSource(`N.${format}`, format) as Extract<SourceReference, { kind: "document" }>),
      startOffset: 5,
      endOffset: 50,
    });
    expect(vaultSpanOf(document("docx"))).toEqual({ path: "N.docx", start: 5, end: 50 });
    expect(vaultSpanOf(document("txt"))).toBeUndefined();
    expect(
      vaultSpanOf({
        ...(pdfSource("N.pdf", 1) as Extract<SourceReference, { kind: "pdf" }>),
        startOffset: 5,
        endOffset: 50,
      }),
    ).toBeUndefined();
  });

  it("lists each image once across overlapping spans, at most eight, reading a document once", async () => {
    const images = Array.from({ length: 12 }, (_, index) => figure(index));
    const documentImages = vi.fn(async () => images);
    const spans = [
      { path: "N.md", start: 0, end: 6 },
      { path: "N.md", start: 3, end: 12 },
    ];

    const found = await vaultFragmentImages(
      { documentImages, artifacts: new AnswerArtifactRegistry() },
      spans,
    );
    const failed = await vaultFragmentImages(
      {
        documentImages: async () => {
          throw new Error("manifest unavailable");
        },
        artifacts: new AnswerArtifactRegistry(),
      },
      spans,
    );

    expect(found.map((mention) => mention.description)).toEqual(
      Array.from({ length: 8 }, (_, index) => `Picture ${index}`),
    );
    expect(documentImages).toHaveBeenCalledOnce();
    expect(failed).toEqual([]);
  });

  it("joins mention lists without repeating an image or passing the cap", () => {
    const mention = (index: number): ImageMention => ({
      imageId: `img_${index}`,
      description: `Picture ${index}`,
      descriptionSource: "alt",
      sourceUrl: "N.md",
    });
    const first = [mention(1), mention(2)];
    const second = Array.from({ length: 10 }, (_, index) => mention(index + 2));

    expect(listedImages(first, undefined, second).images?.map((entry) => entry.imageId)).toEqual(
      Array.from({ length: 8 }, (_, index) => `img_${index + 1}`),
    );
    expect(listedImages(undefined, [])).toEqual({});
  });

  it("selects note images inside each returned chunk once, at most eight", () => {
    const chunk = (start: number, end: number): ExtractedChunk => ({
      id: `c${start}`,
      source: markdown(start, end),
      text: "x".repeat(end - start),
      contentHash: "h",
    });
    const images = Array.from({ length: 12 }, (_, index) => figure(index));

    const selected = noteChunkImages(images, [chunk(0, 6), chunk(3, 12)], [6, 9]);

    expect(selected.map((candidate) => candidate.id)).toEqual(
      Array.from({ length: 8 }, (_, index) => `f${index}`),
    );
  });
});
