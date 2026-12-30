import { describe, expect, it } from "vitest";

import { imagesInRange } from "@core/media";

describe("images in a range", () => {
  it("includes an image at the start, excludes one at the end and ignores unpositioned ones", () => {
    const at = (id: string, offset?: number) => ({
      id,
      ...(offset === undefined ? {} : { position: { kind: "offset" as const, at: offset } }),
    });
    const images = [at("before", 9), at("start", 10), at("inside", 15), at("end", 20), at("none")];
    expect(imagesInRange(images, { kind: "offset", start: 10, end: 20 }).map((i) => i.id)).toEqual([
      "start",
      "inside",
    ]);
  });
});
