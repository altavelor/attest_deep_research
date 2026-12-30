import { expect, it } from "vitest";
import type {
  ConversationEvidenceRevision,
  ConversationSourceRegistry,
} from "@core/chat/sourceRegistry";
import { withoutMessageUsages } from "@core/chat/sourceUsageRemoval";
import { markdownChunk } from "../support/indexingFakes";

it("clears only removed message usages, retaining citations and cached evidence", () => {
  const keptUsage = { messageId: "earlier", citationOffsets: [7, 42] };
  const removedUsage = { messageId: "latest", citationOffsets: [14] };
  const earlierRevision: ConversationEvidenceRevision = {
    id: "source-1:revision-1",
    contentHash: "hash-1",
    capturedAt: "2026-12-20T09:00:00.000Z",
    chunks: [{ ...markdownChunk("old", "Note.md"), score: 1 }],
    status: "superseded",
    usages: [keptUsage, removedUsage],
  };
  const recentRevision: ConversationEvidenceRevision = {
    ...earlierRevision,
    id: "source-1:revision-2",
    contentHash: "hash-2",
    chunks: [{ ...markdownChunk("new", "Note.md"), score: 1 }],
    status: "active",
    usages: [removedUsage],
  };
  const source = {
    id: "source-1",
    identity: { kind: "markdown", canonicalKey: "Note.md" } as const,
    title: "Note",
    revisions: [earlierRevision, recentRevision],
  };
  const registry: ConversationSourceRegistry = { sources: [source] };

  expect(withoutMessageUsages(registry, new Set(["latest"]))).toEqual({
    sources: [
      {
        ...source,
        revisions: [
          { ...earlierRevision, usages: [keptUsage] },
          { ...recentRevision, usages: [] },
        ],
      },
    ],
  });
  expect(earlierRevision.usages).toEqual([keptUsage, removedUsage]);
  expect(recentRevision.usages).toEqual([removedUsage]);
});
