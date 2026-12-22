import { deflateSync } from "zlib";
import { beforeAll, describe, expect, it } from "vitest";

import {
  documentImageCandidates,
  extractDocumentImages,
  supportsDocumentImages,
} from "@adapters/extractors";
import { extractPageImages } from "@adapters/web";
import { IMAGE_EXTRACTION_LIMITS, MAX_PAGE_IMAGE_TAGS } from "@core/media";
import { zip } from "../support/zipArchive";

vi.mock("@core/media", async (importOriginal) =>
  (await import("../support/smallImageLimits")).withSmallImageLimits(await importOriginal()),
);

function png(width: number, height: number): Buffer {
  const header = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([header, size, Buffer.alloc(4, 0)]);
}

function jpeg(width: number, height: number): Buffer {
  const frame = Buffer.alloc(11);
  frame.writeUInt16BE(0xffc0, 0);
  frame.writeUInt16BE(9, 2);
  frame.writeUInt8(8, 4);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from("ffd8", "hex"), frame, Buffer.alloc(32, 0x11)]);
}

function avif(width: number, height: number): Buffer {
  const ispe = Buffer.alloc(20);
  ispe.writeUInt32BE(20, 0);
  ispe.write("ispe", 4, "latin1");
  ispe.writeUInt32BE(width, 12);
  ispe.writeUInt32BE(height, 16);

  const ipco = Buffer.concat([Buffer.alloc(8), ispe]);
  ipco.writeUInt32BE(ipco.length, 0);
  ipco.write("ipco", 4, "latin1");

  const iprp = Buffer.concat([Buffer.alloc(8), ipco]);
  iprp.writeUInt32BE(iprp.length, 0);
  iprp.write("iprp", 4, "latin1");

  const meta = Buffer.concat([Buffer.alloc(12), iprp]);
  meta.writeUInt32BE(meta.length, 0);
  meta.write("meta", 4, "latin1");

  const ftyp = Buffer.alloc(16);
  ftyp.writeUInt32BE(16, 0);
  ftyp.write("ftyp", 4, "latin1");
  ftyp.write("avif", 8, "latin1");
  ftyp.write("avif", 12, "latin1");
  return Buffer.concat([ftyp, meta]);
}

const pngBytes = png(64, 64);
const jpegBytes = jpeg(64, 64);

