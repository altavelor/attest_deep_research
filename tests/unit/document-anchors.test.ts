import { describe, expect, it } from "vitest";

import { ZipArchive, normalizeText } from "@adapters/extractors/common";
import {
  anchoredOffset,
  anchoredOffsets,
  docxTextWithAnchors,
  epubTextWithAnchors,
  fb2TextWithAnchors,
} from "@adapters/extractors/documentAnchors";
import { IMAGE_EXTRACTION_LIMITS } from "@core/media";
import { zip } from "../support/zipArchive";

vi.mock("@core/media", async (importOriginal) =>
  (await import("../support/smallImageLimits")).withSmallImageLimits(await importOriginal()),
);

const { maxRefsPerDocument } = IMAGE_EXTRACTION_LIMITS;
const container = '<container><rootfile full-path="OEBPS/content.opf"/></container>';

function epubOf(chapters: string[]): ZipArchive {
  const items = chapters.map(
    (_, index) =>
      `<item id="c${index}" href="c${index}.xhtml" media-type="application/xhtml+xml"/>`,
  );
  const spine = chapters.map((_, index) => `<itemref idref="c${index}"/>`);
  return ZipArchive.read(
    zip({
      "META-INF/container.xml": container,
      "OEBPS/content.opf": `<package><manifest>${items.join("")}</manifest><spine>${spine.join("")}</spine></package>`,
      ...Object.fromEntries(chapters.map((chapter, index) => [`OEBPS/c${index}.xhtml`, chapter])),
    }),
  );
}

const drawing = (embed: string) => `<w:drawing><a:blip r:embed="${embed}"/></w:drawing>`;
const paragraph = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

function before(text: string, offset: number): string {
  return normalizeText(text).slice(0, offset);
}

describe("document text anchors", () => {
  it("keeps DOCX text and anchors each drawing at the words before it", () => {
    const anchored = docxTextWithAnchors(
      paragraph(run("Intro &amp; plan")) +
        paragraph(run("Sales rose"), drawing("rId1"), run(" in March.")) +
        paragraph(drawing("rId2")) +
        paragraph(run("Closing.")),
    );

    expect(anchored.text).toBe("Intro & plan\n\nSales rose in March.\n\nClosing.");
    expect(anchored.drawings.map((entry) => entry.embed)).toEqual(["rId1", "rId2"]);
    expect(
      anchored.anchors.map(({ ordinal, offset }) => [ordinal, before(anchored.text, offset)]),
    ).toEqual([
      [0, "Intro & plan\n\nSales rose"],
      [1, "Intro & plan\n\nSales rose in March."],
    ]);
  });

  it("keeps EPUB text and anchors each image tag at the words before it", () => {
    const anchored = epubTextWithAnchors(
      epubOf([
        '<html><body><p>One</p><img src="a.png" alt="x &amp; y"/></body></html>',
        '<html><body><p>Two</p><image xlink:href="b.png"/></body></html>',
      ]),
    );

    expect(anchored.text).toBe("   One    \n\n   Two    ");
    expect(anchored.images).toEqual([
      { path: "OEBPS/a.png", alt: "x & y" },
      { path: "OEBPS/b.png" },
    ]);
    expect(anchored.anchors.map(({ offset }) => before(anchored.text, offset))).toEqual([
      "One",
      "One\n\n   Two",
    ]);
  });

  it("keeps FB2 text and anchors each image that names a binary", () => {
    const anchored = fb2TextWithAnchors(
      '<FictionBook><body><p>Alpha</p><image l:href="#a"/><p>Beta</p><image xlink:href="#b"/><image/></body></FictionBook>',
    );

    expect(anchored.text).toBe(" Alpha   Beta   ");
    expect(anchored.images).toEqual([{ id: "a" }, { id: "b" }]);
    expect(anchored.anchors.map(({ offset }) => before(anchored.text, offset))).toEqual([
      "Alpha",
      "Alpha   Beta",
    ]);
  });

  it("maps raw offsets to the length of the cleaned prefix, in one pass or one by one", () => {
    const raw = "  a \t\r\nb\n\n\n\nc\u00a0 \n";
    const offsets = [0, 1, 3, 5, 6, 7, 9, 12, 13, raw.length];

    expect(anchoredOffset("a \n\n\n b \t\n")).toBe(normalizeText("a \n\n\n b \t\n").length);
    expect(anchoredOffsets(raw, offsets)).toEqual(
      offsets.map((offset) => anchoredOffset(raw.slice(0, offset))),
    );
  });

  it("cleans text the same way for a huge run of blanks and for line endings", () => {
    expect(normalizeText(`${" ".repeat(1_000_000)}word`)).toBe("word");
    expect(normalizeText("a \t\r\nb\n\n\n\nc  \nd \t")).toBe("a\nb\n\nc\nd");
  });

  it.each([
    [
      "DOCX",
      () =>
        docxTextWithAnchors(
          paragraph(drawing("rId1")).repeat(maxRefsPerDocument + 1) + paragraph(run("end")),
        ),
    ],
    [
      "EPUB",
      () => epubTextWithAnchors(epubOf(['<img src="a.png"/>'.repeat(maxRefsPerDocument + 1)])),
    ],
    [
      "FB2",
      () =>
        fb2TextWithAnchors(`<body>${'<image l:href="#a"/>'.repeat(maxRefsPerDocument + 1)}</body>`),
    ],
  ])("stops noting %s images at the per-document guard", (_format, anchored) => {
    expect(anchored().anchors).toHaveLength(maxRefsPerDocument);
  });

  it("reads unclosed markup without anchors and without rescanning it", () => {
    const unclosed = "<w:p><w:t>".repeat(30_000);

    expect(docxTextWithAnchors(unclosed)).toEqual({ text: "", anchors: [], drawings: [] });
    expect(epubTextWithAnchors(epubOf(["<img ".repeat(30_000)])).anchors).toEqual([]);
    expect(fb2TextWithAnchors(`<body>${"<image <".repeat(30_000)}</body>`).anchors).toEqual([]);
  });
});
