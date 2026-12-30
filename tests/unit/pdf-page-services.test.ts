import { describe, expect, it, vi } from "vitest";

import { TFile } from "obsidian";

import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { createPdfPageInspector } from "@apps/obsidian/composition/pdfPageServices";
import { createPdfPageRenderer, PDF_RENDER_LIMITS } from "@apps/obsidian/pdfPageRenderer";
import { vaultFileFingerprint } from "@core/media";
import { settle } from "../support/async";
import { pageFactsOf } from "../support/pdfPages";

const extractor = vi.hoisted(() => ({ inspectPages: vi.fn() }));

vi.mock("@adapters/extractors", () => ({
  PdfExtractor: class {
    inspectPages = extractor.inspectPages;
  },
}));

const file = (path: string, size: number, mtime: number): TFile =>
  Object.assign(Object.create(TFile.prototype) as TFile, { path, stat: { size, mtime, ctime: 0 } });

function vault(files: Record<string, TFile>, options: { mobile?: boolean } = {}) {
  const readBinary = vi.fn(
    async (entry: TFile) => ({ byteLength: entry.stat.size }) as ArrayBuffer,
  );
  const ctx = {
    isMobile: options.mobile === true,
    app: { vault: { getAbstractFileByPath: (path: string) => files[path], readBinary } },
  } as unknown as CompositionContext;
  return { ctx, readBinary };
}