describe("markdown and text image extraction", () => {
  it("extracts wiki embeds and vault-relative markdown links", () => {
    const refs = extractDocumentImages({
      path: "notes/topic.md",
      data: [
        "![[assets/diagram.png|Diagram of the flow]]",
        "![A photo](assets/photo.jpg)",
        "![Remote](https://example.com/remote.png)",
        "![Escape](../../secrets/leak.png)",
        "![Vector](assets/logo.svg)",
      ].join("\n\n"),
    });
    expect(refs.map((ref) => ref.linkedPath)).toEqual([
      "assets/diagram.png",
      "notes/assets/photo.jpg",
    ]);
    expect(refs[0]!.alt).toBe("Diagram of the flow");
  });

  it("resolves markdown links relative to the containing document", () => {
    const refs = extractDocumentImages({
      path: "docs/note.md",
      data: "![](images/photo.png)",
    });
    expect(refs.map((ref) => ref.linkedPath)).toEqual(["docs/images/photo.png"]);
    expect(refs[0]!.locator).toBe("link:docs/images/photo.png");
  });

  it("prefers the host link resolver over relative resolution", () => {
    const refs = extractDocumentImages({
      path: "docs/note.md",
      data: "![[photo.png]]",
      resolveLinkedPath: (target, fromPath) =>
        target === "photo.png" && fromPath === "docs/note.md" ? "attachments/photo.png" : undefined,
    });
    expect(refs.map((ref) => ref.linkedPath)).toEqual(["attachments/photo.png"]);
  });

  it("gives every embed its file offset and a description from its alt, alias or neighbours", () => {
    const source = [
      "# Flow",
      "",
      "Intro before the diagram.",
      "",
      "![[assets/diagram.png|Diagram of the flow]]",
      "",
      "Text after the diagram.",
      "",
      "![](assets/photo.png)",
      "",
      "Caption below the photo.",
      "",
      "## Next",
      "",
      "![[assets/plain.png]]",
    ].join("\n");
    const refs = extractDocumentImages({ path: "notes/topic.md", data: source });

    expect(
      refs.map(({ position, description, descriptionSource }) => ({
        at: position?.at,
        description,
        descriptionSource,
      })),
    ).toEqual([
      {
        at: source.indexOf("![[assets/diagram.png"),
        description: "Diagram of the flow",
        descriptionSource: "alt",
      },
      {
        at: source.indexOf("![](assets/photo.png)"),
        description: "Text after the diagram. Caption below the photo.",
        descriptionSource: "context",
      },
      {
        at: source.indexOf("![[assets/plain.png]]"),
        description: undefined,
        descriptionSource: undefined,
      },
    ]);
  });

  describe("on a note with more embeds than the guard", () => {
    const { maxRefsPerDocument } = IMAGE_EXTRACTION_LIMITS;
    let data: string;
    beforeAll(() => {
      data = Array.from({ length: maxRefsPerDocument + 20 }, (_, index) =>
        index % 2 === 0 ? `![[img/${index}.png|Sales chart]]` : `![Sales chart](img/${index}.png)`,
      ).join("\n\n");
    });

    it("keeps every embed up to the hostile-file guard, in file order", () => {
      const refs = extractDocumentImages({ path: "notes/long.md", data });

      expect(refs).toHaveLength(maxRefsPerDocument);
      expect(refs.every((ref, i) => i === 0 || ref.position!.at > refs[i - 1]!.position!.at)).toBe(
        true,
      );
      expect(refs.at(-1)!.linkedPath).toBe(`notes/img/${maxRefsPerDocument - 1}.png`);
      expect(refs[0]!.linkedPath).toBe("img/0.png");
      expect(refs[1]!.linkedPath).toBe("notes/img/1.png");
    });
  });

  it("reads neighbour text only within the scan budget of a document", () => {
    const data = Array.from(
      { length: IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument },
      (_, index) => `Paragraph ${index}.\n\n![](img/${index}.png)\n\nAfter ${index}.\n\n`,
    ).join("");

    const refs = extractDocumentImages({ path: "notes/long.md", data });

    expect(refs[0]!.descriptionSource).toBe("context");
    expect(refs.at(-1)).not.toHaveProperty("description");
  });

  it("takes exactly 160 characters of neighbour text from each side", () => {
    const text = "a".repeat(200);
    const [before] = extractDocumentImages({ path: "n.md", data: `${text}\n\n![](x.png)` });
    const [after] = extractDocumentImages({ path: "n.md", data: `![](x.png)\n\n${text}` });

    expect([before!.description!.length, after!.description!.length]).toEqual([160, 160]);
  });

  it("keeps long alt, title, alias and path text and ignores embeds beyond the bounds", () => {
    const long = "a".repeat(350);
    const kept = extractDocumentImages({
      path: "notes/long.md",
      data: [
        `![${long}](a.png)`,
        `![ok](b.png "${long}")`,
        `![[c.png|${long}]]`,
        `![ok](${"d/".repeat(300)}d.png)`,
      ].join("\n\n"),
    });
    const over = "a".repeat(1_500);
    const hostile = [
      `![[${over}.png]]`,
      `![x](${over}.png)`,
      `![${over}](a.png)`,
      `![[${"![[".repeat(3_000)}`,
      `![x](${"![x](".repeat(3_000)}`,
    ].join("\n");

    expect(kept.map((ref) => ref.linkedPath)).toEqual([
      "notes/a.png",
      "notes/b.png",
      "c.png",
      `notes/${"d/".repeat(300)}d.png`,
    ]);
    expect(extractDocumentImages({ path: "notes/hostile.md", data: hostile })).toEqual([]);
  });

  it("spends the scan budget on an embed only when its alt text cannot describe it", () => {
    const { maxContextScanChars } = IMAGE_EXTRACTION_LIMITS;
    const described = Array.from(
      { length: Math.ceil(maxContextScanChars / 1_000) },
      (_, index) => `Intro ${index}.\n\n![Chart of totals ${index}](d/${index}.png)\n\n`,
    ).join("");
    const refs = extractDocumentImages({
      path: "notes/n.md",
      data: `${described}Lead text.\n\n![](bare.png)`,
    });

    expect(refs.at(-1)).toMatchObject({
      linkedPath: "notes/bare.png",
      descriptionSource: "context",
    });
  });

  it("returns no images for plain text", () => {
    expect(supportsDocumentImages("notes/plain.txt")).toBe(true);
    expect(extractDocumentImages({ path: "notes/plain.txt", data: "![x](a.png)" })).toEqual([]);
  });
});

