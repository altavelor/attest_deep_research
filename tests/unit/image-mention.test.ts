import { describe, expect, it } from "vitest";

import { imagesOfPassages } from "@adapters/research-tools/web/pageSearchImages";
import { registerFetchedPageImages } from "@adapters/research-tools/web/registeredPage";
import { mentionImages } from "@adapters/research-tools/media/mentionImages";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { MAX_IMAGE_MENTIONS, toImageMention, type ImageCandidate } from "@core/media";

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

  it("repeats only a public source address, without its fragment and within the bound", () => {
    const mentioned = (sourceUrl: string) =>
      toImageMention("img_1", candidate("a", { sourceUrl }))?.sourceUrl;

    const long = mentioned(`https://example.com/page?q=${"x".repeat(5_000)}#${"y".repeat(5_000)}`);

    expect(long).toHaveLength(2_048);
    expect(long).not.toContain("#");
    expect(mentioned("https://example.com/page#top")).toBe("https://example.com/page");
    expect(mentioned("http://localhost:8080/page")).toBeUndefined();
    expect(mentioned("https://user:secret@example.com/page")).toBeUndefined();
  });

  it("lists the images of passages once per image, in all at most eight, and none without a record", async () => {
    const images = (prefix: string, from: number) =>
      Array.from({ length: 5 }, (_, index) => candidate(`${prefix}${index}`, at(from + index)));
    const records: Record<string, unknown> = {
      shared: { images: images("s", 0) },
      other: { images: images("o", 100) },
      bare: {},
    };
    const get = vi.fn(async (id: string) => {
      if (id === "broken") throw new Error("storage");
      return records[id];
    });
    const deps = { webPages: { get } as never, artifacts: new AnswerArtifactRegistry() };
    const span = (evidenceId: string, offset: number, length: number) => ({
      evidenceId,
      offset,
      length,
    });
    const ids = async (...spans: ReturnType<typeof span>[]) =>
      (await imagesOfPassages(deps, spans)).map(({ description }) => description);

    expect(await ids(span("shared", 0, 4), span("shared", 2, 3))).toEqual([
      "Description of s0",
      "Description of s1",
      "Description of s2",
      "Description of s3",
      "Description of s4",
    ]);
    expect(await ids(span("shared", 0, 10), span("other", 100, 10))).toHaveLength(8);
    expect(await ids(span("bare", 0, 10), span("broken", 0, 10), span("missing", 0, 10))).toEqual(
      [],
    );
    expect(get).toHaveBeenCalledTimes(6);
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

  it("registers nothing for images whose source cannot be repeated and at most eight on a fetched page", () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register(Array.from({ length: 60 }, (_, index) => candidate(`old${index}`)));
    const hostile = Array.from({ length: 200 }, (_, index) =>
      candidate(`page${index}`, { sourceUrl: "https://localhost/canonical" }),
    );

    expect(mentionImages(artifacts, hostile, undefined)).toEqual([]);
    expect(artifacts.resolve("img_1")?.id).toBe("old0");
    expect(artifacts.register([candidate("next")])[0].handle).toBe("img_61");

    const fetched = registerFetchedPageImages(artifacts, hostile);

    expect(fetched.images).toBeUndefined();
    expect(fetched.imageIds).toHaveLength(MAX_IMAGE_MENTIONS);
    expect(artifacts.resolve("img_10")?.id).toBe("old9");
  });
});
