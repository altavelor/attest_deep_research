import { deflateRawSync } from "zlib";

import { EpubExtractor, extractDocumentImages, extractFb2ImageRefs } from "@adapters/extractors";
import { ZipArchive } from "@adapters/extractors/common";
import { epubTextWithAnchors } from "@adapters/extractors/documentAnchors";
import { MAX_LENIENT_CHAPTERS } from "@adapters/extractors/epubPackage";
import { collectArchiveImages } from "@adapters/extractors/images/archiveImages";
import { IMAGE_EXTRACTION_LIMITS } from "@core/media";
import { zip } from "../support/zipArchive";

vi.mock("@core/media", async (importOriginal) =>
  (await import("../support/smallImageLimits")).withSmallImageLimits(await importOriginal()),
);

function truncate(archive: ArrayBuffer, bytes: number): ArrayBuffer {
  return archive.slice(0, archive.byteLength - bytes);
}

function png(width: number, height: number, padding = 4): Buffer {
  const header = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([header, size, Buffer.alloc(padding, 0)]);
}

const pngBytes = png(64, 64);

function epub(entries: Record<string, Buffer | string>): ArrayBuffer {
  return zip({
    "META-INF/container.xml": '<container><rootfile full-path="OEBPS/content.opf"/></container>',
    ...entries,
  });
}

function locators(path: string, data: ArrayBuffer | string): string[] {
  return extractDocumentImages({ path, data }).map((ref) => ref.locator);
}