describe("docx image extraction", () => {
  it("lists pictures in document order, with the drawing alt and the place in the text", () => {
    const data = zip({
      "word/document.xml":
        "<w:document>" +
        '<w:p><w:drawing><wp:docPr id="9" descr="Logo"/><a:blip r:embed="rId9"/></w:drawing></w:p>' +
        "<w:p><w:r><w:t>Sales rose in March.</w:t></w:r></w:p>" +
        '<w:p><w:drawing><wp:docPr id="1" name="Picture 1" descr="Sales chart"/><a:blip r:embed="rId7"/></w:drawing></w:p>' +
        '<w:p><w:r><w:t>Costs fell in April.</w:t></w:r><w:drawing><wp:docPr id="2" name="Picture 2"/><a:blip r:embed="rId3"/></w:drawing></w:p>' +
        '<w:p><w:drawing><wp:docPr id="3" descr="Sales again"/><a:blip r:embed="rId7"/></w:drawing></w:p>' +
        "</w:document>",
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rId7" Target="media/image2.png"/>' +
        '<Relationship Id="rId3" Target="media/image1.png"/>' +
        '<Relationship Id="rId9" Target="media/logo.png"/></Relationships>',
      "word/media/logo.png": pngBytes,
      "word/media/image0.png": pngBytes,
      "word/media/image1.png": pngBytes,
      "word/media/image2.png": pngBytes,
    });
    const refs = extractDocumentImages({ path: "docs/report.docx", data });
    expect(
      refs.map(({ locator, alt, description, descriptionSource, position }) => ({
        locator,
        alt,
        description,
        descriptionSource,
        at: position?.at,
      })),
    ).toEqual([
      {
        locator: "zip:word/media/logo.png",
        alt: "Logo",
        description: "Logo",
        descriptionSource: "alt",
        at: 0,
      },
      {
        locator: "zip:word/media/image2.png",
        alt: "Sales chart",
        description: "Sales chart",
        descriptionSource: "alt",
        at: "Sales rose in March.".length - 1,
      },
      {
        locator: "zip:word/media/image1.png",
        alt: "Picture 2",
        description: "Costs fell in April.",
        descriptionSource: "context",
        at: "Sales rose in March.\n\nCosts fell in April.".length - 1,
      },
      {
        locator: "zip:word/media/image0.png",
        alt: undefined,
        description: undefined,
        descriptionSource: undefined,
        at: undefined,
      },
    ]);
    expect(refs[0]!.data).toBeInstanceOf(Uint8Array);
  });

  it("omits bytes in metadata-only mode", () => {
    const data = zip({ "word/media/image1.png": pngBytes });
    const refs = extractDocumentImages({ path: "docs/r.docx", data, metadataOnly: true });
    expect(refs[0]!.data).toBeUndefined();
  });

  it("rejects png and avif members whose declared dimensions exceed the limit", () => {
    for (const data of [
      zip({ "word/media/bomb.png": png(60_000, 60_000) }),
      zip({ "word/media/image1.avif": avif(60_000, 60_000) }),
    ]) {
      expect(extractDocumentImages({ path: "docs/bomb.docx", data })).toEqual([]);
    }
  });

  it("accepts an avif member whose ispe box declares a displayable size", () => {
    const data = zip({ "word/media/image1.avif": avif(64, 64) });
    const refs = extractDocumentImages({ path: "docs/modern.docx", data });
    expect(refs.map((ref) => ref.locator)).toEqual(["zip:word/media/image1.avif"]);
  });

  it("rejects members whose header declares no readable size", () => {
    const data = zip({ "word/media/image1.png": Buffer.alloc(64, 0x00) });
    expect(extractDocumentImages({ path: "docs/opaque.docx", data })).toEqual([]);
  });
});

