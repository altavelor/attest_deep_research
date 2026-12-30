import { describe, expect, it } from "vitest";

import { MarkdownExtractor } from "@adapters/extractors";
import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { AttachedFilesContextProvider } from "@adapters/obsidian/AttachedFilesContextProvider";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { PdfExtractor, PdfPageTextParser } from "@adapters/extractors";
import { PdfTextCache } from "@adapters/extractors";
import { ContextAssembler } from "@application/use-cases/chat";
import { ExplicitContextSourceBuilder } from "@application/use-cases/chat/ExplicitContextSourceBuilder";
import { stableId } from "@adapters/extractors";
import { chatHistoryForPrompt, compactChatMessages } from "@application/use-cases/chat";
import { GraphContextProvider } from "@core/research";
import { Extractor } from "@application/ports";
import { ExtractedChunk } from "@core/model";
import { markdownSource } from "../support/factories";

describe("ContextAssembler", () => {
  it("prioritizes explicit files before the active note", async () => {
    const assembler = createAssembler({
      "Attached.md": "# Attached\n\nExplicit answer.",
      "Active.md": "# Active\n\nActive answer.",
    });

    const result = await assembler.assemble({
      question: "Answer from context",
      contextMode: "include",
      contextPaths: ["Attached.md"],
      activeFilePath: "Active.md",
      includeActiveFile: true,
      evidenceLimit: 1,
    });

    expect(result.explicitEvidence).toHaveLength(1);
    expect(result.explicitEvidence[0].source).toMatchObject({ path: "Attached.md" });
  });

  it("hard-includes selected markdown files in include mode", async () => {
    const assembler = createAssembler({
      "Project.md": "# Project\n\nExplicit context answer.",
    });

    const result = await assembler.assemble({
      question: "What is in Project.md?",
      contextMode: "include",
      contextPaths: ["Project.md"],
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence).toHaveLength(1);
    expect(result.explicitEvidence[0].text).toContain("Explicit context answer.");
    expect(result.retrievalSourcePaths).toBeUndefined();
    expect(result.diagnostics.explicitSources[0]).toMatchObject({
      path: "Project.md",
      role: "attached",
      status: "included",
    });
  });

  it("uses selected files as explicit context and retrieval filters in filter mode", async () => {
    const assembler = createAssembler({
      "Project.md": "# Project\n\nExplicit context answer.",
    });

    const result = await assembler.assemble({
      question: "What is in Project.md?",
      contextMode: "filter",
      contextPaths: ["Project.md"],
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence).toHaveLength(1);
    expect(result.explicitEvidence[0].text).toContain("Explicit context answer.");
    expect(result.attachments).toEqual([{ path: "Project.md", coverage: "full" }]);
    expect(result.retrievalSourcePaths).toEqual(["Project.md"]);
    expect(result.diagnostics.explicitSources[0]).toMatchObject({
      path: "Project.md",
      role: "attached",
      status: "included",
    });
  });

  it("selects relevant heading chunks for oversized markdown files", async () => {
    const filler = "Filler text. ".repeat(900);
    const assembler = createAssembler({
      "Large.md": `# Intro\n\n${filler}\n\n# Target Section\n\nThe sodium battery answer is here.\n\n# Tail\n\n${filler}`,
    });

    const result = await assembler.assemble({
      question: "Where is the sodium battery answer?",
      contextMode: "include",
      contextPaths: ["Large.md"],
      evidenceLimit: 4,
      smallMarkdownCharLimit: 10_000,
    });

    expect(result.explicitEvidence.length).toBeGreaterThan(0);
    expect(result.explicitEvidence.map((chunk) => chunk.text).join("\n")).toContain(
      "sodium battery answer",
    );
    expect(result.explicitEvidence[0].text.length).toBeLessThan(10_000);
  });

  it("ranks a large Markdown attachment by its section heading", async () => {
    const chunks: ExtractedChunk[] = [
      {
        id: "overview",
        source: markdownSource("Large.md", ["Overview"]),
        text: "Filler text ".repeat(100),
        contentHash: "overview",
      },
      {
        id: "target",
        source: markdownSource("Large.md", ["Battery taxonomy"]),
        text: "Filler text ".repeat(100),
        contentHash: "target",
      },
    ];
    const builder = new ExplicitContextSourceBuilder(
      { listPaths: async () => ["Large.md"], readFile: async () => "large markdown" },
      [{ supports: () => true, extract: async () => chunks }],
      stableId,
    );

    const result = await builder.build(
      { path: "Large.md", role: "attached" },
      { question: "Which battery taxonomy applies?", smallMarkdownCharLimit: 1 },
      300,
    );

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].source).toMatchObject({ headingPath: ["Battery taxonomy"] });
  });

  it("ranks whole-word term matches above incidental infix matches", async () => {
    const filler = "Filler text. ".repeat(900);
    const assembler = createAssembler({
      "Large.md": `# Descartes\n\nDescartes philosophy discussion.\n\n${filler}\n\n# Cart\n\nShopping cart checkout flow.\n\n${filler}`,
    });

    const result = await assembler.assemble({
      question: "How does the cart checkout work?",
      contextMode: "include",
      contextPaths: ["Large.md"],
      evidenceLimit: 1,
      smallMarkdownCharLimit: 10_000,
    });

    expect(result.explicitEvidence[0].text).toContain("Shopping cart checkout");
  });

  it("resolves exact @path mentions as explicit context", async () => {
    const assembler = createAssembler({
      "Folder/Mentioned.md": "# Mentioned\n\nMention context answer.",
    });

    const result = await assembler.assemble({
      question: "Use @Folder/Mentioned.md for this answer.",
      contextMode: "filter",
      contextPaths: [],
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence).toHaveLength(1);
    expect(result.explicitEvidence[0].source).toMatchObject({ path: "Folder/Mentioned.md" });
    expect(result.diagnostics.mentionSources[0]).toMatchObject({
      path: "Folder/Mentioned.md",
      status: "included",
    });
  });

  it("includes active file when enabled", async () => {
    const assembler = createAssembler({
      "Active.md": "# Active\n\nActive file answer.",
    });

    const result = await assembler.assemble({
      question: "Use the current note.",
      contextMode: "include",
      contextPaths: [],
      activeFilePath: "Active.md",
      includeActiveFile: true,
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence).toHaveLength(1);
    expect(result.diagnostics.activeSources[0]).toMatchObject({
      path: "Active.md",
      role: "active",
      status: "included",
    });
  });

  it("falls back to evidence limit when context window is unknown", async () => {
    const assembler = createAssembler({
      "A.md": "# A\n\nA answer.",
      "B.md": "# B\n\nB answer.",
      "C.md": "# C\n\nC answer.",
    });

    const result = await assembler.assemble({
      question: "answer",
      contextMode: "include",
      contextPaths: ["A.md", "B.md", "C.md"],
      evidenceLimit: 2,
    });

    expect(result.explicitEvidence).toHaveLength(2);
    expect(
      result.diagnostics.explicitSources.filter((source) => source.status === "dropped"),
    ).toHaveLength(1);
  });

  it("increases available evidence budget after history compaction", async () => {
    const assembler = createAssembler({
      "Evidence.md": `# Evidence\n\n${"Evidence answer. ".repeat(40)}`,
    });
    const longHistory = [
      {
        role: "user" as const,
        content: "Long user context. ".repeat(120),
        createdAt: "2026-06-10T10:00:00.000Z",
      },
      {
        role: "assistant" as const,
        content: "Long assistant context. ".repeat(120),
        createdAt: "2026-06-10T10:00:00.000Z",
      },
      { role: "user" as const, content: "Recent question", createdAt: "2026-06-10T10:00:00.000Z" },
      {
        role: "assistant" as const,
        content: "Recent answer",
        createdAt: "2026-06-10T10:00:00.000Z",
      },
      { role: "user" as const, content: "Newest question", createdAt: "2026-06-10T10:00:00.000Z" },
    ];
    const compacted = compactChatMessages(longHistory, {
      summary: {
        userGoals: ["Understand the evidence"],
        decisions: [],
        unresolvedQuestions: [],
        citedSourcesAlreadyUsed: ["Evidence.md"],
      },
      now: () => new Date("2026-06-10T10:00:00.000Z"),
    }).messages;

    const before = await assembler.assemble({
      question: "What is the evidence answer?",
      contextMode: "include",
      contextPaths: ["Evidence.md"],
      evidenceLimit: 4,
      contextLimitTokens: 1200,
      reservedOutputTokens: 100,
      chatHistory: longHistory.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    });
    const after = await assembler.assemble({
      question: "What is the evidence answer?",
      contextMode: "include",
      contextPaths: ["Evidence.md"],
      evidenceLimit: 4,
      contextLimitTokens: 1200,
      reservedOutputTokens: 100,
      chatHistory: chatHistoryForPrompt(compacted),
    });

    const beforeHistory = before.diagnostics.budget.groups.find(
      (group) => group.name === "history",
    );
    const afterHistory = after.diagnostics.budget.groups.find((group) => group.name === "history");

    expect(beforeHistory?.usedTokens).toBeGreaterThan(afterHistory?.usedTokens ?? 0);
    expect(before.explicitEvidence).toHaveLength(0);
    expect(after.explicitEvidence.length).toBeGreaterThan(0);
  });

  it("adds include-mode graph candidates as boosted retrieval paths", async () => {
    const assembler = createAssembler(
      {
        "Root.md": "# Root\n\n[[Linked]]",
        "Linked.md": "# Linked\n\nGraph answer.",
      },
      fakeGraphProvider(["Linked.md"]),
    );

    const result = await assembler.assemble({
      question: "What linked context matters?",
      contextMode: "include",
      contextPaths: ["Root.md"],
      evidenceLimit: 4,
      graph: {
        enabled: true,
        includeBacklinks: true,
        expandFilteredContextThroughLinks: false,
        depth: 1,
      },
    });

    expect(result.graphSourcePaths).toEqual(["Linked.md"]);
    expect(result.retrievalSourcePaths).toBeUndefined();
    expect(result.boostedSourcePaths).toEqual(["Linked.md"]);
    expect(result.diagnostics.graph.included[0]).toMatchObject({
      path: "Linked.md",
      status: "included",
    });
    expect(result.diagnostics.budget.groups.map((group) => group.name)).toEqual([
      "history",
      "explicit",
      "graph",
      "retrieval",
      "reserved-output",
    ]);
    expect(result.diagnostics.budget.groups.find((group) => group.name === "graph")).toMatchObject({
      droppedItems: result.diagnostics.graph.dropped.length,
    });
  });

  it("keeps filter mode strict unless graph expansion is enabled", async () => {
    const assembler = createAssembler(
      {
        "Root.md": "# Root\n\n[[Linked]]",
        "Linked.md": "# Linked\n\nGraph answer.",
      },
      fakeGraphProvider(["Linked.md"]),
    );

    const strict = await assembler.assemble({
      question: "What linked context matters?",
      contextMode: "filter",
      contextPaths: ["Root.md"],
      evidenceLimit: 4,
      graph: {
        enabled: true,
        includeBacklinks: true,
        expandFilteredContextThroughLinks: false,
        depth: 1,
      },
    });
    const expanded = await assembler.assemble({
      question: "What linked context matters?",
      contextMode: "filter",
      contextPaths: ["Root.md"],
      evidenceLimit: 4,
      graph: {
        enabled: true,
        includeBacklinks: true,
        expandFilteredContextThroughLinks: true,
        depth: 1,
      },
    });

    expect(strict.retrievalSourcePaths).toEqual(["Root.md"]);
    expect(strict.boostedSourcePaths).toBeUndefined();
    expect(expanded.retrievalSourcePaths).toEqual(["Root.md", "Linked.md"]);
  });

  it("reuses cached PDF text for repeated explicit context assembly", async () => {
    let parseCalls = 0;
    const parser: PdfPageTextParser = {
      async *parsePages() {
        parseCalls += 1;
        yield { pageNumber: 1, text: "Explicit PDF answer." };
      },
    };
    const assembler = createAssembler(
      {
        "Spec.pdf": "pdf-bytes",
      },
      undefined,
      [new PdfExtractor({ parser, cache: new PdfTextCache() })],
      { "Spec.pdf": 9 },
    );

    await assembler.assemble({
      question: "What is in the PDF?",
      contextMode: "include",
      contextPaths: ["Spec.pdf"],
      evidenceLimit: 4,
    });
    const second = await assembler.assemble({
      question: "What is in the PDF?",
      contextMode: "include",
      contextPaths: ["Spec.pdf"],
      evidenceLimit: 4,
    });

    expect(parseCalls).toBe(1);
    expect(second.explicitEvidence[0].text).toBe("Explicit PDF answer.");
  });
});

describe("ContextAssembler with files from disk", () => {
  it("reads a stored Markdown and PDF file through the unscoped extractors of the chat", async () => {
    const store = new FileAttachedFileStore({ fileSystem: new MemoryFileSystem() });
    const owner = { kind: "chat" as const, id: "chat-1" };
    await store.save(owner, "note", "Plan.md", new TextEncoder().encode("# Plan\n\nDisk note."));
    await store.save(owner, "scan", "Spec.pdf", new Uint8Array([1, 2, 3]));
    const parser: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "Disk PDF answer." };
      },
    };
    const assembler = new ContextAssembler({
      extractors: [new MarkdownExtractor(), new PdfExtractor({ parser })],
      generateId: stableId,
      files: new AttachedFilesContextProvider({
        vault: { listPaths: async () => [], readFile: async () => "" },
        store,
        getOwner: () => owner,
      }),
    });

    const result = await assembler.assemble({
      question: "What do the files say?",
      contextMode: "include",
      contextPaths: ["attest-file:note/Plan.md", "attest-file:scan/Spec.pdf"],
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence.map((chunk) => chunk.source)).toMatchObject([
      { kind: "markdown", path: "attest-file:note/Plan.md", title: "Plan.md" },
      { kind: "pdf", path: "attest-file:scan/Spec.pdf" },
    ]);
  });
});

