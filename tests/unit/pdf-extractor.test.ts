import { PdfExtractor, PdfPageTextParser, PdfTextCache } from "@adapters/extractors";

describe("PdfExtractor chunk identity", () => {
  it("keeps chunk ids and content hashes stable when only modification time changes", async () => {
    const parser: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "Сезон сбора клюквы.\n\n".repeat(20) };
        yield { pageNumber: 2, text: "A second page with different content." };
      },
    };
    const extractor = new PdfExtractor({ parser, maxChunkLength: 120, chunkOverlap: 20 });
    const input = { path: "Papers/plain-text.pdf", data: new ArrayBuffer(0) };
    const first = await extractor.extract({ ...input, modifiedTime: 1 });
    const second = await extractor.extract({ ...input, modifiedTime: 2 });

    expect(first.length).toBeGreaterThan(2);
    expect(first.every((chunk) => chunk.id.length === 64 && chunk.contentHash.length === 64)).toBe(
      true,
    );
    expect(second.map((chunk) => chunk.id)).toEqual(first.map((chunk) => chunk.id));
    expect(second.map((chunk) => chunk.contentHash)).toEqual(
      first.map((chunk) => chunk.contentHash),
    );
  });
});

describe("PdfExtractor page facts", () => {
  it("reports every page, empty ones too, with the largest image of each and reuses the cache", async () => {
    const parsed = vi.fn();
    const parser: PdfPageTextParser = {
      async *parsePages() {
        parsed();
        yield { pageNumber: 1, text: "Plain page text." };
        yield { pageNumber: 2, text: "" };
        yield { pageNumber: 3, text: "Broken \uFFFD\uFFFD text" };
      },
    };
    const pdf = Buffer.from(
      "%PDF-1.4\n1 0 obj\n<< /Type /Page /Resources << /XObject << /Im0 4 0 R /Im1 5 0 R >> >> >>\nendobj\n" +
        "2 0 obj\n<< /Type /Page >>\nendobj\n3 0 obj\n<< /Type /Page /Resources << /XObject << /Im2 6 0 R >> >> >>\nendobj\n" +
        "4 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 120 /Height 90 >>\nendobj\n" +
        "5 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 800 /Height 600 >>\nendobj\n" +
        "6 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Width 10 /Height 10 >>\nendobj\n",
      "latin1",
    );
    const data = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;
    const extractor = new PdfExtractor({ parser, cache: new PdfTextCache() });
    const input = { path: "Docs/scan.pdf", data, modifiedTime: 1, size: data.byteLength };

    const facts = await extractor.inspectPages(input);
    await extractor.inspectPages(input);

    expect(facts).toEqual([
      { page: 1, chars: 16, replacementRatio: 0, largestImage: { width: 800, height: 600 } },
      { page: 2, chars: 0, replacementRatio: 0 },
      { page: 3, chars: 14, replacementRatio: 2 / 12 },
    ]);
    expect(parsed).toHaveBeenCalledTimes(1);
  });
});
