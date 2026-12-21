import { expect, it } from "vitest";
import { forkSaveInput, saveInputOfChat } from "@core/chat/chatFork";
import { CHAT_SCHEMA_VERSION, type SavedChat } from "@core/chat/savedChat";
import { DEEP_RESEARCH_SCHEMA } from "@core/research/deepResearch";
import { subAgentSection } from "../support/chatDocuments";
import { markdownChunk } from "../support/indexingFakes";

it("copies stored chat content into an independent input for a new chat", () => {
  const createdAt = "2026-12-20T09:00:00.000Z";
  const updatedAt = "2026-12-20T10:00:00.000Z";
  const at = "2026-12-21T09:00:00.000Z";
  const title = "Source chat (fork)";
  const section = { schema: DEEP_RESEARCH_SCHEMA, active: null, history: [] };
  const content = {
    messages: [{ role: "user", content: "Question", createdAt }],
    lastAnswer: {
      question: "Question",
      answer: "Reply",
      citations: [],
      followUpQuestions: ["Follow up"],
      createdAt: updatedAt,
    },
    attachedContextPaths: ["Note.md"],
    chatSettings: { chatModelProfileId: "profile-1", searchMode: "none" },
    sourceRegistry: {
      sources: [
        {
          id: "source-1",
          identity: { kind: "markdown", canonicalKey: "Note.md" },
          title: "Note",
          revisions: [
            {
              id: "source-1:revision-1",
              contentHash: "revision-hash",
              capturedAt: updatedAt,
              chunks: [{ ...markdownChunk("subagent:import-1:1", "Note.md"), score: 1 }],
              status: "active",
              usages: [{ messageId: "answer-parent-run", citationOffsets: [6] }],
            },
          ],
        },
      ],
    },
    subAgentDispatches: [
      {
        eventKey: "dispatch-1",
        sessionId: "session-1",
        runId: "child-run",
        parentRunId: "parent-run",
        body: "Find a source",
        createdAt,
        commandKind: "initial",
        attempt: 1,
        sequence: 1,
      },
    ],
    subAgentNotices: [
      {
        eventKey: "notice-1",
        sessionId: "session-1",
        runId: "child-run",
        parentRunId: "parent-run",
        description: "Found a source",
        createdAt: updatedAt,
        kind: "finished",
        sequence: 2,
      },
    ],
    timelineSequence: 2,
    diagnosticJournal: {
      entries: [{ kind: "history.compacted", at: createdAt, compactedCount: 2, automatic: true }],
      omitted: 0,
    },
  } satisfies Partial<SavedChat>;
  const lastRun = { runId: "parent-run", status: "completed", startedAt: createdAt } as const;
  const chat: SavedChat = {
    ...content,
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: "chat-1",
    title: "Source chat",
    createdAt,
    updatedAt,
    unreadCompletion: true,
    lastRun,
    subAgents: { status: "ready", snapshot: subAgentSection() },
    deepResearch: { status: "ready", section },
  };

  const input = saveInputOfChat(chat);
  expect(input).toStrictEqual({
    ...content,
    id: chat.id,
    title: chat.title,
    createdAt,
    researchSection: section,
  });
  const { diagnosticJournal: _journal, ...withoutJournal } = content;
  expect(
    saveInputOfChat({
      ...chat,
      diagnosticJournal: undefined,
      deepResearch: { status: "unreadable", raw: null, reason: "Unreadable section" },
      subAgentDispatches: undefined,
      subAgentNotices: undefined,
      timelineSequence: undefined,
    }),
  ).toStrictEqual({
    ...withoutJournal,
    id: chat.id,
    title: chat.title,
    createdAt,
    subAgentDispatches: [],
    subAgentNotices: [],
    timelineSequence: 0,
  });

  const source = { ...input, lastRun, unreadCompletion: true, updatedAt };
  const fork = forkSaveInput(source, { title, at });
  expect(fork).toStrictEqual({
    ...content,
    title,
    createdAt: at,
    updatedAt: at,
    unreadCompletion: false,
    researchSection: section,
  });
  expect(fork.messages[0]).not.toBe(source.messages[0]);
  expect(fork.lastAnswer?.followUpQuestions).not.toBe(source.lastAnswer?.followUpQuestions);
  expect(fork.sourceRegistry?.sources[0].revisions[0].chunks[0]).not.toBe(
    source.sourceRegistry?.sources[0].revisions[0].chunks[0],
  );
  expect(fork.chatSettings).not.toBe(source.chatSettings);
  expect(fork.attachedContextPaths).not.toBe(source.attachedContextPaths);
  expect(fork.subAgentDispatches?.[0]).not.toBe(source.subAgentDispatches?.[0]);
  expect(fork.subAgentNotices?.[0]).not.toBe(source.subAgentNotices?.[0]);
  expect(fork.diagnosticJournal?.entries[0]).not.toBe(source.diagnosticJournal?.entries[0]);
  expect(fork.researchSection?.history).not.toBe(source.researchSection?.history);
});