function createAssembler(
  files: Record<string, string>,
  graph?: GraphContextProvider,
  extractors: Extractor[] = [new MarkdownExtractor({ maxChunkLength: 400, chunkOverlap: 80 })],
  sizes: Record<string, number> = {},
): ContextAssembler {
  const availablePaths = Object.keys(files);

  return new ContextAssembler({
    extractors,
    graph,
    generateId: stableId,
    files: {
      listPaths: async () => availablePaths,
      readFile: async (path) => files[path] ?? "",
      getModifiedTime: async () => 1,
      getSize: async (path) => sizes[path] ?? files[path]?.length ?? 0,
    },
  });
}

function fakeGraphProvider(paths: string[]): GraphContextProvider {
  return {
    discover: async (request) => ({
      sourcePaths: paths,
      diagnostics: {
        enabled: true,
        source: "metadataCache",
        depth: request.maxDepth,
        rootPaths: request.roots.map((root) => root.path),
        included: paths.map((path) => ({
          path,
          status: "included",
          score: 1,
          edges: [
            {
              from: request.roots[0]?.path ?? "question",
              to: path,
              type: "forward_link",
              depth: 1,
            },
          ],
        })),
        dropped: [],
        unresolved: [],
        limits: request.limits,
      },
    }),
  };
}
