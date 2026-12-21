import { describe, expect, it } from "vitest";

import { mentionImages } from "@adapters/research-tools/media/mentionImages";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { toImageMention, type ImageCandidate } from "@core/media";

const candidate = (id: string, overrides: Partial<ImageCandidate> = {}): ImageCandidate => ({
  id,
  origin: "page",
  fullUrl: `https://example.com/${id}.png`,
  alt: id,
  sourceUrl: "https://example.com/page",
  sourceLabel: "Example",
  description: `Description of ${id}`,
  descriptionSource: "alt",
  ...overrides,
});

const at = (offset: number) => ({ position: { kind: "offset" as const, at: offset } });

describe("image mentions", () => {
  it("describes an image only when it has a description and carries its size", () => {
    const { description: _, ...bare } = candidate("a");
    expect(toImageMention("img_1", bare)).toBeUndefined();
    expect(toImageMention("img_1", candidate("a", { width: 640, height: 480 }))).toEqual({
      imageId: "img_1",
      description: "Description of a",
      descriptionSource: "alt",
      sourceUrl: "https://example.com/page",
      width: 640,
      height: 480,
    });
  });

  it("lists the described images of a range up to the limit, registering only those", () => {
    const artifacts = new AnswerArtifactRegistry();
    const { description: _, ...bare } = candidate("bare", at(12));
    const images = [
      candidate("before", at(5)),
      candidate("one", at(10)),
      bare,
      candidate("two", at(14)),
      candidate("three", at(15)),
      candidate("end", at(20)),
      candidate("loose"),
    ];
    const range = { kind: "offset" as const, start: 10, end: 20 };

    const mentions = mentionImages(artifacts, images, range, 2);

    expect(mentions.map(({ imageId, description }) => [imageId, description])).toEqual([
      ["img_1", "Description of one"],
      ["img_2", "Description of two"],
    ]);
    expect(artifacts.resolve("img_3")).toBeUndefined();
    expect(mentionImages(artifacts, images, range, 1)[0].imageId).toBe("img_1");
    expect(mentionImages(artifacts, images, undefined).map((m) => m.imageId)).toEqual([
      "img_3",
      "img_1",
      "img_2",
      "img_4",
      "img_5",
      "img_6",
    ]);
    expect(mentionImages(undefined, images, range)).toEqual([]);
  });
});