describe("createPdfPageInspector", () => {
  it("inspects only a PDF in the vault within the size the renderer takes", async () => {
    extractor.inspectPages.mockResolvedValue(pageFactsOf(2));
    const edge = PDF_RENDER_LIMITS.desktopFileBytes;
    const files = {
      "Docs/a.pdf": file("Docs/a.pdf", 10, 5),
      "Docs/a.txt": file("Docs/a.txt", 10, 5),
      "Docs/edge.pdf": file("Docs/edge.pdf", edge, 5),
      "Docs/big.pdf": file("Docs/big.pdf", edge + 1, 5),
      "../x.pdf": file("../x.pdf", 10, 5),
      "Docs/phone.pdf": file("Docs/phone.pdf", PDF_RENDER_LIMITS.mobileFileBytes + 1, 5),
    };
    const { ctx, readBinary } = vault(files);
    const inspector = createPdfPageInspector(ctx);
    const phone = createPdfPageInspector(vault(files, { mobile: true }).ctx);

    expect(await inspector.inspect("Docs/a.pdf")).toEqual({
      pages: 2,
      facts: pageFactsOf(2),
      contentHash: vaultFileFingerprint(10, 5),
    });
    expect(await inspector.inspect("Docs/edge.pdf")).toMatchObject({ pages: 2 });
    for (const path of ["Docs/a.txt", "Docs/big.pdf", "../x.pdf", "Docs/none.pdf"]) {
      expect(await inspector.inspect(path)).toBeUndefined();
    }
    expect(await inspector.inspect("Docs/phone.pdf")).toMatchObject({ pages: 2 });
    expect(await phone.inspect("Docs/phone.pdf")).toBeUndefined();
    expect(readBinary).toHaveBeenCalledTimes(3);
  });

  it("keeps the last eight results by fingerprint, shares a read in flight and refuses a cancelled call", async () => {
    extractor.inspectPages.mockClear();
    extractor.inspectPages.mockResolvedValue(pageFactsOf(1));
    const files: Record<string, TFile> = {};
    for (let index = 0; index < 9; index += 1) {
      files[`Docs/${index}.pdf`] = file(`Docs/${index}.pdf`, 10, 5);
    }
    const { ctx, readBinary } = vault(files);
    const inspector = createPdfPageInspector(ctx);

    const [first, second] = await Promise.all([
      inspector.inspect("Docs/0.pdf"),
      inspector.inspect("Docs/0.pdf"),
    ]);
    expect(first).toBe(second);
    expect(readBinary).toHaveBeenCalledTimes(1);
    await inspector.inspect("Docs/0.pdf");
    expect(readBinary).toHaveBeenCalledTimes(1);
    files["Docs/0.pdf"] = file("Docs/0.pdf", 10, 6);
    await inspector.inspect("Docs/0.pdf");
    expect(readBinary).toHaveBeenCalledTimes(2);
    for (let index = 1; index < 9; index += 1) await inspector.inspect(`Docs/${index}.pdf`);
    expect(readBinary).toHaveBeenCalledTimes(10);
    await inspector.inspect("Docs/8.pdf");
    await inspector.inspect("Docs/1.pdf");
    expect(readBinary).toHaveBeenCalledTimes(10);
    await inspector.inspect("Docs/0.pdf");
    expect(readBinary).toHaveBeenCalledTimes(11);
    expect(await inspector.inspect("Docs/2.pdf", { signal: AbortSignal.abort() })).toBeUndefined();
    expect(readBinary).toHaveBeenCalledTimes(11);
  });

  it("lets a cancelled caller stop waiting without cancelling the read the others share", async () => {
    extractor.inspectPages.mockResolvedValue(pageFactsOf(1));
    const { ctx, readBinary } = vault({ "Docs/a.pdf": file("Docs/a.pdf", 10, 5) });
    let finish!: (data: ArrayBuffer) => void;
    readBinary.mockImplementationOnce(
      () => new Promise<ArrayBuffer>((resolve) => (finish = resolve)),
    );
    const inspector = createPdfPageInspector(ctx);
    const controller = new AbortController();

    const waiting = inspector.inspect("Docs/a.pdf", { signal: controller.signal });
    const other = inspector.inspect("Docs/a.pdf");
    await settle();
    controller.abort();

    expect(await waiting).toBeUndefined();
    finish({ byteLength: 10 } as ArrayBuffer);
    expect(await other).toMatchObject({ pages: 1 });
    expect(readBinary).toHaveBeenCalledTimes(1);
  });

  it("returns nothing when the read fails, the extractor fails or the bytes are not the size of the file", async () => {
    const files = {
      "Docs/a.pdf": file("Docs/a.pdf", 10, 5),
      "Docs/b.pdf": file("Docs/b.pdf", 10, 5),
    };
    const { ctx, readBinary } = vault(files);
    const inspector = createPdfPageInspector(ctx);

    readBinary.mockRejectedValueOnce(new Error("io"));
    expect(await inspector.inspect("Docs/a.pdf")).toBeUndefined();
    readBinary.mockResolvedValueOnce(new ArrayBuffer(11));
    expect(await inspector.inspect("Docs/a.pdf")).toBeUndefined();
    extractor.inspectPages.mockRejectedValueOnce(new Error("encrypted"));
    expect(await inspector.inspect("Docs/b.pdf")).toBeUndefined();
    readBinary.mockResolvedValueOnce(new ArrayBuffer(10));
    extractor.inspectPages.mockResolvedValueOnce(pageFactsOf(1));
    expect(await inspector.inspect("Docs/a.pdf")).toMatchObject({ pages: 1 });
  });
});

describe("the vault runtime of the page renderer", () => {
  const source = (hash: string) => ({
    kind: "vault" as const,
    path: "Docs/a.pdf",
    contentHash: hash,
  });

  it("refuses a file over the size limit and one that changed while it was read", async () => {
    const files = {
      "Docs/a.pdf": file("Docs/a.pdf", 10, 5),
      "Docs/big.pdf": file("Docs/big.pdf", PDF_RENDER_LIMITS.desktopFileBytes + 1, 5),
    };
    const { ctx, readBinary } = vault(files);
    const renderer = createPdfPageRenderer(ctx);
    const hash = vaultFileFingerprint(10, 5);

    expect(await renderer.render({ ...source(hash), path: "Docs/big.pdf" }, 1)).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "The PDF is larger than the plugin renders.",
    });
    readBinary.mockImplementationOnce(async () => {
      files["Docs/a.pdf"] = file("Docs/a.pdf", 10, 6);
      return new ArrayBuffer(10);
    });
    expect(await renderer.render(source(hash), 1)).toEqual({
      ok: false,
      code: "document-changed",
      message: "The PDF changed while it was read.",
    });
    readBinary.mockResolvedValueOnce(new ArrayBuffer(9));
    expect(await renderer.render(source(vaultFileFingerprint(10, 6)), 1)).toMatchObject({
      code: "document-changed",
    });
  });
});