describe("epub image extraction", () => {
  it("lists manifest images the spine shows, in reading order, with alt or neighbouring text", () => {
    const data = zip({
      "META-INF/container.xml": '<container><rootfile full-path="OEBPS/content.opf"/></container>',
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="images/cover.png" media-type="image/png"/>' +
        '<item id="i2" href="images/unused.png" media-type="image/png"/>' +
        '<item id="i3" href="images/second.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c1"/></spine></package>',
      "OEBPS/chapter1.xhtml":
        "<html><body><p>The harbour at dawn.</p>" +
        '<img src="images/cover.png" alt="Harbour chart"/>' +
        "<p>Boats leave early.</p>" +
        '<img src="images/second.png"/><p>End.</p><img src="images/cover.png" alt="Again"/></body></html>',
      "OEBPS/images/cover.png": pngBytes,
      "OEBPS/images/unused.png": pngBytes,
      "OEBPS/images/second.png": pngBytes,
    });
    const refs = extractDocumentImages({ path: "books/story.epub", data });
    expect(
      refs.map(({ locator, description, descriptionSource, position }) => ({
        locator,
        description,
        descriptionSource,
        at: position?.at,
      })),
    ).toEqual([
      {
        locator: "zip:OEBPS/images/cover.png",
        description: "Harbour chart",
        descriptionSource: "alt",
        at: "The harbour at dawn.".length - 1,
      },
      {
        locator: "zip:OEBPS/images/second.png",
        description: "The harbour at dawn. Boats leave early. End.",
        descriptionSource: "context",
        at: "The harbour at dawn.   Boats leave early.".length - 1,
      },
    ]);
  });

  it("yields nothing when the spine references no image", () => {
    const data = zip({
      "META-INF/container.xml": '<container><rootfile full-path="OEBPS/content.opf"/></container>',
      "OEBPS/content.opf":
        '<package><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="i1" href="images/cover.png" media-type="image/png"/>' +
        '</manifest><spine><itemref idref="c1"/></spine></package>',
      "OEBPS/chapter1.xhtml": "<html><body><p>No pictures here.</p></body></html>",
      "OEBPS/images/cover.png": pngBytes,
    });
    expect(extractDocumentImages({ path: "books/plain.epub", data })).toEqual([]);
  });
});

describe("fb2 image extraction", () => {
  it("decodes binaries, placing those the body shows before the others", () => {
    const binary = (id: string, type: string, base64: string) =>
      `<binary id="${id}" content-type="${type}">${base64}</binary>`;
    const body =
      '<body><section><p>The old lighthouse stood alone.</p><image l:href="#cover.jpg"/>' +
      '<p>Waves rose.</p><image l:href="#cover.jpg"/></section></body>';
    const source =
      "<FictionBook>" +
      body +
      binary("spare.jpg", "image/jpeg", jpegBytes.toString("base64")) +
      binary("cover.jpg", "image/jpeg", jpegBytes.toString("base64")) +
      binary("bad.svg", "image/svg+xml", "AAAA") +
      "</FictionBook>";
    const refs = extractDocumentImages({ path: "books/tale.fb2", data: source });
    expect(
      refs.map(({ locator, description, descriptionSource, position }) => ({
        locator,
        description,
        descriptionSource,
        at: position?.at,
      })),
    ).toEqual([
      {
        locator: "binary:cover.jpg",
        description: "The old lighthouse stood alone. Waves rose.",
        descriptionSource: "context",
        at: "The old lighthouse stood alone.".length - 1,
      },
      {
        locator: "binary:spare.jpg",
        description: undefined,
        descriptionSource: undefined,
        at: undefined,
      },
    ]);
    expect(refs[0]).toMatchObject({ format: "jpeg" });
    expect(refs[0]!.data!.length).toBe(jpegBytes.length);
  });
});

