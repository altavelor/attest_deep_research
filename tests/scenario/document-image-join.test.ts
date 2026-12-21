import { describe, expect, it } from "vitest";

import {
  DocxExtractor,
  documentImageCandidates,
  EpubExtractor,
  extractDocumentImages,
  Fb2Extractor,
} from "@adapters/extractors";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { vaultFragmentImages, vaultSpanOf } from "@adapters/research-tools/index/vaultImages";
import { pngBytes } from "../support/imageBytes";
import { zip } from "../support/zipArchive";

const SENTENCES = [
  "Sales rose in March across every region.",
  "Costs fell in April across every region.",
  "The outlook paragraph closes the report.",
];
const picture = Buffer.from(pngBytes(64, 64));
const options = { maxChunkLength: 50, chunkOverlap: 0 };

const docxParagraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const docxChart = (id: string, alt: string) =>
  `<w:p><w:drawing><wp:docPr id="1" descr="${alt}"/><a:blip r:embed="${id}"/></w:drawing></w:p>`;

const docx = zip({
  "word/document.xml": `<w:document>${docxParagraph(SENTENCES[0]!)}${docxChart("rId1", "Sales chart")}${docxParagraph(SENTENCES[1]!)}${docxChart("rId2", "Costs chart")}${docxParagraph(SENTENCES[2]!)}</w:document>`,
  "word/_rels/document.xml.rels":
    '<Relationships><Relationship Id="rId1" Target="media/a.png"/><Relationship Id="rId2" Target="media/b.png"/></Relationships>',
  "word/media/a.png": picture,
  "word/media/b.png": picture,
});

const epub = zip({
  "META-INF/container.xml": '<container><rootfile full-path="c.opf"/></container>',
  "c.opf": `<package><manifest>${[1, 2, 3].map((n) => `<item id="c${n}" href="c${n}.xhtml" media-type="application/xhtml+xml"/>`).join("")}<item id="a" href="a.png" media-type="image/png"/><item id="b" href="b.png" media-type="image/png"/></manifest><spine>${[1, 2, 3].map((n) => `<itemref idref="c${n}"/>`).join("")}</spine></package>`,
  "c1.xhtml": `<p>${SENTENCES[0]}</p><img src="a.png" alt="Sales chart"/>`,
  "c2.xhtml": `<p>${SENTENCES[1]}</p><img src="b.png" alt="Costs chart"/>`,
  "c3.xhtml": `<p>${SENTENCES[2]}</p>`,
  "a.png": picture,
  "b.png": picture,
});

const binary = (id: string) =>
  `<binary id="${id}" content-type="image/png">${picture.toString("base64")}</binary>`;
const fb2 = `<FictionBook><body><p>${SENTENCES[0]}</p>\n\n<image l:href="#a"/>\n\n<p>${SENTENCES[1]}</p>\n\n<image l:href="#b"/>\n\n<p>${SENTENCES[2]}</p></body>${binary("a")}${binary("b")}</FictionBook>`;

const FORMATS = [
  {
    path: "report.docx",
    data: docx,
    extractor: new DocxExtractor(options),
    described: ["Sales chart", "Costs chart"],
  },
  {
    path: "book.epub",
    data: epub,
    extractor: new EpubExtractor(options),
    described: ["Sales chart", "Costs chart"],
  },
  {
    path: "book.fb2",
    data: fb2,
    extractor: new Fb2Extractor(options),
    described: [`${SENTENCES[0]} ${SENTENCES[1]}`, `${SENTENCES[1]} ${SENTENCES[2]}`],
  },
];

describe("document image join", () => {
  it("lists an image with the chunk of the text above it and not with the next chunk", async () => {
    for (const { path, data, extractor, described } of FORMATS) {
      const chunks = await extractor.extract({ path, data, modifiedTime: 1 });
      const candidates = documentImageCandidates(
        path,
        extractDocumentImages({ path, data, metadataOnly: true }),
      );
      const listed = await Promise.all(
        chunks.map(async (chunk) => {
          const mentions = await vaultFragmentImages(
            { documentImages: async () => candidates, artifacts: new AnswerArtifactRegistry() },
            [vaultSpanOf(chunk.source)!],
          );
          return mentions.map((mention) => mention.description);
        }),
      );

      expect(
        chunks.map((chunk) => chunk.text),
        path,
      ).toEqual(SENTENCES);
      expect(listed, path).toEqual([[described[0]], [described[1]], []]);
    }
  });
});
