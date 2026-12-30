import { FileVectorIndexStore, IMAGE_MANIFEST_LIMITS } from "@adapters/indexing";
import type { EmbeddedChunk } from "@core/model";

import { MemoryFileSystem } from "../support/memoryFileSystem";

const chunk = (path: string, hash: string): EmbeddedChunk => ({
  id: `chunk-${path}-${hash}`,
  source: { id: `source-${path}`, kind: "markdown", title: path, path, headingPath: [] },
  text: "note",
  contentHash: hash,
  embedding: [1, 0],
  embeddingModel: "nomic",
});

describe("image manifest at its cap", () => {
  it("keeps the rows of a touched document ahead of the older ones", async () => {
    const fileSystem = new MemoryFileSystem();
    const folder = ".attest/index";
    const store = new FileVectorIndexStore({ fileSystem, folder, profileId: "default" });
    await store.initialize({ embeddingModel: "nomic", embeddingDimensions: 2 });
    const cap = IMAGE_MANIFEST_LIMITS.maxEntries;
    const older = Array.from({ length: cap }, (_, index) => ({
      documentPath: "Research/a.md",
      contentHash: "h",
      format: "png",
      locator: `link:${index}.png`,
    }));
    const rebuild = await store.beginWrite();
    await rebuild.upsert([chunk("Research/a.md", "a"), chunk("Research/b.md", "b")]);
    await rebuild.recordDocumentImages!(older, { mode: "replace" });
    await rebuild.commit();

    const update = await store.beginWrite();
    await update.upsert([chunk("Research/b.md", "b2")]);
    await update.recordDocumentImages!(
      [
        {
          documentPath: "Research/b.md",
          contentHash: "h2",
          format: "png",
          locator: "link:new.png",
        },
      ],
      { mode: "merge", documentPaths: ["Research/b.md"] },
    );
    await update.commit();

    const lines = (await fileSystem.readText(`${folder}/images.jsonl`)).split("\n");
    expect(lines).toHaveLength(cap);
    expect(lines[0]).toContain("link:new.png");
  });
});