describe("pdf image extraction", () => {
  it("extracts DCTDecode rasters with a page-and-ordinal locator", () => {
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n1 0 obj\n<< /Type /Page /Resources << /XObject << /Im0 2 0 R >> >> >>\nendobj\n",
        "latin1",
      ),
      Buffer.from(
        "2 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 800 /Height 600 /Length 68 >>\nstream\n",
        "latin1",
      ),
      jpegBytes,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    const refs = extractDocumentImages({
      path: "docs/paper.pdf",
      data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
    });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ locator: "page:1:0", format: "jpeg", width: 800, height: 600 });
  });

  it("reads only the image dictionary in metadata-only mode", () => {
    const pdf = Buffer.from(
      "%PDF-1.4\n1 0 obj\n<< /Type /Page /Resources << /XObject << /Im0 2 0 R >> >> >>\nendobj\n" +
        "2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\n" +
        "stream\nnot a flate stream\nendstream\nendobj\n",
      "latin1",
    );
    const data = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;

    expect(extractDocumentImages({ path: "docs/scan.pdf", data })).toEqual([]);
    expect(extractDocumentImages({ path: "docs/scan.pdf", data, metadataOnly: true })).toEqual([
      { locator: "page:1:0", format: "png", width: 64, height: 64 },
    ]);
  });

  describe("on a PDF with more images than the guard", () => {
    const { maxRefsPerDocument } = IMAGE_EXTRACTION_LIMITS;
    let data: ArrayBuffer;
    beforeAll(() => {
      const objects = Array.from(
        { length: maxRefsPerDocument + 5 },
        (_, index) =>
          `${index + 2} 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 64 /Height 64 >>\nstream\nx\nendstream\nendobj\n`,
      ).join("");
      const pdf = Buffer.from(`%PDF-1.4\n${objects}`, "latin1");
      data = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;
    });

    it("stops at the hostile-file guard and numbers the images of a page", () => {
      const refs = extractDocumentImages({ path: "docs/many.pdf", data, metadataOnly: true });

      expect(refs).toHaveLength(maxRefsPerDocument);
      expect(refs.at(-1)!.locator).toBe(`page:0:${maxRefsPerDocument - 1}`);
    });
  });

  it("survives a long digit run", () => {
    const digits = Buffer.from("1".repeat(300_000), "latin1");
    const data = digits.buffer.slice(
      digits.byteOffset,
      digits.byteOffset + digits.byteLength,
    ) as ArrayBuffer;

    expect(extractDocumentImages({ path: "docs/digits.pdf", data })).toEqual([]);
  });

  it("maps images to pages and skips unsupported filters among dictionaries that are never closed", () => {
    const image = (number: number, filter: string) =>
      `${number} 0 obj\n<< /Subtype /Image ${filter} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nendobj\n`;
    const page = (number: number, xobjects: string) =>
      `${number} 0 obj\n<< /Type /Page /XObject ${xobjects}\nendobj\n`;
    const hostile = Array.from(
      { length: 80 },
      (_, index) =>
        page(100 + index, "<<".concat(" /XObject<<".repeat(300))) +
        image(600 + index, "/Filter /FlateDecode /".concat("/Filter[".repeat(200), "/JPXDecode")),
    ).join("");
    const pdf = Buffer.from(
      "%PDF-1.4\n" +
        page(1, "<< /Im0 2 0 R /Im1 3 0 R >> >>") +
        page(10, `<< /Im2 ${"1".repeat(3_000)} 4 0 R >> >>`) +
        image(2, "/Filter [ /FlateDecode ]") +
        image(3, "/Filter [ /FlateDecode /DCTDecode ]") +
        image(4, "/Filter[/DCTDecode]") +
        image(5, "/Filter [ /FlateDecode ] /Filter [ /LZWDecode") +
        hostile,
      "latin1",
    );
    const data = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;

    const refs = extractDocumentImages({ path: "docs/hostile.pdf", data, metadataOnly: true });

    expect(refs.map(({ locator, format }) => [locator, format])).toEqual([
      ["page:1:0", "png"],
      ["page:2:0", "jpeg"],
    ]);
  });

  it("re-encodes flate rasters as png so non-jpeg pdfs still yield images", () => {
    const samples = Buffer.alloc(64 * 64 * 3, 0x40);
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n1 0 obj\n<< /Type /Page /Resources << /XObject << /Im0 2 0 R >> >> >>\nendobj\n",
        "latin1",
      ),
      Buffer.from(
        "2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(samples),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    const refs = extractDocumentImages({
      path: "docs/lossless.pdf",
      data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
    });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ locator: "page:1:0", format: "png", width: 64, height: 64 });
    const png = Buffer.from(refs[0]!.data!);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.subarray(12, 16).toString("latin1")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(64);
    expect(png.readUInt32BE(20)).toBe(64);
  });

  it("undoes png predictors before re-encoding", () => {
    const rows: Buffer[] = [];
    for (let row = 0; row < 64; row += 1) {
      rows.push(Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3, 0x7f)]));
    }
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 64 >> /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(Buffer.concat(rows)),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    const refs = extractDocumentImages({
      path: "docs/predicted.pdf",
      data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
    });
    expect(refs.map((ref) => ref.format)).toEqual(["png"]);
  });

  it("rejects a flate raster that expands far beyond its declared size", () => {
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(Buffer.alloc(64 * 64 * 3 * 40, 0x11)),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    expect(
      extractDocumentImages({
        path: "docs/bomb.pdf",
        data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
      }),
    ).toEqual([]);
  });

  it("rejects predictor parameters that disagree with the image dictionary", () => {
    const rows = Buffer.concat(
      Array.from({ length: 64 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3, 1)])),
    );
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 999 >> /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(rows),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    expect(
      extractDocumentImages({
        path: "docs/mismatch.pdf",
        data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
      }),
    ).toEqual([]);
  });

  it("rejects a raster whose row filter selector is out of range", () => {
    const rows = Buffer.concat(
      Array.from({ length: 64 }, (_, index) =>
        Buffer.concat([Buffer.from([index === 3 ? 9 : 0]), Buffer.alloc(64 * 3, 1)]),
      ),
    );
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 64 >> /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(rows),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    expect(
      extractDocumentImages({
        path: "docs/corrupt.pdf",
        data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
      }),
    ).toEqual([]);
  });

  it("skips rasters whose colour space it cannot reproduce", () => {
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /FlateDecode /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Width 64 /Height 64 >>\nstream\n",
        "latin1",
      ),
      deflateSync(Buffer.alloc(64 * 64 * 4, 0x20)),
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
    expect(
      extractDocumentImages({
        path: "docs/cmyk.pdf",
        data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
      }),
    ).toEqual([]);
  });

  it("skips tiny rasters", () => {
    const pdf = Buffer.from(
      "%PDF-1.4\n2 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 1 /Height 1 >>\nstream\nxx\nendstream\nendobj\n",
      "latin1",
    );
    expect(
      extractDocumentImages({
        path: "docs/tiny.pdf",
        data: pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
      }),
    ).toEqual([]);
  });
});