describe("archive entries are bounded by their declared uncompressed size", () => {
  /** Builds a one-entry ZIP whose central directory understates the real size. */
  function lyingArchive(realBytes: number, declaredSize: number): ArrayBuffer {
    const payload = Buffer.alloc(realBytes, 0);
    const compressed = deflateRawSync(payload);
    const name = Buffer.from("word/document.xml", "utf8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0, 42);

    const centralBuffer = Buffer.concat([central, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(centralBuffer.length, 12);
    eocd.writeUInt32LE(30 + name.length + compressed.length, 16);

    const zipped = Buffer.concat([local, name, compressed, centralBuffer, eocd]);
    return zipped.buffer.slice(
      zipped.byteOffset,
      zipped.byteOffset + zipped.byteLength,
    ) as ArrayBuffer;
  }

  it("rejects an entry that expands past the size its header declares", () => {
    expect(() => ZipArchive.read(lyingArchive(4 * 1024 * 1024, 64))).toThrow(/exceeds/);
  });

  it("still reads an entry whose declared size is honest", () => {
    const archive = ZipArchive.read(lyingArchive(1024, 1024));

    expect(archive.bytes("word/document.xml")?.length).toBe(1024);
  });
});

describe("docx image extraction rejects untrusted archive entries", () => {
  it("yields nothing for a truncated archive", () => {
    const archive = zip({ "word/media/image1.png": pngBytes });

    expect(locators("docs/report.docx", truncate(archive, 4))).toEqual([]);
    expect(locators("docs/report.docx", new ArrayBuffer(0))).toEqual([]);
  });

  it("skips entries whose names escape the archive root", () => {
    const archive = zip({
      "word/media/../../../etc/passwd.png": pngBytes,
      "word/media//hidden.png": pngBytes,
      "word/media/nested\\image.png": pngBytes,
      "word/media/safe.png": pngBytes,
    });

    expect(locators("docs/report.docx", archive)).toEqual(["zip:word/media/safe.png"]);
  });

  it("skips an entry larger than the per-image byte limit", () => {
    const oversized = Buffer.alloc(IMAGE_EXTRACTION_LIMITS.maxEncodedBytes + 1, 0);
    png(64, 64, 0).copy(oversized);
    const archive = zip({ "word/media/huge.png": oversized, "word/media/small.png": pngBytes }, 0);

    expect(locators("docs/report.docx", archive)).toEqual(["zip:word/media/small.png"]);
    expect(
      extractDocumentImages({ path: "docs/report.docx", data: archive, metadataOnly: true }).map(
        (ref) => ref.locator,
      ),
    ).toEqual(["zip:word/media/huge.png", "zip:word/media/small.png"]);
  });

  it("skips empty entries and entries whose extension is not an eligible image", () => {
    const archive = zip({
      "word/media/empty.png": Buffer.alloc(0),
      "word/media/notes.txt": "plain text",
      "word/media/vector.svg": "<svg/>",
      "word/media/image1.png": pngBytes,
    });

    expect(locators("docs/report.docx", archive)).toEqual(["zip:word/media/image1.png"]);
  });

  it("lists every media image of a document, with no ceiling per source", () => {
    const entries: Record<string, Buffer> = {};
    for (let index = 0; index < 12; index += 1) {
      entries[`word/media/image${String(index).padStart(2, "0")}.png`] = pngBytes;
    }

    expect(locators("docs/many.docx", zip(entries))).toHaveLength(12);
  });

  describe("on a package of images at the byte budget", () => {
    let heavy: ArrayBuffer;
    beforeAll(() => {
      const image = Buffer.alloc(IMAGE_EXTRACTION_LIMITS.maxEncodedBytes, 0);
      png(64, 64, 0).copy(image);
      const entries: Record<string, Buffer> = {};
      for (let index = 0; index < 4; index += 1) {
        entries[`word/media/image${index}.png`] = image;
      }
      entries["word/media/image4.png"] = pngBytes;
      heavy = zip(entries, 0);
    });
    const read = (metadataOnly: boolean) =>
      extractDocumentImages({ path: "docs/heavy.docx", data: heavy, metadataOnly }).map(
        (ref) => ref.locator,
      );

    it("stops reading bytes at the total decoded budget", () => {
      expect(read(false)).toEqual([0, 1, 2, 3].map((index) => `zip:word/media/image${index}.png`));
    });

    it("lists every image when no bytes are read", () => {
      expect(read(true)).toHaveLength(5);
    });
  });

  it("keeps the image but drops alt text when the drawing metadata is unusable", () => {
    const archive = zip({
      "word/document.xml":
        "<w:document><w:p><w:drawing><a:blip/></w:drawing>" +
        '<w:drawing><a:blip r:embed="rMissing"/></w:drawing>' +
        '<w:drawing><wp:docPr id="3" descr="  "/><a:blip r:embed="rId7"/></w:drawing>' +
        "</w:p></w:document>",
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rId7" Target="media/image1.png"/>' +
        '<Relationship Target="media/orphan.png"/></Relationships>',
      "word/media/image1.png": pngBytes,
    });

    const refs = extractDocumentImages({ path: "docs/report.docx", data: archive });

    expect(refs).toHaveLength(1);
    expect(refs[0]!.alt).toBeUndefined();
  });

  it("falls back to the drawing name when no description is authored", () => {
    const archive = zip({
      "word/document.xml":
        '<w:document><w:drawing><wp:docPr id="1" name="Picture &amp; chart"/>' +
        '<a:blip r:embed="rId1"/></w:drawing></w:document>',
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="media/image1.png"/></Relationships>',
      "word/media/image1.png": pngBytes,
    });

    expect(extractDocumentImages({ path: "docs/report.docx", data: archive })[0]!.alt).toBe(
      "Picture & chart",
    );
  });

  it("ignores relationship metadata when the document body is missing", () => {
    const archive = zip({
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="media/image1.png"/></Relationships>',
      "word/media/image1.png": pngBytes,
    });

    const refs = extractDocumentImages({ path: "docs/report.docx", data: archive });

    expect(refs.map((ref) => ref.locator)).toEqual(["zip:word/media/image1.png"]);
    expect(refs[0]!.alt).toBeUndefined();
  });

  it("does not extract images for a path it does not support", () => {
    expect(locators("docs/report.doc", zip({ "word/media/image1.png": pngBytes }))).toEqual([]);
  });
});

describe("epub image extraction rejects unusable packages", () => {
  it("yields nothing when the container or package cannot be read", () => {
    expect(locators("books/a.epub", zip({ "OEBPS/images/cover.png": pngBytes }))).toEqual([]);
    expect(
      locators("books/b.epub", zip({ "META-INF/container.xml": "<container></container>" })),
    ).toEqual([]);
    expect(locators("books/c.epub", epub({ "OEBPS/images/cover.png": pngBytes }))).toEqual([]);
  });

  it("skips a manifest image whose archive entry is unreadable", () => {
    const archive = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="images/missing.png" media-type="image/png"/>' +
        '<item href="images/nameless.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c1"/><itemref idref="unknown"/></spine></package>',
      "OEBPS/chapter1.xhtml": '<html><body><img src="images/missing.png"/></body></html>',
    });

    expect(locators("books/broken.epub", archive)).toEqual([]);
  });

  it("skips manifest entries whose media type is not an eligible image", () => {
    const archive = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="images/cover.svg" media-type="image/svg+xml"/>' +
        '<item id="i2" href="images/cover.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c1"/></spine></package>',
      "OEBPS/chapter1.xhtml":
        '<html><body><image xlink:href="images/cover.svg"/><img src="images/cover.png?v=2"/>' +
        '<img src="images/ghost.png"/></body></html>',
      "OEBPS/images/cover.svg": "<svg/>",
      "OEBPS/images/cover.png": pngBytes,
      "OEBPS/images/ghost.png": pngBytes,
    });

    expect(locators("books/story.epub", archive)).toEqual(["zip:OEBPS/images/cover.png"]);
  });

  it("resolves parent-relative and absolute references without escaping the archive", () => {
    const archive = zip({
      "META-INF/container.xml":
        '<container><rootfile full-path="OEBPS/text/content.opf"/></container>',
      "OEBPS/text/content.opf":
        '<package><manifest><item id="c1" href="../pages/chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="../images/cover.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c1"/></spine></package>',
      "OEBPS/pages/chapter1.xhtml":
        '<html><body><img href="/OEBPS/images/cover.png"/></body></html>',
      "OEBPS/images/cover.png": pngBytes,
    });

    expect(locators("books/nested.epub", archive)).toEqual(["zip:OEBPS/images/cover.png"]);
  });

  it("lists images of a package its text extractor rejects, skipping a chapter the archive lacks", async () => {
    const nested = zip({
      "META-INF/container.xml":
        '<container><rootfile full-path="OEBPS/text/content.opf"/></container>',
      "OEBPS/text/content.opf":
        '<package><manifest><item id="c1" href="../pages/chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="c2" href="../pages/gone.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="../images/cover.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>',
      "OEBPS/pages/chapter1.xhtml": '<p>Text</p><img src="../images/cover.png"/>',
      "OEBPS/images/cover.png": pngBytes,
    });

    expect(locators("books/nested.epub", nested)).toEqual(["zip:OEBPS/images/cover.png"]);
    await expect(
      new EpubExtractor().extract({ path: "books/nested.epub", data: nested, modifiedTime: 1 }),
    ).rejects.toMatchObject({ code: "EXTRACTION_FAILED" });
  });

  it("scans the first spine chapters only and reads a repeated chapter once", () => {
    const count = MAX_LENIENT_CHAPTERS + 50;
    const ids = Array.from({ length: count }, (_, index) => index);
    const entries: Record<string, Buffer | string> = {
      "OEBPS/content.opf":
        `<package><manifest>${ids.map((id) => `<item id="c${id}" href="c${id}.xhtml" media-type="application/xhtml+xml"/><item id="i${id}" href="i${id}.png" media-type="image/png"/>`).join("")}</manifest>` +
        `<spine>${ids.map((id) => `<itemref idref="c${id}"/>`).join("")}</spine></package>`,
    };
    for (const id of ids) {
      entries[`OEBPS/c${id}.xhtml`] = `<img src="i${id}.png"/>`;
      entries[`OEBPS/i${id}.png`] = pngBytes;
    }
    const repeated = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest>' +
        `<spine>${'<itemref idref="c"/>'.repeat(2000)}</spine></package>`,
      "OEBPS/c.xhtml": "<p>Once</p>",
    });

    const refs = locators("books/long.epub", epub(entries));
    const text = epubTextWithAnchors(ZipArchive.read(repeated), true).text;

    expect(refs).toHaveLength(MAX_LENIENT_CHAPTERS);
    expect(refs.at(-1)).toBe(`zip:OEBPS/i${MAX_LENIENT_CHAPTERS - 1}.png`);
    expect(text.match(/Once/g)).toHaveLength(1);

    const repeatedThenNew = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="ia" href="ia.png" media-type="image/png"/><item id="ib" href="ib.png" media-type="image/png"/></manifest>' +
        '<spine><itemref idref="a"/><itemref idref="a"/><itemref idref="b"/></spine></package>',
      "OEBPS/a.xhtml": '<p>Alpha</p><img src="ia.png"/>',
      "OEBPS/b.xhtml": '<p>Beta</p><img src="ib.png"/>',
      "OEBPS/ia.png": pngBytes,
      "OEBPS/ib.png": pngBytes,
    });

    expect(locators("books/repeat.epub", repeatedThenNew)).toEqual(["zip:OEBPS/ia.png"]);
  });

  it("reads a leading-slash chapter where the text extractor does, else from the archive root", () => {
    const book = (entries: Record<string, string>) =>
      epub({
        "OEBPS/content.opf":
          '<package><manifest><item id="c" href="/ch.xhtml" media-type="application/xhtml+xml"/></manifest>' +
          '<spine><itemref idref="c"/></spine></package>',
        ...entries,
      });
    const read = (data: ArrayBuffer) => epubTextWithAnchors(ZipArchive.read(data), true).text;

    expect(read(book({ "OEBPS/ch.xhtml": "<p>Inside</p>", "ch.xhtml": "<p>Root</p>" }))).toContain(
      "Inside",
    );
    expect(read(book({ "ch.xhtml": "<p>Root</p>" }))).toContain("Root");
  });

  it("counts only tags of manifest images toward the guard and survives an invalid entity in alt", () => {
    const archive = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="c.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="real.png" media-type="image/png"/></manifest>' +
        '<spine><itemref idref="c1"/></spine></package>',
      "OEBPS/c.xhtml":
        '<img src="junk.png"/>'.repeat(IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument + 1) +
        '<img src="real.png" alt="Bad &#x110000; chart"/>',
      "OEBPS/real.png": pngBytes,
    });

    const refs = extractDocumentImages({ path: "books/junk.epub", data: archive });

    expect(refs.map((ref) => ref.locator)).toEqual(["zip:OEBPS/real.png"]);
    expect(refs[0]!.description).toContain("Bad");
  });

  it("scans an EPUB chapter made of nothing but image tags", () => {
    const book = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="c.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="a.png" media-type="image/png"/></manifest>' +
        '<spine><itemref idref="c1"/></spine></package>',
      "OEBPS/c.xhtml": '<img src="a.png"/>'.repeat(2_000),
      "OEBPS/a.png": pngBytes,
    });

    expect(locators("books/blank.epub", book)).toEqual(["zip:OEBPS/a.png"]);
  });

  it("scans an FB2 body made of nothing but image tags", () => {
    const binary = `<binary id="a" content-type="image/png">${pngBytes.toString("base64")}</binary>`;
    const fb2 = `<body>${'<image l:href="#a"/>'.repeat(2_000)}</body>${binary}`;

    expect(extractFb2ImageRefs(fb2, true).map((ref) => ref.locator)).toEqual(["binary:a"]);
  });

  it("yields nothing for a truncated epub archive", () => {
    const archive = epub({
      "OEBPS/content.opf":
        '<package><manifest><item id="i1" href="images/cover.png" media-type="image/png"/>' +
        "</manifest><spine/></package>",
      "OEBPS/images/cover.png": pngBytes,
    });

    expect(locators("books/truncated.epub", truncate(archive, 8))).toEqual([]);
  });
});

describe("the per-document guard on image references", () => {
  const limit = IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument;

  it.each([limit, limit + 1])("lists no more than the limit of %i archive entries", (count) => {
    const archive = { bytes: () => pngBytes } as unknown as ZipArchive;
    const placements = Array.from({ length: count }, (_, index) => ({
      entry: `word/media/i${index}.png`,
    }));

    expect(collectArchiveImages(archive, placements, true)).toHaveLength(limit);
  });

  it("keeps up to the limit of FB2 binaries and no more", () => {
    const binaries = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `<binary id="b${index}" content-type="image/png">AAAA</binary>`,
      ).join("");

    expect(extractFb2ImageRefs(binaries(limit), true)).toHaveLength(limit);
    expect(extractFb2ImageRefs(binaries(limit + 1), true)).toHaveLength(limit);
  });
});
