import { describe, expect, it } from "vitest";

import { describeImage, isJunkAlt, MAX_DESCRIPTION_CHARS } from "@core/media";

describe("image description", () => {
  it("takes the first usable source in order and reports which one it was", () => {
    const sources = {
      alt: "Harbour at dusk",
      caption: "Boats in the harbour",
      title: "Harbour title",
      ariaLabel: "Harbour label",
      jsonLd: "Harbour structured",
      before: "Before text.",
      after: "After text.",
    };
    const { alt, caption, title, ariaLabel, jsonLd, before, after } = sources;
    expect(describeImage(sources)).toEqual({ text: alt, source: "alt" });
    expect(describeImage({ ...sources, alt: "IMG_0412" })).toEqual({
      text: caption,
      source: "caption",
    });
    expect(describeImage({ title, ariaLabel, jsonLd, before, after })).toEqual({
      text: title,
      source: "attribute",
    });
    expect(describeImage({ ariaLabel, jsonLd, before, after })).toEqual({
      text: ariaLabel,
      source: "attribute",
    });
    expect(describeImage({ title: "photo.jpg", jsonLd, before, after })).toEqual({
      text: jsonLd,
      source: "attribute",
    });
    expect(describeImage({ alt: "  ", before, after })).toEqual({
      text: "Before text. After text.",
      source: "context",
    });
    expect(describeImage({ after })).toEqual({ text: after, source: "context" });
    expect(describeImage({ alt: "Image 3", caption: " ", before: " " })).toBeUndefined();
  });

  it("treats empty alt, file names, numbered labels, digits and the page title as junk", () => {
    const junk = [
      "",
      "  ",
      "IMG_1234",
      "DSC_0412",
      "photo.JPG",
      "Image 3",
      "Picture 1",
      "Figure 2",
      "Photo",
      "2019 - 05",
      "Page Title",
    ];
    const kept = [
      "Photo of the old harbour",
      "Figure 2 shows the harbour",
      "Table 4",
      "2019 harbour",
    ];
    expect(junk.filter((alt) => !isJunkAlt(alt, "page  title"))).toEqual([]);
    expect(kept.filter((alt) => isJunkAlt(alt))).toEqual([]);
  });

  it("collapses whitespace and cuts a description at the limit", () => {
    const described = describeImage({ alt: `${"word ".repeat(100)}\n end` });
    expect(described?.text).toHaveLength(MAX_DESCRIPTION_CHARS);
    expect(described?.text.endsWith("…")).toBe(true);
    expect(described?.text).not.toMatch(/\s{2}|\n/);
  });
});