describe("candidate mapping", () => {
  it("carries the document fingerprint on embedded images only", () => {
    const candidates = documentImageCandidates(
      "docs/report.pdf",
      [
        { locator: "page:1:0", format: "jpeg" },
        { locator: "link:assets/photo.jpg", format: "jpeg", linkedPath: "assets/photo.jpg" },
      ],
      "hash-1",
    );
    expect(candidates[0]!.vaultSource).toMatchObject({
      documentPath: "docs/report.pdf",
      locator: "page:1:0",
      contentHash: "hash-1",
    });
    expect(candidates[1]!.vaultSource!.contentHash).toBeUndefined();
  });

  it("attributes embedded images to the document and linked ones to the file", () => {
    const candidates = documentImageCandidates("docs/report.docx", [
      {
        locator: "zip:word/media/image1.png",
        format: "png",
        alt: "Sales chart",
        description: "Sales chart for the year",
        descriptionSource: "context",
        position: { kind: "offset", at: 12 },
      },
      { locator: "link:assets/photo.jpg", format: "jpeg", linkedPath: "assets/photo.jpg" },
    ]);
    expect(candidates[0]).toMatchObject({
      origin: "document",
      vaultSource: { documentPath: "docs/report.docx", locator: "zip:word/media/image1.png" },
      sourceLabel: "report.docx",
      alt: "Sales chart",
      description: "Sales chart for the year",
      descriptionSource: "context",
      position: { kind: "offset", at: 12 },
    });
    expect(candidates[1]!.vaultSource).toEqual({
      documentPath: "assets/photo.jpg",
      locator: "file",
    });
  });
});

describe("fetched page image extraction", () => {
  const html = `
    <html><head><title>Solar power basics</title>
    <link rel="canonical" href="https://example.com/solar"/>
    <meta property="og:image" content="/img/hero.jpg"/>
    <meta name="twitter:image" content="https://example.com/img/social.png"/>
    </head><body>
    <img src="img/panel.webp" alt="A solar panel" width="900" height="600"/>
    <img src="img/pixel.gif" width="1" height="1"/>
    <img src="data:image/png;base64,AAA"/>
    <img src="http://example.com/insecure.png"/>
    <img src="/img/hero.jpg"/>
    </body></html>`;

  it("prefers social previews and keeps page attribution", () => {
    const candidates = extractPageImages({ html, baseUrl: "https://example.com/articles/solar" });
    expect(candidates.map((candidate) => candidate.fullUrl)).toEqual([
      "https://example.com/img/hero.jpg",
      "https://example.com/img/social.png",
      "https://example.com/articles/img/panel.webp",
    ]);
    expect(candidates[0]).toMatchObject({
      origin: "page",
      sourceUrl: "https://example.com/solar",
      sourceLabel: "Solar power basics",
    });
    expect(candidates.every((candidate) => candidate.licensed !== true)).toBe(true);
  });

  it("keeps every image of a page, reading lazy-loaded and picture sources", () => {
    const many = Array.from({ length: 12 }, (_, index) => `<img src="/i/${index}.png"/>`).join("");
    const lazy = '<img data-src="/i/lazy.png" src="data:image/gif;base64,R0lGODlh" alt="Lazy">';
    const picture =
      '<picture><source srcset="/i/wide.webp 2x, /i/small.webp 1x"><img alt="Pictured"></picture>';
    const both = '<img data-src="/i/real.png" src="/i/placeholder.png">';
    const set = '<img src="data:image/gif;base64,AAAA" srcset="/i/set.png 1x">';
    const urls = extractPageImages({
      html: many + lazy + picture + both + set,
      baseUrl: "https://example.com/",
    }).map((candidate) => candidate.fullUrl);
    expect(urls).toHaveLength(16);
    expect(urls.slice(12)).toEqual([
      "https://example.com/i/lazy.png",
      "https://example.com/i/wide.webp",
      "https://example.com/i/real.png",
      "https://example.com/i/set.png",
    ]);
  });

  it("describes a positioned image from its figure, structured data or surrounding text", () => {
    const html = `<meta property="og:image" content="/i/hero.jpg">
      <script type="application/ld+json">{"@graph":[{"@type":["ImageObject"],"contentUrl":"/i/data.jpg","caption":"Described by data"}]}</script>
      <figure><img src="/i/figure.jpg#part" alt="DSC_0412"><figcaption>The <b>old</b> harbour</figcaption></figure>
      <img src="/i/data.jpg"><img src="/i/hero.jpg"><img src="/i/bare.jpg" alt="IMG_1234"><img src="/i/late.jpg">`;
    const text = "## Harbour\n\nIntro paragraph.\n\nOutro paragraph.";
    const at = text.indexOf("Outro");
    const tag = (name: string) => ({
      src: `/i/${name}.jpg`,
      alt: name === "bare" ? "IMG_1234" : undefined,
    });
    const candidates = extractPageImages({
      html,
      baseUrl: "https://example.com/",
      text,
      positioned: [
        { tag: tag("figure"), offset: 3 },
        { tag: tag("data"), offset: 4 },
        { tag: tag("hero"), offset: 5 },
        { tag: tag("bare"), offset: at },
        { tag: tag("end"), offset: text.length },
        { tag: { src: "/i/ctrl.jpg", alt: "Old\u202Eharbour\u0000view\uE000here" }, offset: 6 },
        { tag: tag("late"), offset: text.length + 1 },
      ],
    });
    const byName = Object.fromEntries(
      candidates.map((candidate) => [candidate.fullUrl!.split("/").pop(), candidate]),
    );
    expect(byName["figure.jpg"]).toMatchObject({
      description: "The old harbour",
      descriptionSource: "caption",
      position: { kind: "offset", at: 3 },
    });
    expect(byName["data.jpg"]).toMatchObject({
      description: "Described by data",
      descriptionSource: "attribute",
    });
    expect(byName["bare.jpg"]).toMatchObject({
      description: "Intro paragraph. Outro paragraph.",
      descriptionSource: "context",
      position: { kind: "offset", at },
    });
    expect(candidates.map((candidate) => candidate.fullUrl?.split("/").pop())).toEqual([
      "hero.jpg",
      "figure.jpg",
      "data.jpg",
      "bare.jpg",
      "end.jpg",
      "ctrl.jpg",
      "late.jpg",
    ]);
    expect(byName["end.jpg"]?.position).toEqual({ kind: "offset", at: text.length });
    expect(byName["ctrl.jpg"]).toMatchObject({
      description: "Old harbour view here",
      descriptionSource: "alt",
    });
    expect(byName["hero.jpg"]?.position).toEqual({ kind: "offset", at: 5 });
    expect(byName["late.jpg"]).not.toHaveProperty("position");
  });

  it("takes at most 160 characters of context from each side and stops at a heading", () => {
    const text = `${"B".repeat(200)}\n\n${"A".repeat(200)}`;
    const placed = (name: string, offset: number) => ({
      tag: { src: `/i/${name}.jpg`, alt: "IMG_1" },
      offset,
    });
    const describe = (body: string, ...positioned: ReturnType<typeof placed>[]) =>
      extractPageImages({
        html: "",
        baseUrl: "https://example.com/",
        text: body,
        positioned,
      }).map((candidate) => candidate.description);
    expect(describe(text, placed("a", 0), placed("b", 202), placed("c", text.length))).toEqual([
      "B".repeat(160),
      `${"B".repeat(160)} ${"A".repeat(138)}…`,
      "A".repeat(160),
    ]);
    const sectioned = "Old para.\n\n## Section\n\nOutro para.";
    expect(describe(sectioned, placed("d", sectioned.indexOf("Outro")))).toEqual(["Outro para."]);
  });

  it.each([
    ["meta images", (i: number) => `<meta property="og:image" content="/m/${i}.png">`],
    ["image tags", (i: number) => `<img src="/i/${i}.png">`],
  ])("bounds what a hostile page contributes in %s", (_kind, tag) => {
    const html = Array.from({ length: MAX_PAGE_IMAGE_TAGS + 1 }, (_, index) => tag(index)).join("");

    expect(extractPageImages({ html, baseUrl: "https://example.com/" })).toHaveLength(
      MAX_PAGE_IMAGE_TAGS,
    );
  });

  it("survives out-of-range numeric entities in page metadata", () => {
    const html = [
      "<title>Solar &#1114112; &#xD800; &#65; array</title>",
      '<img src="https://example.com/panel.png" alt="Panel &#1114112;">',
    ].join("");
    const candidates = extractPageImages({ html, baseUrl: "https://example.com/a" });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.sourceLabel).toContain("&#1114112;");
    expect(candidates[0]!.sourceLabel).toContain("A array");
  });
});
